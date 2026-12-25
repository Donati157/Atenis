// BANCO DE TESTE ISOLADO — prepara um projeto Supabase NOVO e vazio.
//
//   node scripts/db/bootstrap-test-db.mjs --print > /tmp/atenis-test-bootstrap.sql
//     → um único SQL (migrations 001–034 em ordem, sem 005/007) para colar no
//       SQL Editor do projeto de TESTE. Recusa rodar se perceber dados reais.
//
//   npm i --no-save @electric-sql/pglite && node scripts/db/bootstrap-test-db.mjs --verify
//     → aplica a mesma sequência num Postgres real local (PGlite, sem rede)
//       sobre um esboço do Supabase e confere: todas aplicam, o cadastro cria
//       perfil como ALUNO mesmo pedindo "admin", e o índice único da
//       evidência existe.
//
// Fora da sequência: 005 e 007 (promovem contas específicas a admin) e os
// RUN_ME_* (consolidações antigas, já contidas nas numeradas).
import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"

const DIR = fileURLToPath(new URL("..", import.meta.url))
const SKIP = new Set(["005", "007"])
const FILES = readdirSync(DIR).filter((f) => /^0\d\d_.*\.sql$/.test(f)).sort().filter((f) => !SKIP.has(f.slice(0, 3)))

const GUARD = `-- Atenis — bootstrap do banco de TESTE (gerado por scripts/db/bootstrap-test-db.mjs).
-- NUNCA rode no projeto de produção (dpjgmdfddjwuryivgdap).
do $$ begin
  if (select count(*) from auth.users) > 0 then
    raise exception 'Recusado: este projeto já tem usuários — use um projeto Supabase NOVO e vazio.';
  end if;
end $$;
`

const mode = process.argv[2]
if (mode === "--print") {
  process.stdout.write(GUARD)
  for (const f of FILES) process.stdout.write(`\n-- ===== ${f} =====\n${readFileSync(DIR + f, "utf8")}\n`)
  process.exit(0)
}
if (mode !== "--verify") {
  console.error("Uso: --print (SQL para o SQL Editor do projeto de teste) | --verify (PGlite, sem rede)")
  process.exit(2)
}

let PGlite
try {
  ;({ PGlite } = await import("@electric-sql/pglite"))
} catch {
  console.error("Instale antes: npm i --no-save @electric-sql/pglite")
  process.exit(2)
}
// Esboço mínimo do que o Supabase já traz (roles, auth, storage).
const STUB = `
create role anon; create role authenticated; create role service_role; create role supabase_admin;
create schema auth; create schema extensions; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, phone text,
  raw_user_meta_data jsonb default '{}'::jsonb, raw_app_meta_data jsonb default '{}'::jsonb,
  email_confirmed_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now(), deleted_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
`
const db = new PGlite()
await db.exec(STUB)
let failed = 0
for (const f of FILES) {
  try {
    await db.exec(readFileSync(DIR + f, "utf8"))
    console.log(`OK    ${f}`)
  } catch (e) {
    failed++
    console.log(`FALHA ${f} — ${String(e.message).split("\n")[0]}`)
  }
}
const checks = []
const ix = await db.query(`select 1 from pg_indexes where indexname = 'learning_events_evidence_key_uniq'`)
checks.push(["índice único da evidência existe", ix.rows.length === 1])
const u = await db.query(`insert into auth.users (email, raw_user_meta_data) values ('t@atenis-verify.test', '{"full_name":"T","role":"admin","grade_level":"8th_grade"}') returning id`)
const p = await db.query(`select role from public.profiles where id = $1`, [u.rows[0].id])
checks.push(["cadastro cria perfil como ALUNO mesmo pedindo admin", p.rows[0]?.role === "student"])
for (const t of ["profiles", "chat_threads", "chat_messages", "learning_events", "topic_mastery", "subscriptions"]) {
  const r = await db.query(`select 1 from information_schema.tables where table_schema = 'public' and table_name = $1`, [t])
  checks.push([`tabela ${t}`, r.rows.length === 1])
}
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`)
const bad = failed + checks.filter(([, ok]) => !ok).length
console.log(`\n${FILES.length - failed}/${FILES.length} migrations; ${checks.filter(([, ok]) => ok).length}/${checks.length} conferências`)
process.exit(bad ? 1 : 0)
