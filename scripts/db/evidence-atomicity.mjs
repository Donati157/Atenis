// PROVA DE ATOMICIDADE — evidência duplicada com Postgres REAL (PGlite),
// sem rede, sem Supabase, sem créditos.
//
//   npm i --no-save @electric-sql/pglite   (ou --offline, se já estiver no cache)
//   node scripts/db/evidence-atomicity.mjs
//
// Aplica a migration 032 VERBATIM sobre um esquema mínimo e executa o mesmo
// fluxo de lib/adaptive/evidence.ts → recordEvidence:
//   1) INSERT em learning_events com metadata.evidence_key (um comando, autocommit);
//   2) só se o INSERT passou: lê topic_mastery e faz upsert.
// Duas "instâncias" do servidor = duas execuções independentes do fluxo, sem
// memória compartilhada; o único ponto comum é o banco. Testa as duas ordens
// de intercalação, 12 envios disparados juntos e o CONTROLE sem o índice
// (prova que é o índice — e não a sorte — que impede a contagem dupla).
import { readFileSync } from "node:fs"

let PGlite
try {
  ;({ PGlite } = await import("@electric-sql/pglite"))
} catch {
  console.error("Instale antes: npm i --no-save @electric-sql/pglite")
  process.exit(2)
}

const MIGRATION = readFileSync(new URL("../032_adaptive_evidence.sql", import.meta.url), "utf8")

// Esquema mínimo que a 032 pressupõe (o resto do Supabase não importa aqui).
const BASE = `
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
-- auth.uid(): nulo = service_role (servidor); definido = cliente autenticado.
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function public.is_staff() returns boolean language sql stable as $$ select false $$;
create table public.learning_events (
  id bigserial primary key, user_id uuid not null, kind text, subject text, topic text,
  correct boolean, score numeric, metadata jsonb, created_at timestamptz default now());
create table public.topic_mastery (
  user_id uuid, subject text, topic text, box int, times_seen int, times_correct int,
  last_seen timestamptz, next_review timestamptz, updated_at timestamptz,
  primary key (user_id, subject, topic));
alter table public.topic_mastery enable row level security;
create policy tm_insert_own on public.topic_mastery for insert with check (true);
insert into auth.users values ('00000000-0000-4000-8000-000000000001');
`
const U = "00000000-0000-4000-8000-000000000001"

async function fresh({ withIndex = true } = {}) {
  const db = new PGlite()
  await db.exec(BASE)
  await db.exec(MIGRATION)
  if (!withIndex) await db.exec("drop index public.learning_events_evidence_key_uniq")
  return db
}

/** Uma "instância": passos do recordEvidence, expostos para intercalar. */
function instance(db, key) {
  return {
    async insert() {
      try {
        await db.query(
          `insert into public.learning_events (user_id, kind, subject, topic, correct, score, metadata)
           values ($1, 'exercise_answer', 'Matemática', 'frações', true, 1, $2)`,
          [U, JSON.stringify({ evidence_key: key, source: "chat" })],
        )
        return "inserted"
      } catch (e) {
        if (e.code === "23505") return "replay"
        throw e
      }
    },
    async mastery() {
      const cur = (await db.query(
        `select times_seen from public.topic_mastery where user_id=$1 and subject='Matemática' and topic='frações'`, [U],
      )).rows[0]
      await db.query(
        `insert into public.topic_mastery (user_id, subject, topic, box, times_seen, times_correct, updated_at)
         values ($1,'Matemática','frações',1,$2,$2,now())
         on conflict (user_id, subject, topic) do update set times_seen = excluded.times_seen, times_correct = excluded.times_correct`,
        [U, (cur?.times_seen ?? 0) + 1],
      )
    },
  }
}

async function count(db) {
  const ev = (await db.query(`select count(*)::int n from public.learning_events where metadata->>'evidence_key' is not null`)).rows[0].n
  const ts = (await db.query(`select coalesce(max(times_seen),0)::int n from public.topic_mastery`)).rows[0].n
  return { events: ev, timesSeen: ts }
}

const results = []
const check = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`)
}
const KEY = "chat:t1:m4.aaaaaaaa:tpa-9:0:frações"

// 1. Intercalação A-insert, B-insert, B-pula, A-mastery.
{
  const db = await fresh()
  const A = instance(db, KEY), B = instance(db, KEY)
  const a = await A.insert(), b = await B.insert()
  if (a === "inserted") await A.mastery()
  if (b === "inserted") await B.mastery()
  const c = await count(db)
  check("ordem A→B: segunda instância recebe 23505 e não mexe no domínio", a === "inserted" && b === "replay" && c.events === 1 && c.timesSeen === 1, JSON.stringify({ a, b, ...c }))
}
// 2. Ordem inversa (B grava primeiro).
{
  const db = await fresh()
  const A = instance(db, KEY), B = instance(db, KEY)
  const b = await B.insert(), a = await A.insert()
  if (b === "inserted") await B.mastery()
  if (a === "inserted") await A.mastery()
  const c = await count(db)
  check("ordem B→A: idem", b === "inserted" && a === "replay" && c.events === 1 && c.timesSeen === 1, JSON.stringify({ a, b, ...c }))
}
// 3. Doze envios disparados juntos (duplo clique × abas × instâncias).
{
  const db = await fresh()
  const outs = await Promise.all(Array.from({ length: 12 }, async () => {
    const i = instance(db, KEY)
    const r = await i.insert()
    if (r === "inserted") await i.mastery()
    return r
  }))
  const c = await count(db)
  check("12 envios simultâneos: exatamente 1 evidência e 1 passo no domínio", outs.filter((o) => o === "inserted").length === 1 && c.events === 1 && c.timesSeen === 1, JSON.stringify({ inserted: outs.filter((o) => o === "inserted").length, ...c }))
}
// 4. Tentativa legítima nova (chave diferente) conta.
{
  const db = await fresh()
  const A = instance(db, KEY), B = instance(db, KEY.replace("tpa-9", "tpa-10"))
  if ((await A.insert()) === "inserted") await A.mastery()
  if ((await B.insert()) === "inserted") await B.mastery()
  const c = await count(db)
  check("controle: nova tentativa (nova fala do tutor) conta de novo", c.events === 2 && c.timesSeen === 2, JSON.stringify(c))
}
// 5. Cliente autenticado não consegue "envenenar" a chave antes do servidor.
{
  const db = await fresh()
  await db.exec(`set test.uid = '${U}'`)
  await instance(db, KEY).insert() // escrita de cliente com a chave futura
  await db.exec(`set test.uid = ''`)
  const row = (await db.query(`select correct, metadata from public.learning_events`)).rows[0]
  const srv = await instance(db, KEY).insert()
  check("cliente: trigger remove evidence_key e zera correct; a evidência real do servidor entra", row.correct === null && !("evidence_key" in row.metadata) && srv === "inserted", JSON.stringify({ clientRow: row, server: srv }))
}
// 6. CONTROLE NEGATIVO: sem o índice único, a mesma corrida conta em dobro.
{
  const db = await fresh({ withIndex: false })
  const A = instance(db, KEY), B = instance(db, KEY)
  const a = await A.insert(), b = await B.insert()
  if (a === "inserted") await A.mastery()
  if (b === "inserted") await B.mastery()
  const c = await count(db)
  check("controle negativo (índice removido): a corrida GRAVA 2 — o teste detecta a falta da proteção", c.events === 2 && c.timesSeen === 2, JSON.stringify({ a, b, ...c }))
}

const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed}/${results.length} ok`)
process.exit(failed ? 1 : 0)
