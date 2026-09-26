-- 034_subscriptions.sql
--
-- Estado local da assinatura do aluno.
--
-- POR QUE É NECESSÁRIA
-- Não existe nenhuma estrutura equivalente no projeto (grep por
-- create table .*(subscription|customer|billing) em scripts/*.sql = vazio).
-- O provider (Stripe) é a fonte de verdade financeira, mas precisamos de
-- uma cópia local pra responder "esse aluno tem assinatura ativa?" sem ir
-- na API do provider a cada request.
--
-- SEPARAÇÃO DELIBERADA: assinatura NÃO é role.
--   profiles.role       → autorização (student/professor/leadership/admin)
--   subscriptions.status → estado financeiro (free/active/canceled/...)
-- Pagar não concede permissão administrativa, e um admin não vira assinante
-- por ser admin. Por isso esta tabela é separada de `profiles` e nada aqui
-- toca em role.
--
-- SEGURANÇA
-- O aluno LÊ o próprio estado (precisa, pra UI mostrar o plano) mas NUNCA
-- escreve: sem policy de INSERT/UPDATE/DELETE e com os grants revogados,
-- igual ao que a 032 fez com topic_mastery. Só o webhook (service role,
-- com assinatura criptográfica verificada) escreve aqui.
--
-- Nenhum dado de cartão é armazenado — nem número, nem CVV, nem validade.
-- Só identificadores opacos do provider.
--
-- NÃO altera nenhuma migration já aplicada. Idempotente. Não destrutiva.

create table if not exists public.subscriptions (
  -- Um registro por aluno. A PK é o próprio user_id: um aluno tem no
  -- máximo uma assinatura corrente.
  user_id uuid primary key references auth.users(id) on delete cascade,

  provider text not null default 'stripe',
  -- Identificadores opacos do provider. Não são segredo, mas também não
  -- servem pra nada sem a secret key do servidor.
  provider_customer_id text,
  provider_subscription_id text,

  -- Espelha os status do Stripe + 'free' para quem nunca assinou.
  status text not null default 'free'
    check (status in (
      'free',
      'trialing',
      'active',
      'past_due',
      'canceled',
      'incomplete',
      'incomplete_expired',
      'unpaid',
      'paused'
    )),

  price_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Webhook chega identificando o customer/subscription, não o user_id —
-- então precisamos buscar por esses campos.
create unique index if not exists subscriptions_provider_customer_idx
  on public.subscriptions (provider_customer_id)
  where provider_customer_id is not null;

create unique index if not exists subscriptions_provider_subscription_idx
  on public.subscriptions (provider_subscription_id)
  where provider_subscription_id is not null;

alter table public.subscriptions enable row level security;

drop policy if exists "sub_select_own"   on public.subscriptions;
drop policy if exists "sub_select_staff" on public.subscriptions;

-- Aluno lê o PRÓPRIO estado. Não lê o de mais ninguém.
create policy "sub_select_own" on public.subscriptions
  for select using (auth.uid() = user_id);

-- Staff lê pra suporte ("esse aluno está com pagamento em atraso?").
create policy "sub_select_staff" on public.subscriptions
  for select using (public.is_staff());

-- Escrita é exclusivamente server-side. Sem estes revokes, um aluno poderia
-- dar upsert em {status:'active'} e liberar acesso sem pagar.
revoke insert, update, delete on public.subscriptions from authenticated;
revoke insert, update, delete on public.subscriptions from anon;

-- Defesa em profundidade, no mesmo padrão da 029/032: mesmo que algum grant
-- de tabela sobreviva, o trigger barra a escrita vinda de um cliente
-- autenticado. service_role tem auth.uid() nulo e passa.
create or replace function public.guard_subscription_writes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;
  raise exception 'assinatura só pode ser alterada pelo servidor'
    using errcode = '42501';
end;
$$;

drop trigger if exists trg_guard_subscription_writes on public.subscriptions;
create trigger trg_guard_subscription_writes
  before insert or update or delete on public.subscriptions
  for each row execute function public.guard_subscription_writes();

-- ========== Idempotência de webhook ==========
-- O Stripe reenvia eventos (retry, replay manual, entrega duplicada). Sem
-- isto, o mesmo evento seria processado duas vezes. A PK no event_id
-- transforma reprocessamento em violação de unicidade, que o handler trata
-- como "já visto".
create table if not exists public.billing_events (
  event_id text primary key,
  type text not null,
  received_at timestamptz not null default now()
);

alter table public.billing_events enable row level security;

-- Nenhuma policy: ninguém lê nem escreve via PostgREST. Só service role,
-- que bypassa RLS. É log interno de infraestrutura, não dado de usuário.
revoke all on public.billing_events from authenticated;
revoke all on public.billing_events from anon;

notify pgrst, 'reload schema';
