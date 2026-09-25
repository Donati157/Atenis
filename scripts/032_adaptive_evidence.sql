-- 032_adaptive_evidence.sql
--
-- Torna o MODELO DO ALUNO server-authoritative e dá idempotência à evidência.
--
-- Problema 1 — domínio forjável (aberto hoje em produção):
--   A 025 criou tm_insert_own / tm_update_own / tm_delete_own em
--   topic_mastery com `auth.uid() = user_id`. Qualquer aluno logado pode
--     supabase.from("topic_mastery").upsert({ box: 5, ... })
--   e declarar domínio total sem responder nada. O modelo do aluno — que
--   passa a dirigir recomendação, plano e a visão do professor — não pode
--   ser escrito pelo cliente.
--
-- Problema 2 — correção alegada pelo cliente:
--   learning_events tem le_insert_own e lib/learning-events.ts grava do
--   browser, incluindo `correct`. É telemetria útil (chat_message,
--   correction_essay), mas o campo `correct` vindo do cliente não pode
--   valer como evidência avaliada.
--
-- Problema 3 — replay duplica evidência:
--   learning_events não tem chave natural. Reenviar a mesma resposta
--   contaria duas vezes e moveria a caixa Leitner duas vezes.
--
-- Solução:
--   1. topic_mastery vira somente-leitura para authenticated/anon. Só o
--      servidor (service_role, em lib/adaptive/evidence.ts) escreve.
--   2. Trigger em learning_events zera `correct`/`score` quando a escrita
--      vem de um cliente autenticado. Telemetria continua funcionando;
--      alegação de acerto, não. service_role tem auth.uid() nulo e passa.
--   3. Índice único parcial em metadata->>'evidence_key' dá idempotência
--      de replay sem tocar nas linhas existentes (todas têm a chave nula).
--
-- Idempotente. Não destrutivo. Não apaga nem altera dados existentes.

-- ========== 1. topic_mastery: só o servidor escreve ==========
drop policy if exists "tm_insert_own" on public.topic_mastery;
drop policy if exists "tm_update_own" on public.topic_mastery;
drop policy if exists "tm_delete_own" on public.topic_mastery;

revoke insert, update, delete on public.topic_mastery from authenticated;
revoke insert, update, delete on public.topic_mastery from anon;

-- tm_select_own e tm_select_staff (025) continuam: aluno lê o próprio
-- domínio, staff lê o de qualquer aluno. Leitura não muda.

-- ========== 2. learning_events: cliente não alega correção ==========
create or replace function public.guard_learning_event_claims()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- service_role / SQL direto / trigger interno: auth.uid() é nulo.
  -- É por aqui que lib/adaptive/evidence.ts grava evidência avaliada.
  if auth.uid() is null then
    return new;
  end if;

  -- Cliente autenticado: pode registrar a atividade, mas não pode dizer
  -- que acertou. Zera em vez de rejeitar pra não quebrar a telemetria
  -- existente (chat-interface, corretores ENEM/AP/GCD).
  new.correct := null;
  new.score := null;

  -- Também remove `evidence_key`. Sem isso, um aluno podia inserir uma
  -- linha de telemetria carregando a chave de idempotência de uma
  -- evidência futura; o índice único então trataria a evidência real como
  -- replay e o modelo dele congelaria. Chave de idempotência é artefato do
  -- servidor.
  if new.metadata ? 'evidence_key' then
    new.metadata := new.metadata - 'evidence_key';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_learning_event_claims on public.learning_events;
create trigger trg_guard_learning_event_claims
  before insert or update on public.learning_events
  for each row execute function public.guard_learning_event_claims();

-- ========== 3. Idempotência de evidência ==========
-- Só linhas com evidence_key entram no índice. As existentes têm a chave
-- nula, então o índice cria sem conflito e sem reescrever nada.
--
-- A chave é escopada por user_id de propósito. Com um índice global, o
-- aluno A poderia inserir uma linha com a evidence_key do aluno B e fazer
-- a evidência real de B ser tratada como replay. Escopando por usuário,
-- ninguém interfere no modelo de ninguém. (O trigger acima já remove
-- evidence_key de escrita de cliente; isto é a segunda barreira.)
create unique index if not exists learning_events_evidence_key_uniq
  on public.learning_events (user_id, (metadata ->> 'evidence_key'))
  where (metadata ->> 'evidence_key') is not null;

-- Índice de leitura para a visão do professor e do próprio aluno:
-- evidências avaliadas mais recentes por (aluno, matéria, tópico).
create index if not exists learning_events_evaluated_idx
  on public.learning_events (user_id, subject, topic, created_at desc)
  where correct is not null;

-- ========== 4. Estado da sessão guiada (vNext) ==========
-- Hoje o Runtime usa InMemoryLearningStore instanciado POR REQUEST
-- (app/api/vnext/session/route.ts:142), então o estado morre no fim da
-- request. O cliente reenvia o estado inteiro como `priorState`, e o
-- Runtime confia nele (lib/vnext/runtime/index.ts:240-241) sem validar
-- com deserializeState. Isso significa que mastery, attempts,
-- answeredSuccessfully e verifyPassStreak chegam como payload do browser.
--
-- Esta tabela é o destino do SupabaseLearningStore: o servidor passa a ser
-- dono do estado, o refresh deixa de apagar a sessão, e o cliente não
-- precisa mais mandar priorState.
--
-- O DDL segue o que já estava previsto em lib/vnext/learning/store.ts:15-18.
create table if not exists public.learning_topic_state (
  student_id uuid not null references auth.users(id) on delete cascade,
  topic text not null,
  schema_version smallint not null default 3,
  state jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (student_id, topic)
);

create index if not exists learning_topic_state_student_idx
  on public.learning_topic_state (student_id, updated_at desc);

alter table public.learning_topic_state enable row level security;

drop policy if exists "lts_select_own"   on public.learning_topic_state;
drop policy if exists "lts_select_staff" on public.learning_topic_state;

-- Aluno lê o próprio estado (a UI pode querer mostrar progresso).
-- Escrita é exclusiva do servidor: nenhuma policy de INSERT/UPDATE/DELETE,
-- e os grants abaixo são revogados. Só service_role escreve.
create policy "lts_select_own" on public.learning_topic_state
  for select using (auth.uid() = student_id);

create policy "lts_select_staff" on public.learning_topic_state
  for select using (public.is_staff());

revoke insert, update, delete on public.learning_topic_state from authenticated;
revoke insert, update, delete on public.learning_topic_state from anon;

notify pgrst, 'reload schema';
