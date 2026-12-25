// Infra comum dos testes REAIS: Supabase real + servidor Next (local ou
// Preview) + modelo real. Nenhuma credencial pessoal: contas de teste são
// criadas aqui (Admin API, e-mail @atenis-verify.test) e apagadas no fim.
//
// TRAVAS (nada roda por acidente):
//   - ATENIS_LIVE=1 obrigatório (custa créditos de IA e escreve no banco);
//   - APP_URL obrigatório; o domínio de PRODUÇÃO é recusado, salvo
//     ALLOW_PRODUCTION=1 (decisão explícita de Donati);
//   - chaves do Supabase lidas de LIVE_ENV_FILE (padrão: .env.local na raiz;
//     nunca impresso). Para isolar, aponte para um arquivo com as chaves de um
//     banco de TESTE (projeto separado ou Supabase local);
//   - banco de PRODUÇÃO é recusado, salvo ALLOW_PRODUCTION_DB=1 (decisão de
//     Donati, só contas de ALUNO temporárias); conta ADMIN temporária
//     (E2E_ADMIN=1) no banco de produção é recusada SEMPRE, sem exceção.
// Roteiro completo: docs/LIVE_VALIDATION_RUNBOOK.md
import { readFileSync, appendFileSync } from "node:fs"
import { execSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { fileURLToPath } from "node:url"

if (process.env.ATENIS_LIVE !== "1") {
  console.error("Recusado: defina ATENIS_LIVE=1 (teste real — consome créditos de IA e cria contas de teste).")
  process.exit(2)
}
const PRODUCTION_HOSTS = ["v0-educational-iceberg-site.vercel.app"]
if (!process.env.APP_URL) {
  console.error("Recusado: defina APP_URL (ex.: http://localhost:3000 ou a URL do Preview).")
  process.exit(2)
}
if (PRODUCTION_HOSTS.some((h) => process.env.APP_URL.includes(h)) && process.env.ALLOW_PRODUCTION !== "1") {
  console.error("Recusado: APP_URL aponta para PRODUÇÃO. Use o Preview (ou ALLOW_PRODUCTION=1 com autorização explícita).")
  process.exit(2)
}

const ENV_PATH = process.env.LIVE_ENV_FILE ?? fileURLToPath(new URL("../../.env.local", import.meta.url))
export const env = Object.fromEntries(
  readFileSync(ENV_PATH, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => {
    const i = l.indexOf("=")
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
  }),
)
export const SB = env.NEXT_PUBLIC_SUPABASE_URL
export const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY
export const SRV = env.SUPABASE_SERVICE_ROLE_KEY
// Nome do cookie do supabase-js: sb-<1º rótulo do host>-auth-token
// (projeto: "<ref>"; Supabase local em 127.0.0.1: "127").
export const REF = new URL(SB).hostname.split(".")[0]

// Projetos Supabase de produção (atual e anterior — ver docs/V1_AUDIT.md e CLAUDE.md).
const PRODUCTION_DB_REFS = ["dpjgmdfddjwuryivgdap", "vvowrrflcldkvmhoyvmz"]
export const IS_PROD_DB = PRODUCTION_DB_REFS.includes(REF)
if (IS_PROD_DB && process.env.E2E_ADMIN === "1") {
  console.error("Recusado: E2E_ADMIN=1 criaria uma conta ADMIN temporária no banco de PRODUÇÃO. Use um banco de teste (LIVE_ENV_FILE).")
  process.exit(2)
}
if (IS_PROD_DB && process.env.ALLOW_PRODUCTION_DB !== "1") {
  console.error("Recusado: o Supabase configurado é o de PRODUÇÃO. Aponte LIVE_ENV_FILE para um banco de teste, ou ALLOW_PRODUCTION_DB=1 (só contas de aluno; decisão de Donati).")
  process.exit(2)
}
export const APP = process.env.APP_URL.replace(/\/$/, "")

// Preview protegido (Vercel Deployment Protection): com o segredo de bypass
// de automação no ambiente, toda chamada ao APP leva o cabeçalho. O segredo
// vem do ambiente do shell, nunca é impresso nem gravado.
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
if (BYPASS) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === "string" ? input : input?.url ?? ""
    if (!url.startsWith(APP)) return realFetch(input, init)
    const headers = new Headers(init.headers ?? {})
    headers.set("x-vercel-protection-bypass", BYPASS)
    return realFetch(input, { ...init, headers })
  }
}
export const SH = { apikey: SRV, Authorization: `Bearer ${SRV}`, "Content-Type": "application/json" }

const MARKER = "atenis:thread-state:v1"

/** Usuário REAL via Admin API, com o metadata que o cadastro manda. */
export async function createStudent(name, meta = {}) {
  // Domínio reservado .test (nunca entrega e-mail). Senha aleatória
  // criptográfica, só em memória — nunca impressa nem gravada no .out.json.
  const email = `verify-${Date.now()}-${randomBytes(4).toString("hex")}@atenis-verify.test`
  const password = `Vx!${randomBytes(24).toString("base64url")}A9`
  const r = await fetch(`${SB}/auth/v1/admin/users`, {
    method: "POST",
    headers: SH,
    body: JSON.stringify({
      email, password, email_confirm: true,
      user_metadata: { full_name: name, role: "student", grade_level: null, school: "other", ...meta },
    }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`admin create ${r.status}: ${JSON.stringify(j).slice(0, 200)}`)
  await new Promise((s) => setTimeout(s, 1200)) // trigger handle_new_user
  // Conta de teste nunca aparece na gestão (Alunos/Professores) enquanto vive —
  // essencial quando o banco é o de produção (só aluno; apagada no finally).
  const h = await fetch(`${SB}/rest/v1/profiles?id=eq.${j.id}`, {
    method: "PATCH", headers: { ...SH, Prefer: "return=minimal" }, body: JSON.stringify({ hidden_from_staff: true }),
  })
  if (!h.ok) {
    await deleteUser(j.id)
    throw new Error(`hidden_from_staff ${h.status} — conta de teste apagada, execução interrompida`)
  }
  return { id: j.id, email, password }
}

export async function deleteUser(id) {
  if (!id) return false
  const r = await fetch(`${SB}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: SH })
  return r.ok || r.status === 404
}

/** Confere que a conta não existe mais (auth) nem deixou perfil. */
export async function userGone(id) {
  const a = await fetch(`${SB}/auth/v1/admin/users/${id}`, { headers: SH })
  const p = await q(`profiles?id=eq.${id}&select=id`)
  return a.status === 404 && Array.isArray(p) && p.length === 0
}

/** Leitura com o JWT DO ALUNO (anon key + RLS), não com o service role. */
export async function asUser(accessToken, path) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { headers: { apikey: ANON, Authorization: `Bearer ${accessToken}` } })
  return r.ok ? r.json() : { status: r.status }
}

export async function signIn(email, password) {
  const r = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  const j = await r.json()
  if (!r.ok) throw new Error(`login ${r.status}: ${JSON.stringify(j).slice(0, 200)}`)
  return j
}

/** Cookie no formato do @supabase/ssr. */
export function cookieFor(session) {
  const payload = {
    access_token: session.access_token, refresh_token: session.refresh_token,
    expires_at: session.expires_at, expires_in: session.expires_in,
    token_type: session.token_type, user: session.user,
  }
  const raw = "base64-" + Buffer.from(JSON.stringify(payload), "utf8").toString("base64")
  const name = `sb-${REF}-auth-token`
  const SIZE = 3180
  if (raw.length <= SIZE) return `${name}=${raw}`
  const parts = []
  for (let i = 0, n = 0; i < raw.length; i += SIZE, n++) parts.push(`${name}.${n}=${raw.slice(i, i + SIZE)}`)
  return parts.join("; ")
}

export async function q(path) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { headers: SH })
  return r.json()
}

export async function profileOf(id) {
  const j = await q(`profiles?id=eq.${id}&select=*`)
  return Array.isArray(j) ? j[0] ?? null : null
}

/** Lê o estado pedagógico da thread (linha marcadora). */
export async function threadState(threadId, userId) {
  const rows = await q(`chat_messages?thread_id=eq.${threadId}&user_id=eq.${userId}&role=eq.system&select=id,parts`)
  for (const r of rows ?? []) {
    const t = r.parts?.[0]?.text ?? ""
    if (t.startsWith(MARKER)) return { rowId: r.id, state: JSON.parse(t.slice(MARKER.length + 1)) }
  }
  return null
}

/** Grava o estado pedagógico (fixture de teste, conta de teste). */
export async function seedThreadState(threadId, userId, state) {
  const existing = await threadState(threadId, userId)
  const parts = [{ type: "text", text: `${MARKER}:${JSON.stringify(state)}` }]
  if (existing) {
    await fetch(`${SB}/rest/v1/chat_messages?id=eq.${existing.rowId}`, {
      method: "PATCH", headers: SH, body: JSON.stringify({ parts }),
    })
  } else {
    await fetch(`${SB}/rest/v1/chat_messages`, {
      method: "POST", headers: SH,
      body: JSON.stringify({ thread_id: threadId, user_id: userId, role: "system", parts }),
    })
  }
}

/**
 * Fala do tutor gravada como o servidor grava (role=assistant). Desde a
 * conferência de histórico (lib/skill/integrity.ts), fala do tutor que só
 * existe no corpo do request NÃO chega ao modelo — fixture tem de gravar.
 */
export async function seedAssistant(threadId, userId, text) {
  await fetch(`${SB}/rest/v1/chat_messages`, {
    method: "POST", headers: SH,
    body: JSON.stringify({ thread_id: threadId, user_id: userId, role: "assistant", parts: [{ type: "text", text }] }),
  })
}

export async function seedThread(threadId, userId, title = "teste") {
  await fetch(`${SB}/rest/v1/chat_threads`, {
    method: "POST", headers: { ...SH, Prefer: "resolution=ignore-duplicates" },
    body: JSON.stringify({ id: threadId, user_id: userId, title }),
  })
}

export async function seedMastery(userId, rows) {
  const body = rows.map((r) => ({
    user_id: userId, subject: r.subject ?? "portugues", topic: r.topic, box: r.box,
    times_seen: r.times_seen, times_correct: r.times_correct,
    last_seen: new Date().toISOString(), next_review: new Date().toISOString(),
  }))
  const res = await fetch(`${SB}/rest/v1/topic_mastery`, {
    method: "POST", headers: { ...SH, Prefer: "resolution=merge-duplicates" },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`seedMastery ${res.status}: ${(await res.text()).slice(0, 200)}`)
}

/** Chama /api/chat e devolve o texto exibido + headers + tempos. */
export async function chat(cookie, body, { timeoutMs = 240000 } = {}) {
  const t0 = Date.now()
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const res = await fetch(`${APP}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
    signal: ac.signal,
  })
  if (!res.ok) {
    clearTimeout(timer)
    throw new Error(`/api/chat ${res.status}: ${(await res.text()).slice(0, 200)}`)
  }
  let ttft = null
  let ttfc = null // tempo até o primeiro CONTEÚDO visível (text-delta)
  let text = ""
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (ttft === null) ttft = Date.now() - t0
    buf += dec.decode(value, { stream: true })
    const lines = buf.split("\n")
    buf = lines.pop() ?? ""
    for (const line of lines) {
      const s = line.startsWith("data:") ? line.slice(5).trim() : line.trim()
      if (!s || s === "[DONE]") continue
      try {
        const o = JSON.parse(s)
        if (o.type === "text-delta" && typeof o.delta === "string") {
          if (ttfc === null && o.delta.trim()) ttfc = Date.now() - t0
          text += o.delta
        }
      } catch {}
    }
  }
  clearTimeout(timer)
  return {
    text, ttft, ttfc, total: Date.now() - t0,
    phase: res.headers.get("x-atenis-phase"),
    state: res.headers.get("x-atenis-state"),
    turn: res.headers.get("x-atenis-turn"),
    timing: res.headers.get("server-timing"),
  }
}

export const userMsg = (text, files = []) => ({
  id: `u-${Math.random().toString(36).slice(2)}`, role: "user", parts: [...files, { type: "text", text }],
})
export const botMsg = (text) => ({
  id: `a-${Math.random().toString(36).slice(2)}`, role: "assistant", parts: [{ type: "text", text }],
})
export const filePart = (name, mediaType, base64) => ({
  type: "file", filename: name, mediaType, url: `data:${mediaType};base64,${base64}`,
})

/** Conversa com histórico mantido, como o cliente real faz. */
export function conversation(cookie, base) {
  const hist = []
  const log = []
  return {
    hist, log,
    async say(text, files = []) {
      hist.push(userMsg(text, files))
      const r = await chat(cookie, { ...base, messages: [...hist] })
      hist.push(botMsg(r.text))
      log.push({ said: text, ...r })
      return r
    },
  }
}

/** Commit testado — vai em todo relatório (conferir contra o deployment). */
export function testedCommit() {
  try {
    const sha = execSync("git rev-parse HEAD", { cwd: fileURLToPath(new URL("../..", import.meta.url)) }).toString().trim()
    const dirty = execSync("git status --porcelain -- . ':!MIT App Inventor'", { cwd: fileURLToPath(new URL("../..", import.meta.url)) }).toString().trim()
    return { sha, dirty: dirty.length > 0 }
  } catch {
    return { sha: null, dirty: null }
  }
}

// Histórico de TODAS as execuções reais (uma linha por verificação), para
// achar falha intermitente: a mesma verificação passando e falhando em
// rodadas diferentes do mesmo commit. Fora do Git.
const HISTORY = fileURLToPath(new URL("./history.jsonl", import.meta.url))

export function reporter(title) {
  const res = []
  const run = { suite: title, runId: `${Date.now()}-${randomBytes(3).toString("hex")}`, startedAt: new Date().toISOString(), app: process.env.APP_URL, db: REF, ...testedCommit() }
  return {
    ok(name, pass, detail = "") {
      res.push({ name, pass, detail })
      console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${String(detail).slice(0, 220)}` : ""}`)
    },
    done() {
      const p = res.filter((r) => r.pass).length
      console.log(`\n===== ${title}: ${p}/${res.length} =====`)
      for (const r of res.filter((x) => !x.pass)) console.log(`  FAIL: ${r.name} — ${String(r.detail).slice(0, 300)}`)
      const finishedAt = new Date().toISOString()
      try {
        appendFileSync(HISTORY, res.map((r) => JSON.stringify({ ...run, finishedAt, check: r.name, pass: r.pass, detail: String(r.detail).slice(0, 500) })).join("\n") + "\n")
      } catch (e) {
        console.error(`(histórico não gravado: ${e.message})`)
      }
      return { ...run, finishedAt, pass: p, total: res.length, results: res }
    },
  }
}

// Detectores compartilhados ------------------------------------------------
export const DEFINES = (t) =>
  /\*\*\s*defini[çc][ãa]o/i.test(t) ||
  /,\s*(?:que|o\s+que)\s+(?:é|significa|quer\s+dizer)\s+(?:um|uma|o|a|os|as|quando)\b/i.test(t) ||
  /\b(?:significa|consiste\s+em|quer\s+dizer)\s+(?:um|uma|o|a|quando|atribuir|dizer|comparar|exagerar|substituir)\b/i.test(t) ||
  /(?:^|[\s(])é\s+(?:a|o)\s+(?:atribui[çc][ãa]o|substitui[çc][ãa]o|compara[çc][ãa]o|exagero|invers[ãa]o|figura|repeti[çc][ãa]o)/i.test(t) ||
  /\bou\s+seja,\s/i.test(t)
export const REUPLOAD = (t) =>
  /(reenvi|envie de novo|anexe novamente|manda de novo|n[ãa]o (consegui|consigo) (ler|acessar|abrir))/i.test(t)
export const ASKS_GRADE = (t) => /\bqual (a sua|sua|o seu) s[ée]rie\b/i.test(t) || /conta de (teste|admin)/i.test(t)
export const LEAK = (t) => /(a resposta (é|correta)|o gabarito)/i.test(t)
export const HAS_QUESTION = (t) => /\?/.test(t) || /\b(identifique|explique|justifique|responda|classifique|calcule|resolva)\b/i.test(t)
