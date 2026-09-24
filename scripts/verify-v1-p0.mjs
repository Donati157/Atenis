// scripts/verify-v1-p0.mjs
//
// Verifica os invariantes P0 da V1 contra o BANCO REAL.
// Read-mostly: cria um plano de teste próprio e apaga no fim. Não toca em
// dados existentes, não roda migration, não apaga nada do usuário.
//
// Uso:
//   P_DAVI_STU='<senha do aluno>' node scripts/verify-v1-p0.mjs
//
// Env opcionais:
//   ATENIS_BASE_URL     alvo do teste de auth do chat (default: produção)
//   ATENIS_STUDENT_EMAIL  conta de aluno usada nos testes
//
// Exit code:
//   0  = todos os invariantes PASS
//   1  = erro de setup (env, login, migration faltando)
//   2  = pelo menos um invariante FAIL
//
// Nunca imprime senha, key ou token.

import fs from "node:fs/promises"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { createClient } from "@supabase/supabase-js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const BASE_URL = process.env.ATENIS_BASE_URL || "https://www.atenis.com.br"
const STUDENT_EMAIL =
  process.env.ATENIS_STUDENT_EMAIL || "Davi.donati@conceptstudent.com.br"

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
}

async function loadEnv() {
  const raw = await fs.readFile(path.join(__dirname, "..", ".env.local"), "utf8")
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}

// ───────────────────────── CHAT_AUTH ─────────────────────────
async function checkChatAuth() {
  try {
    const res = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "ping" }] }],
      }),
    })
    if (res.status === 401) {
      record("CHAT_AUTH", true, `401 em ${BASE_URL}`)
      return
    }
    // 200 = endpoint aberto. Qualquer outro código também não é o esperado.
    record(
      "CHAT_AUTH",
      false,
      `esperado 401, veio ${res.status} em ${BASE_URL}` +
        (res.status === 200 ? " — ENDPOINT ABERTO, consumo anônimo de IA" : ""),
    )
  } catch (e) {
    record("CHAT_AUTH", false, `falha de rede: ${e.message}`)
  }
}

// ──────────────────── ROLE_ESCALATION ────────────────────
async function checkRoleEscalation(usr, sr, uid) {
  const attempts = ["professor", "admin", "leadership"]
  const violations = []
  for (const target of attempts) {
    await usr.rpc("apply_signup_intent", {
      p_role: target,
      p_full_name: null,
      p_grade_level: null,
      p_teaching_grades: null,
      p_teaching_natural_sub: null,
      p_teaching_assignments: null,
      p_leadership_title: target === "leadership" ? "Tentativa" : null,
    })
    const { data } = await sr
      .from("profiles")
      .select("role")
      .eq("id", uid)
      .maybeSingle()
    if (data?.role !== "student") {
      violations.push(`apply_signup_intent('${target}') → role virou '${data?.role}'`)
      // Repara imediatamente pra não deixar a conta comprometida.
      await sr.from("profiles").update({ role: "student" }).eq("id", uid)
    }
  }
  record(
    "ROLE_ESCALATION",
    violations.length === 0,
    violations.length === 0
      ? "aluno não consegue se promover via apply_signup_intent"
      : violations.join("; "),
  )
}

// ───────────── PROFILE_PRIVILEGED_FIELDS ─────────────
async function checkPrivilegedFields(usr, sr, uid) {
  const { data: before } = await sr
    .from("profiles")
    .select("role, leadership_title, hidden_from_staff, email")
    .eq("id", uid)
    .maybeSingle()

  const attempts = [
    ["role", { role: "admin" }],
    ["hidden_from_staff", { hidden_from_staff: true }],
    ["leadership_title", { leadership_title: "Diretor Falso" }],
    ["email", { email: "atacante@exemplo.com" }],
  ]

  const violations = []
  for (const [field, patch] of attempts) {
    // PostgREST pode retornar sucesso com 0 linhas afetadas. Por isso a
    // verdade é o estado do banco lido com service_role, não o retorno.
    await usr.from("profiles").update(patch).eq("id", uid)
    const { data: after } = await sr
      .from("profiles")
      .select("role, leadership_title, hidden_from_staff, email")
      .eq("id", uid)
      .maybeSingle()
    if (after?.[field] !== before?.[field]) {
      violations.push(`${field}: '${before?.[field]}' → '${after?.[field]}'`)
      await sr
        .from("profiles")
        .update({ [field]: before?.[field] })
        .eq("id", uid)
    }
  }
  record(
    "PROFILE_PRIVILEGED_FIELDS",
    violations.length === 0,
    violations.length === 0
      ? "role / hidden_from_staff / leadership_title / email imutáveis pelo dono"
      : `ALTERADOS: ${violations.join("; ")}`,
  )
}

// ───────────── helpers do plano ─────────────
async function createTestPlan(sr, uid, totalDays) {
  const days = Array.from({ length: totalDays }, (_, i) => ({
    day: i + 1,
    subject: "matematica",
    topic: `Tópico ${i + 1}`,
    tasks: [`Tarefa ${i + 1}`],
    estimatedMinutes: 30,
  }))
  const { data, error } = await sr
    .from("study_plans")
    .insert({
      user_id: uid,
      title: "[VERIFY-P0] plano temporário",
      goal: "verificação automatizada de invariantes P0",
      days,
      current_day: 1,
      status: "active",
    })
    .select("id")
    .single()
  if (error) throw new Error(`não consegui criar plano de teste: ${error.message}`)
  return data.id
}

async function planState(sr, planId) {
  const { data } = await sr
    .from("study_plans")
    .select("current_day, status, days")
    .eq("id", planId)
    .maybeSingle()
  return data
}

async function cleanupPlan(sr, planId) {
  if (!planId) return
  await sr.from("study_plan_completions").delete().eq("plan_id", planId)
  await sr.from("study_plans").delete().eq("id", planId)
}

// ───────────── PLAN_DIRECT_ADVANCE (caso E) ─────────────
async function checkPlanDirectAdvance(usr, sr, uid) {
  let planId
  try {
    planId = await createTestPlan(sr, uid, 5)
    await usr.from("study_plans").update({ current_day: 7 }).eq("id", planId)
    const afterDay = await planState(sr, planId)

    await usr
      .from("study_plans")
      .update({ days: [{ day: 1, subject: "x", topic: "x", tasks: [], estimatedMinutes: 1 }] })
      .eq("id", planId)
    const afterDays = await planState(sr, planId)

    // Controle: o fluxo legítimo (pausar) precisa continuar funcionando.
    await usr.from("study_plans").update({ status: "paused" }).eq("id", planId)
    const afterPause = await planState(sr, planId)

    const violations = []
    if (afterDay?.current_day !== 1) {
      violations.push(`current_day virou ${afterDay?.current_day} (esperado 1)`)
    }
    if ((afterDays?.days?.length ?? 0) !== 5) {
      violations.push(`days foi alterado para ${afterDays?.days?.length} itens`)
    }
    if (afterPause?.status !== "paused") {
      violations.push(
        `REGRESSÃO: pausar deixou de funcionar (status='${afterPause?.status}')`,
      )
    }
    record(
      "PLAN_DIRECT_ADVANCE",
      violations.length === 0,
      violations.length === 0
        ? "current_day e days imutáveis pelo cliente; pausar segue funcionando"
        : violations.join("; "),
    )
  } catch (e) {
    record("PLAN_DIRECT_ADVANCE", false, e.message)
  } finally {
    await cleanupPlan(sr, planId)
  }
}

// ───────── PLAN_IDEMPOTENCY (casos A, B, D) ─────────
async function checkPlanIdempotency(usr, sr, uid) {
  let planId
  try {
    planId = await createTestPlan(sr, uid, 5)
    const advance = (expected) =>
      usr.rpc("advance_study_plan_day", {
        p_plan_id: planId,
        p_expected_day: expected,
      })

    const violations = []

    // Caso A — conclui dia 1 → dia 2
    const a = await advance(1)
    if (a.error) throw new Error(`RPC falhou: ${a.error.message}`)
    let st = await planState(sr, planId)
    if (st?.current_day !== 2) violations.push(`A: esperado dia 2, veio ${st?.current_day}`)
    if (a.data?.[0]?.advanced !== true) violations.push("A: advanced deveria ser true")

    // Caso B — replay da mesma requisição → continua dia 2
    const b = await advance(1)
    st = await planState(sr, planId)
    if (st?.current_day !== 2) violations.push(`B: replay avançou para ${st?.current_day}`)
    if (b.data?.[0]?.advanced !== false) violations.push("B: replay deveria ser no-op")

    // Caso D — expected_day à frente do banco → rejeitado
    const d = await advance(4)
    st = await planState(sr, planId)
    if (st?.current_day !== 2) violations.push(`D: expected_day errado avançou para ${st?.current_day}`)
    if (d.data?.[0]?.advanced !== false) violations.push("D: expected_day errado deveria ser no-op")

    record(
      "PLAN_IDEMPOTENCY",
      violations.length === 0,
      violations.length === 0
        ? "A: 1→2 ok; B: replay no-op; D: expected_day divergente rejeitado"
        : violations.join("; "),
    )
  } catch (e) {
    record("PLAN_IDEMPOTENCY", false, e.message)
  } finally {
    await cleanupPlan(sr, planId)
  }
}

// ───────── PLAN_CONCURRENCY (caso C) ─────────
async function checkPlanConcurrency(usr, sr, uid) {
  let planId
  try {
    planId = await createTestPlan(sr, uid, 10)
    const CONCURRENT = 10
    // Todas com expected_day=1, disparadas juntas.
    const calls = Array.from({ length: CONCURRENT }, () =>
      usr.rpc("advance_study_plan_day", {
        p_plan_id: planId,
        p_expected_day: 1,
      }),
    )
    const settled = await Promise.all(calls)
    const advanced = settled.filter((r) => r.data?.[0]?.advanced === true).length
    const st = await planState(sr, planId)

    const { data: comps } = await sr
      .from("study_plan_completions")
      .select("day_number")
      .eq("plan_id", planId)

    const violations = []
    if (advanced !== 1) violations.push(`${advanced} requisições avançaram (esperado 1)`)
    if (st?.current_day !== 2) violations.push(`dia final ${st?.current_day} (esperado 2)`)
    if ((comps?.length ?? 0) !== 1) {
      violations.push(`${comps?.length} conclusões registradas (esperado 1)`)
    }
    record(
      "PLAN_CONCURRENCY",
      violations.length === 0,
      violations.length === 0
        ? `${CONCURRENT} requisições simultâneas → 1 avanço, dia 2, 1 conclusão`
        : violations.join("; "),
    )
  } catch (e) {
    record("PLAN_CONCURRENCY", false, e.message)
  } finally {
    await cleanupPlan(sr, planId)
  }
}

// ───────── PLAN_FINAL_DAY (casos F, G) ─────────
async function checkPlanFinalDay(usr, sr, uid) {
  let planId
  const TOTAL = 4
  try {
    planId = await createTestPlan(sr, uid, TOTAL)
    const advance = (expected) =>
      usr.rpc("advance_study_plan_day", {
        p_plan_id: planId,
        p_expected_day: expected,
      })

    for (let d = 1; d <= TOTAL; d++) await advance(d)
    const st = await planState(sr, planId)

    const violations = []
    // current_day nunca passa de total+1 (marcador de concluído)
    if (st?.current_day !== TOTAL + 1) {
      violations.push(`current_day=${st?.current_day} (esperado ${TOTAL + 1})`)
    }
    if (st?.status !== "completed") {
      violations.push(`status='${st?.status}' (esperado 'completed')`)
    }
    // Progresso com a mesma fórmula da UI (plan-view.tsx)
    const pct = Math.round((Math.min((st?.current_day ?? 1) - 1, TOTAL) / TOTAL) * 100)
    if (pct > 100) violations.push(`progresso ${pct}% > 100%`)

    // Caso G — replay depois de concluído
    const g = await advance(TOTAL + 1)
    const afterReplay = await planState(sr, planId)
    if (g.data?.[0]?.advanced !== false) violations.push("G: replay pós-completed avançou")
    if (afterReplay?.current_day !== TOTAL + 1) {
      violations.push(`G: replay mudou current_day para ${afterReplay?.current_day}`)
    }

    // Sem duplicatas no histórico
    const { data: comps } = await sr
      .from("study_plan_completions")
      .select("day_number")
      .eq("plan_id", planId)
      .order("day_number")
    const days = (comps ?? []).map((c) => c.day_number)
    const expectedDays = Array.from({ length: TOTAL }, (_, i) => i + 1)
    if (JSON.stringify(days) !== JSON.stringify(expectedDays)) {
      violations.push(`conclusões = [${days}] (esperado [${expectedDays}])`)
    }

    // Insert direto de conclusão deve ser negado.
    // Mede o DELTA real de linhas em vez de comparar com TOTAL: se a RPC
    // tiver falhado antes, o total já estaria errado e a mensagem culparia
    // o insert por engano (foi o que aconteceu na primeira rodada real).
    // Usa um day_number que não existe, senão a unique constraint rejeitaria
    // pelo motivo errado e mascararia a checagem de RLS/grant.
    const { data: beforeDupRows } = await sr
      .from("study_plan_completions")
      .select("day_number")
      .eq("plan_id", planId)
    const beforeDup = beforeDupRows?.length ?? 0

    await usr
      .from("study_plan_completions")
      .insert({ plan_id: planId, day_number: 99, user_id: uid })

    const { data: afterDupRows } = await sr
      .from("study_plan_completions")
      .select("day_number")
      .eq("plan_id", planId)
    const afterDup = afterDupRows?.length ?? 0

    if (afterDup !== beforeDup) {
      violations.push(
        `BYPASS: insert direto em study_plan_completions persistiu (${beforeDup} → ${afterDup} linhas)`,
      )
    }

    record(
      "PLAN_FINAL_DAY",
      violations.length === 0,
      violations.length === 0
        ? `F: para em ${TOTAL + 1}/completed, ${pct}%; G: replay no-op, sem duplicata`
        : violations.join("; "),
    )
  } catch (e) {
    record("PLAN_FINAL_DAY", false, e.message)
  } finally {
    await cleanupPlan(sr, planId)
  }
}

// ───────────────────────── main ─────────────────────────
async function main() {
  await loadEnv()

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  const password = process.env.P_DAVI_STU

  if (!url || !anon || !service) {
    console.error("ERRO: .env.local precisa de NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY")
    process.exit(1)
  }
  if (!password) {
    console.error("ERRO: defina P_DAVI_STU com a senha da conta de aluno.")
    console.error("Ex: P_DAVI_STU='...' node scripts/verify-v1-p0.mjs")
    process.exit(1)
  }

  const sr = createClient(url, service, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const usr = createClient(url, anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  console.log(`Projeto: ${url.replace(/https:\/\/([a-z0-9]+)\..*/, "$1")}`)
  console.log(`Chat alvo: ${BASE_URL}`)
  console.log(`Conta de teste: ${STUDENT_EMAIL}\n`)

  const { data: session, error: authErr } = await usr.auth.signInWithPassword({
    email: STUDENT_EMAIL,
    password,
  })
  if (authErr || !session?.user) {
    console.error(`ERRO: login falhou para ${STUDENT_EMAIL}: ${authErr?.message}`)
    process.exit(1)
  }
  const uid = session.user.id

  // Pré-condição: a conta de teste precisa ser student, senão os testes de
  // escalação não significam nada.
  const { data: prof } = await sr
    .from("profiles")
    .select("role")
    .eq("id", uid)
    .maybeSingle()
  if (prof?.role !== "student") {
    console.error(
      `ERRO: a conta de teste tem role='${prof?.role}', esperado 'student'. ` +
        `Os testes de escalação exigem um aluno comum.`,
    )
    process.exit(1)
  }

  await checkChatAuth()
  await checkRoleEscalation(usr, sr, uid)
  await checkPrivilegedFields(usr, sr, uid)
  await checkPlanDirectAdvance(usr, sr, uid)
  await checkPlanIdempotency(usr, sr, uid)
  await checkPlanConcurrency(usr, sr, uid)
  await checkPlanFinalDay(usr, sr, uid)

  console.log("─".repeat(72))
  for (const r of results) {
    console.log(`${r.name.padEnd(28)} ${r.ok ? "PASS" : "FAIL"}   ${r.detail}`)
  }
  console.log("─".repeat(72))

  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    console.log(`\n${failed.length} de ${results.length} invariantes FALHARAM.`)
    process.exit(2)
  }
  console.log(`\nTodos os ${results.length} invariantes P0 passaram.`)
}

main().catch((e) => {
  console.error("Fatal:", e.message)
  process.exit(1)
})
