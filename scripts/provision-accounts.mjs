// scripts/provision-accounts.mjs
// Provisão idempotente das 4 contas base do Atenis no Supabase novo.
//
// Contas:
//   1. bruno.muniz@conceptedu.com.br         → leadership
//   2. Davi@donati.com.br                    → professor (todas séries + matérias)
//   3. Davi.donati@conceptstudent.com.br     → student  (grade_level=11th_grade)
//   4. anonimo15790948@gmail.com             → admin com UUID FIXO (SUPER_ADMIN_ID)
//
// Uso (senhas via env vars, nunca hardcoded):
//   P_BRUNO=... P_DAVI_PROF=... P_DAVI_STU=... P_ANONIMO=... \
//     PATH="$HOME/.local/node/bin:$PATH" node scripts/provision-accounts.mjs
//
// Idempotente:
//   - Se auth.users tem o email → atualiza senha
//   - Se não tem → cria (com id fixo p/ super admin; auto id p/ demais)
//   - profiles é upsert com onConflict: id (override do trigger handle_new_user
//     que cria com role='student' default)
//
// Segurança:
//   - Service role lido de .env.local (nunca via argv/log)
//   - Senhas lidas de env vars (nunca ecoadas em stdout)
//   - Nenhum secret aparece no relatório final

import fs from "node:fs/promises"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { createClient } from "@supabase/supabase-js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Espelha lib/super-admin.ts SUPER_ADMIN_ID (também hardcoded em migration 019).
// Precisa ser o mesmo UUID pra is_super_admin() reconhecer.
const SUPER_ADMIN_ID = "654ace27-861f-47c2-a918-993ef1b3f993"

// 7 séries válidas (constraint profiles_grade_level_check em 001+006).
const ALL_GRADES = [
  "6th_grade",
  "7th_grade",
  "8th_grade",
  "9th_grade",
  "10th_grade",
  "11th_grade",
  "12th_grade",
]

// 8 matérias (espelha lib/subjects.ts SUBJECTS).
const ALL_SUBJECTS = [
  "ingles",
  "portugues",
  "social_science",
  "natural_science",
  "ap_electives",
  "matematica",
  "mentorship",
  "x_block_electives",
]

// teaching_assignments: cada série mapeada pra todas as 8 matérias.
const ALL_ASSIGNMENTS = Object.fromEntries(
  ALL_GRADES.map((g) => [g, [...ALL_SUBJECTS]]),
)

const ACCOUNTS = [
  {
    email: "bruno.muniz@conceptedu.com.br",
    passEnv: "P_BRUNO",
    fixedId: null,
    profile: {
      role: "leadership",
      full_name: "Bruno Muniz",
      leadership_title: "Liderança Concept",
    },
  },
  {
    email: "Davi@donati.com.br",
    passEnv: "P_DAVI_PROF",
    fixedId: null,
    profile: {
      role: "professor",
      full_name: "Davi Donati",
      teaching_grades: ALL_GRADES,
      teaching_natural_sub: ["fisica", "quimica", "biologia"],
      teaching_assignments: ALL_ASSIGNMENTS,
    },
  },
  {
    email: "Davi.donati@conceptstudent.com.br",
    passEnv: "P_DAVI_STU",
    fixedId: null,
    profile: {
      role: "student",
      full_name: "Davi Donati (estudante)",
      grade_level: "11th_grade",
    },
  },
  {
    email: "anonimo15790948@gmail.com",
    passEnv: "P_ANONIMO",
    fixedId: SUPER_ADMIN_ID,
    profile: {
      role: "admin",
      full_name: "Admin Principal",
    },
  },
]

async function loadEnv() {
  const envPath = path.join(__dirname, "..", ".env.local")
  const raw = await fs.readFile(envPath, "utf8")
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}

async function findByEmail(sb, email) {
  let page = 1
  while (page <= 5) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw new Error(`listUsers: ${error.message}`)
    const found = data.users.find(
      (u) => (u.email || "").toLowerCase() === email.toLowerCase(),
    )
    if (found) return found
    if (data.users.length < 200) return null
    page++
  }
  return null
}

async function findById(sb, id) {
  try {
    const { data, error } = await sb.auth.admin.getUserById(id)
    if (error) return null
    return data?.user || null
  } catch {
    return null
  }
}

async function ensureAuthUser(sb, account) {
  const password = process.env[account.passEnv]

  // Caso 1: UUID fixo (super admin)
  if (account.fixedId) {
    const byId = await findById(sb, account.fixedId)
    if (byId) {
      if ((byId.email || "").toLowerCase() !== account.email.toLowerCase()) {
        throw new Error(
          `UUID ${account.fixedId} já em uso por outro email (${byId.email}).` +
            ` Não vou sobrescrever pra evitar perda de dados.`,
        )
      }
      const { error } = await sb.auth.admin.updateUserById(byId.id, {
        password,
        email_confirm: true,
      })
      if (error) throw new Error(`updateUserById: ${error.message}`)
      return { id: byId.id, action: "password-updated" }
    }
    const byEmail = await findByEmail(sb, account.email)
    if (byEmail) {
      throw new Error(
        `Email ${account.email} já existe com UUID ${byEmail.id},` +
          ` mas o esperado é ${account.fixedId}.` +
          ` Delete o user pelo dashboard antes de re-rodar.`,
      )
    }
    const { data, error } = await sb.auth.admin.createUser({
      id: account.fixedId,
      email: account.email,
      password,
      email_confirm: true,
    })
    if (error) throw new Error(`createUser (id fixo): ${error.message}`)
    return { id: data.user.id, action: "created-with-fixed-id" }
  }

  // Caso 2: UUID auto
  const byEmail = await findByEmail(sb, account.email)
  if (byEmail) {
    const { error } = await sb.auth.admin.updateUserById(byEmail.id, {
      password,
      email_confirm: true,
    })
    if (error) throw new Error(`updateUserById: ${error.message}`)
    return { id: byEmail.id, action: "password-updated" }
  }
  const { data, error } = await sb.auth.admin.createUser({
    email: account.email,
    password,
    email_confirm: true,
  })
  if (error) throw new Error(`createUser: ${error.message}`)
  return { id: data.user.id, action: "created" }
}

async function upsertProfile(sb, userId, account) {
  // Trigger handle_new_user já criou row com role='student' por default
  // e (dependendo da migration) full_name/email. Aqui damos override total
  // com service_role (bypassa RLS + revoke update(role)).
  const patch = { id: userId, ...account.profile }
  // Limpa campos incompatíveis com a role (defensivo — reflete lógica de
  // staff_change_role em migration 021/023).
  if (patch.role !== "student") patch.grade_level = null
  if (patch.role !== "professor") {
    patch.teaching_grades = null
    patch.teaching_natural_sub = null
    patch.teaching_assignments = {}
  }
  if (patch.role !== "leadership") patch.leadership_title = null

  // Marca o onboarding como concluído. Sem isso, a guarda de uso único da
  // migration 028 (que só bloqueia promoção quando onboarding_completed_at
  // não é nulo) deixaria a conta provisionada se auto-promover uma vez via
  // apply_signup_intent — a role aqui é definida por decisão operacional, o
  // usuário não deve poder trocá-la depois.
  patch.onboarding_completed_at = new Date().toISOString()

  const { error } = await sb
    .from("profiles")
    .upsert(patch, { onConflict: "id" })
  if (error) throw new Error(`profiles upsert: ${error.message}`)
}

async function verifyLogin(url, anonKey, account) {
  const anon = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data, error } = await anon.auth.signInWithPassword({
    email: account.email,
    password: process.env[account.passEnv],
  })
  if (error) return { login: "FAILED", reason: error.message }
  return {
    login: data.session?.access_token ? "OK" : "NO_SESSION",
    signed_user_id: data.user?.id || null,
  }
}

async function verifyProfile(sb, userId, expectedRole) {
  const { data, error } = await sb
    .from("profiles")
    .select(
      "id, role, full_name, grade_level, teaching_grades, teaching_natural_sub, teaching_assignments, leadership_title, email",
    )
    .eq("id", userId)
    .maybeSingle()
  if (error) return { profile: "ERROR", reason: error.message }
  if (!data) return { profile: "MISSING" }
  if (data.role !== expectedRole) {
    return { profile: "ROLE_MISMATCH", got: data.role }
  }
  return { profile: "OK" }
}

async function main() {
  await loadEnv()

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !anonKey || !serviceKey) {
    console.error(
      "ERRO: faltam NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY em .env.local",
    )
    process.exit(1)
  }

  if (!url.includes("dpjgmdfddjwuryivgdap")) {
    console.error(
      `ERRO: NEXT_PUBLIC_SUPABASE_URL não referencia o projeto novo dpjgmdfddjwuryivgdap.` +
        ` Abortando pra não escrever no projeto errado.`,
    )
    process.exit(1)
  }

  for (const a of ACCOUNTS) {
    if (!process.env[a.passEnv]) {
      console.error(`ERRO: env ${a.passEnv} ausente pra ${a.email}`)
      process.exit(1)
    }
  }

  const sb = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const report = []
  for (const account of ACCOUNTS) {
    try {
      const { id, action } = await ensureAuthUser(sb, account)
      await upsertProfile(sb, id, account)
      const login = await verifyLogin(url, anonKey, account)
      const prof = await verifyProfile(sb, id, account.profile.role)
      report.push({
        email: account.email,
        role: account.profile.role,
        uuid_fixed: account.fixedId ? "yes" : "no",
        user_id: id,
        action,
        profile: prof.profile,
        profile_note: prof.reason || prof.got || "",
        login: login.login,
        login_note: login.reason || "",
      })
    } catch (e) {
      report.push({
        email: account.email,
        role: account.profile.role,
        uuid_fixed: account.fixedId ? "yes" : "no",
        user_id: null,
        action: "ERROR",
        reason: String(e.message || e),
      })
    }
  }

  console.log("\n=== Relatório de provisão ===")
  console.log(JSON.stringify(report, null, 2))

  // Sanity extra: contar users vs profiles + órfãos
  try {
    const { data: allUsers } = await sb.auth.admin.listUsers({
      page: 1,
      perPage: 200,
    })
    const { data: allProfiles } = await sb.from("profiles").select("id, role")
    const userIds = new Set((allUsers?.users || []).map((u) => u.id))
    const profileIds = new Set((allProfiles || []).map((p) => p.id))
    const orphanUsers = [...userIds].filter((id) => !profileIds.has(id))
    const orphanProfiles = [...profileIds].filter((id) => !userIds.has(id))
    console.log(`\n=== Sanity ===`)
    console.log(`Auth users: ${userIds.size}`)
    console.log(`Profiles:   ${profileIds.size}`)
    console.log(`Users sem profile: ${orphanUsers.length}`)
    console.log(`Profiles sem user: ${orphanProfiles.length}`)
    if (orphanUsers.length > 0) console.log(`  → users órfãos: ${orphanUsers}`)
    if (orphanProfiles.length > 0)
      console.log(`  → profiles órfãos: ${orphanProfiles}`)
  } catch (e) {
    console.log(`\n(Sanity check falhou: ${e.message})`)
  }

  // Exit code refletindo qualquer FALHA
  const hasFail = report.some(
    (r) => r.action === "ERROR" || r.login !== "OK" || r.profile !== "OK",
  )
  if (hasFail) {
    console.log("\nRESULTADO: FALHA em pelo menos uma conta. Ver relatório acima.")
    process.exit(2)
  }
  console.log("\nRESULTADO: 4/4 OK.")
}

main().catch((err) => {
  console.error("Fatal:", err.message)
  process.exit(1)
})
