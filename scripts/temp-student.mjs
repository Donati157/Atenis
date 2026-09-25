// scripts/temp-student.mjs
// Cria/apaga um aluno temporário para os validadores rodarem sem exigir
// senha de conta real. Credencial vai para /tmp com modo 0600, nunca stdout.
// Uso: node scripts/temp-student.mjs create | destroy
import fs from "node:fs/promises"
import crypto from "node:crypto"
import { createClient } from "@supabase/supabase-js"

const P = "/Users/davidonati/Documents/Claude/Projects/Atenis"
const raw = await fs.readFile(`${P}/.env.local`, "utf8")
for (const l of raw.split("\n")) {
  const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
}
const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
)

const mode = process.argv[2]
const STATE = "/tmp/p0cred.json"

if (mode === "create") {
  const stamp = Date.now()
  const email = `p0-temp-${stamp}@atenis-verify.invalid`
  const password = `Px${crypto.randomBytes(18).toString("base64url")}`
  const { data, error } = await sb.auth.admin.createUser({
    email, password, email_confirm: true,
  })
  if (error) { console.error(`ERRO: ${error.message}`); process.exit(1) }
  await sb.from("profiles").upsert(
    { id: data.user.id, role: "student", full_name: "P0 Temp", grade_level: "11th_grade", onboarding_completed_at: new Date().toISOString() },
    { onConflict: "id" },
  )
  await fs.writeFile(STATE, JSON.stringify({ id: data.user.id, email, password }), { mode: 0o600 })
  console.log("criado")
} else if (mode === "destroy") {
  try {
    const { id } = JSON.parse(await fs.readFile(STATE, "utf8"))
    await sb.from("learning_events").delete().eq("user_id", id)
    await sb.from("topic_mastery").delete().eq("user_id", id)
    await sb.from("study_plans").delete().eq("user_id", id)
    await sb.auth.admin.deleteUser(id)
    await fs.unlink(STATE)
    console.log("removido")
  } catch (e) {
    console.log(`nada a remover (${e.message})`)
  }
}
