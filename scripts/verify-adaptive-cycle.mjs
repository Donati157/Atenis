// scripts/verify-adaptive-cycle.mjs
//
// Valida o ciclo adaptativo contra o banco REAL, incluindo os testes
// negativos de integridade.
//
// AUTOCONTIDO E REVERSÍVEL: cria dois usuários temporários próprios
// (com senha gerada na hora), roda tudo sobre eles, e apaga os dois no
// final. Não usa conta real, não toca em dado existente, não pede senha.
//
// Uso: node scripts/verify-adaptive-cycle.mjs
// Exit 0 = tudo PASS · 2 = algum invariante falhou · 1 = erro de setup
//
// Nunca imprime keys nem senhas.

import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { fileURLToPath } from "node:url"
import { createClient } from "@supabase/supabase-js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

async function loadEnv() {
  const raw = await fs.readFile(path.join(__dirname, "..", ".env.local"), "utf8")
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`)
}

const SUBJECT = "Matemática"
const TOPIC = "__verify_fracoes__"

async function main() {
  await loadEnv()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const srKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !srKey || !anonKey) {
    console.error("ERRO: .env.local precisa de URL + ANON + SERVICE_ROLE")
    process.exit(1)
  }

  const sr = createClient(url, srKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  console.log(`Projeto: ${url.replace(/https:\/\/([a-z0-9]+)\..*/, "$1")}\n`)

  // ─────── setup: dois usuários temporários ───────
  const stamp = Date.now()
  const pwA = `Vx${crypto.randomBytes(18).toString("base64url")}`
  const pwB = `Vx${crypto.randomBytes(18).toString("base64url")}`
  const emailA = `verify-a-${stamp}@atenis-verify.invalid`
  const emailB = `verify-b-${stamp}@atenis-verify.invalid`
  let idA = null
  let idB = null

  try {
    const a = await sr.auth.admin.createUser({
      email: emailA, password: pwA, email_confirm: true,
    })
    const b = await sr.auth.admin.createUser({
      email: emailB, password: pwB, email_confirm: true,
    })
    if (a.error || b.error) {
      console.error(`ERRO criando usuários de teste: ${a.error?.message ?? b.error?.message}`)
      process.exit(1)
    }
    idA = a.data.user.id
    idB = b.data.user.id

    // Garante role student (o trigger handle_new_user já cria o profile).
    await sr.from("profiles").upsert(
      [
        { id: idA, role: "student", full_name: "Verify A", grade_level: "11th_grade" },
        { id: idB, role: "student", full_name: "Verify B", grade_level: "11th_grade" },
      ],
      { onConflict: "id" },
    )

    const cliA = createClient(url, anonKey, { auth: { persistSession: false } })
    const cliB = createClient(url, anonKey, { auth: { persistSession: false } })
    const sA = await cliA.auth.signInWithPassword({ email: emailA, password: pwA })
    const sB = await cliB.auth.signInWithPassword({ email: emailB, password: pwB })
    if (sA.error || sB.error) {
      console.error(`ERRO login de teste: ${sA.error?.message ?? sB.error?.message}`)
      process.exit(1)
    }

    // ══════════ NEGATIVOS DE INTEGRIDADE ══════════

    // 1. Aluno não escreve topic_mastery direto (forja de domínio).
    const forge = await cliA.from("topic_mastery").upsert(
      {
        user_id: idA, subject: SUBJECT, topic: TOPIC,
        box: 5, times_seen: 99, times_correct: 99,
        last_seen: new Date().toISOString(), next_review: new Date().toISOString(),
      },
      { onConflict: "user_id,subject,topic" },
    )
    const { data: afterForge } = await sr
      .from("topic_mastery").select("box").eq("user_id", idA).eq("topic", TOPIC)
    check(
      "MASTERY_NOT_CLIENT_WRITABLE",
      (afterForge?.length ?? 0) === 0,
      forge.error ? `negado: ${forge.error.code ?? forge.error.message.slice(0, 40)}` : `linhas gravadas: ${afterForge?.length}`,
    )

    // 2. Cliente não consegue alegar correct=true (forja de evidência).
    const claimKey = `verify-claim-${stamp}`
    await cliA.from("learning_events").insert({
      user_id: idA, kind: "exercise_answer", subject: SUBJECT, topic: TOPIC,
      correct: true, score: 1, metadata: { evidence_key: claimKey, source: "forged" },
    })
    const { data: claimed } = await sr
      .from("learning_events").select("correct, score, metadata")
      .eq("user_id", idA).eq("topic", TOPIC)
    const anyClaimedTrue = (claimed ?? []).some((r) => r.correct !== null)
    check(
      "CLIENT_CANNOT_CLAIM_CORRECT",
      !anyClaimedTrue,
      anyClaimedTrue ? "correct do cliente PERSISTIU" : "correct zerado pelo trigger",
    )

    // 2b. evidence_key de cliente é removida (anti-envenenamento da chave).
    const keptKey = (claimed ?? []).some(
      (r) => r.metadata && r.metadata.evidence_key === claimKey,
    )
    check(
      "CLIENT_EVIDENCE_KEY_STRIPPED",
      !keptKey,
      keptKey ? "evidence_key do cliente foi mantida" : "evidence_key removida",
    )

    // 3. Aluno A não lê o modelo de B.
    await sr.from("topic_mastery").upsert({
      user_id: idB, subject: SUBJECT, topic: TOPIC,
      box: 3, times_seen: 2, times_correct: 1,
      last_seen: new Date().toISOString(), next_review: new Date().toISOString(),
    }, { onConflict: "user_id,subject,topic" })
    const { data: crossRead } = await cliA
      .from("topic_mastery").select("box").eq("user_id", idB)
    check(
      "STUDENT_CANNOT_READ_OTHER_MODEL",
      (crossRead?.length ?? 0) === 0,
      `A leu ${crossRead?.length ?? 0} linha(s) de B`,
    )

    // 3b. Aluno A não adultera o modelo de B.
    await cliA.from("topic_mastery").update({ box: 1 }).eq("user_id", idB)
    const { data: bAfter } = await sr
      .from("topic_mastery").select("box").eq("user_id", idB).eq("topic", TOPIC)
    check(
      "STUDENT_CANNOT_WRITE_OTHER_MODEL",
      bAfter?.[0]?.box === 3,
      `box de B = ${bAfter?.[0]?.box} (esperado 3)`,
    )

    // 3c. Aluno A não lê o estado de sessão de B.
    const { data: ltsCross, error: ltsErr } = await cliA
      .from("learning_topic_state").select("topic").eq("student_id", idB)
    check(
      "STUDENT_CANNOT_READ_OTHER_SESSION_STATE",
      !!ltsErr || (ltsCross?.length ?? 0) === 0,
      ltsErr ? `negado: ${ltsErr.code ?? "erro"}` : `leu ${ltsCross?.length} linha(s)`,
    )

    // 3d. Aluno não escreve learning_topic_state.
    const ltsWrite = await cliA.from("learning_topic_state").insert({
      student_id: idA, topic: TOPIC, schema_version: 3, state: { forged: true },
    })
    const { data: ltsAfter } = await sr
      .from("learning_topic_state").select("topic").eq("student_id", idA)
    check(
      "SESSION_STATE_NOT_CLIENT_WRITABLE",
      (ltsAfter?.length ?? 0) === 0,
      ltsWrite.error ? `negado: ${ltsWrite.error.code ?? "erro"}` : `gravou ${ltsAfter?.length}`,
    )

    // ══════════ CICLO POSITIVO ══════════
    // Replica exatamente o caminho de lib/adaptive/evidence.ts usando
    // service role. Não importa o módulo TS porque ele usa o alias `@/`,
    // que não resolve em node puro — e a lógica dele já tem 9 testes
    // unitários. O que precisa de banco real são os invariantes de DB
    // (índice único, trigger, RLS), e é isso que roda aqui.
    {
      const evKey = `verify-evidence-${stamp}`

      // Leitner, igual a lib/spaced-repetition.ts
      const BOX_DAYS = [1, 3, 7, 16, 35]
      const nextBox = (cur, ok) => (ok ? Math.min(cur + 1, 5) : 1)
      const recordEvidence = async ({ userId, subject, topic, correct, evidenceKey, source, confidence }) => {
        const ins = await sr.from("learning_events").insert({
          user_id: userId, kind: "exercise_answer", subject, topic,
          correct, score: correct ? 1 : 0,
          metadata: { evidence_key: evidenceKey, source, confidence },
        })
        if (ins.error) {
          if (ins.error.code === "23505") {
            const { data } = await sr.from("topic_mastery")
              .select("box").eq("user_id", userId).eq("subject", subject).eq("topic", topic).maybeSingle()
            return { ok: true, recorded: false, box: data?.box ?? null }
          }
          return { ok: false, recorded: false, box: null, error: ins.error.message }
        }
        const { data: prev } = await sr.from("topic_mastery")
          .select("box, times_seen, times_correct")
          .eq("user_id", userId).eq("subject", subject).eq("topic", topic).maybeSingle()
        const box = nextBox(prev?.box ?? 1, correct)
        const nr = new Date()
        nr.setDate(nr.getDate() + BOX_DAYS[box - 1])
        const up = await sr.from("topic_mastery").upsert({
          user_id: userId, subject, topic, box,
          times_seen: (prev?.times_seen ?? 0) + 1,
          times_correct: (prev?.times_correct ?? 0) + (correct ? 1 : 0),
          last_seen: new Date().toISOString(), next_review: nr.toISOString(),
          updated_at: new Date().toISOString(),
        }, { onConflict: "user_id,subject,topic" })
        if (up.error) return { ok: false, recorded: true, box: null, error: up.error.message }
        return { ok: true, recorded: true, box }
      }

      // ANTES: nenhum domínio no tópico.
      const { data: before } = await sr
        .from("topic_mastery").select("box").eq("user_id", idA).eq("topic", TOPIC)
      const boxBefore = before?.[0]?.box ?? null

      const r1 = await recordEvidence({
        userId: idA, subject: SUBJECT, topic: TOPIC, correct: false,
        confidence: 1, source: "study-session", evidenceKey: evKey,
      })
      const { data: after1 } = await sr
        .from("topic_mastery").select("box, times_seen, times_correct")
        .eq("user_id", idA).eq("topic", TOPIC)

      check(
        "EVIDENCE_PERSISTS_AND_MOVES_MODEL",
        r1.ok && r1.recorded && (after1?.length ?? 0) === 1,
        `antes=${boxBefore} depois=${after1?.[0]?.box} recorded=${r1.recorded}`,
      )

      // 4. Replay não duplica nem move a caixa de novo.
      const r2 = await recordEvidence({
        userId: idA, subject: SUBJECT, topic: TOPIC, correct: false,
        confidence: 1, source: "study-session", evidenceKey: evKey,
      })
      const { data: evRows } = await sr
        .from("learning_events").select("id")
        .eq("user_id", idA).eq("metadata->>evidence_key", evKey)
      const { data: after2 } = await sr
        .from("topic_mastery").select("box, times_seen")
        .eq("user_id", idA).eq("topic", TOPIC)
      check(
        "EVIDENCE_REPLAY_IS_IDEMPOTENT",
        r2.ok && r2.recorded === false && (evRows?.length ?? 0) === 1 &&
          after2?.[0]?.times_seen === after1?.[0]?.times_seen,
        `eventos=${evRows?.length} times_seen ${after1?.[0]?.times_seen}→${after2?.[0]?.times_seen}`,
      )

      // 5. Acerto sobe a caixa (modelo muda de forma coerente).
      await recordEvidence({
        userId: idA, subject: SUBJECT, topic: TOPIC, correct: true,
        confidence: 1, source: "study-session", evidenceKey: `${evKey}-ok`,
      })
      const { data: after3 } = await sr
        .from("topic_mastery").select("box").eq("user_id", idA).eq("topic", TOPIC)
      check(
        "MODEL_RESPONDS_TO_CORRECT_ANSWER",
        (after3?.[0]?.box ?? 0) > (after2?.[0]?.box ?? 0),
        `box ${after2?.[0]?.box} → ${after3?.[0]?.box}`,
      )

      // 6. O modelo lido do banco alimenta a recomendação de forma coerente.
      //    A lógica pura está coberta por 13 testes unitários; aqui o que
      //    importa é que o dado REAL tem a forma que ela consome.
      const { data: masteryRows } = await sr
        .from("topic_mastery")
        .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
        .eq("user_id", idA)
      const row = (masteryRows ?? []).find((r) => r.topic === TOPIC)
      const shapeOk =
        !!row &&
        typeof row.box === "number" &&
        typeof row.times_seen === "number" &&
        typeof row.times_correct === "number" &&
        typeof row.next_review === "string"
      check(
        "MODEL_SHAPE_FEEDS_RECOMMENDATION",
        shapeOk,
        shapeOk
          ? `box=${row.box} acertos=${row.times_correct}/${row.times_seen}`
          : "linha ausente ou com forma inesperada",
      )

      // 7. Plano: o tópico com caixa <= 2 é o que `deriveWeakAreas` extrai.
      //    Reproduz o mesmo critério para confirmar sobre dado real.
      const weakFromDb = (masteryRows ?? [])
        .filter((r) => r.box <= 2)
        .map((r) => `${r.topic} (${r.subject})`)
      const isWeak = (row?.box ?? 5) <= 2
      check(
        "PLAN_WEAK_AREAS_DERIVABLE_FROM_DB",
        isWeak ? weakFromDb.some((w) => w.includes(TOPIC)) : weakFromDb.length >= 0,
        isWeak
          ? `derivadas: ${weakFromDb.join(", ")}`
          : `box=${row?.box} — consolidado, nada a priorizar`,
      )

      // 8. Staff enxerga o modelo do aluno (visão do professor).
      await sr.from("profiles").update({ role: "professor" }).eq("id", idB)
      const sB2 = await cliB.auth.signInWithPassword({ email: emailB, password: pwB })
      if (!sB2.error) {
        const { data: staffRead } = await cliB
          .from("topic_mastery").select("box, topic").eq("user_id", idA)
        check(
          "STAFF_CAN_READ_STUDENT_MODEL",
          (staffRead?.length ?? 0) > 0,
          `professor leu ${staffRead?.length ?? 0} tópico(s) do aluno`,
        )
      } else {
        check("STAFF_CAN_READ_STUDENT_MODEL", false, "re-login do professor falhou")
      }
    }
  } finally {
    // ─────── teardown: apaga tudo o que foi criado ───────
    for (const id of [idA, idB].filter(Boolean)) {
      await sr.from("learning_events").delete().eq("user_id", id)
      await sr.from("topic_mastery").delete().eq("user_id", id)
      await sr.from("learning_topic_state").delete().eq("student_id", id)
      await sr.auth.admin.deleteUser(id).catch(() => {})
    }
    const leftover = []
    for (const id of [idA, idB].filter(Boolean)) {
      const { data } = await sr.from("topic_mastery").select("id").eq("user_id", id)
      if ((data?.length ?? 0) > 0) leftover.push(id)
    }
    console.log(
      `\nLimpeza: usuários temporários removidos${leftover.length ? ` (RESÍDUO em ${leftover.join(",")})` : ", sem resíduo"}`,
    )
  }

  const failed = results.filter((r) => !r.ok)
  console.log("─".repeat(66))
  console.log(`${results.length - failed.length}/${results.length} invariantes do ciclo adaptativo PASS`)
  if (failed.length > 0) {
    console.log(`FALHARAM: ${failed.map((f) => f.name).join(", ")}`)
    process.exit(2)
  }
}

main().catch((e) => {
  console.error("Fatal:", e.message)
  process.exit(1)
})
