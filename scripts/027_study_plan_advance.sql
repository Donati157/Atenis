-- 027_study_plan_advance.sql
-- Correção de race condition em "Marcar dia como concluído".
--
-- Bug anterior: UPDATE direto de study_plans.current_day pelo cliente,
-- sem validação atômica no servidor. Cliques rápidos avançavam múltiplos
-- dias porque o estado do React demorava a bloquear o botão.
--
-- Solução:
-- 1. Nova tabela study_plan_completions com unique(plan_id, day_number)
--    — impede duas conclusões do mesmo dia em qualquer ordem/latência.
-- 2. RPC atômica advance_study_plan_day(uuid, int) que:
--    - locka a row do plan com SELECT ... FOR UPDATE (serializa concorrência)
--    - valida que o day esperado ainda é o current_day (idempotência)
--    - INSERT em completions (unique já impede duplicata)
--    - UPDATE current_day + status (respeita último dia)
--    - retorna novo estado + flag `advanced` (true = avancou, false = no-op)
--
-- Idempotente. Chamadas repetidas com o mesmo expected_day retornam
-- estado atualizado sem avançar de novo.

create table if not exists public.study_plan_completions (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.study_plans(id) on delete cascade,
  day_number int not null check (day_number >= 1),
  user_id uuid not null references auth.users(id) on delete cascade,
  completed_at timestamptz not null default now(),
  unique (plan_id, day_number)
);

create index if not exists spc_plan_idx
  on public.study_plan_completions (plan_id);
create index if not exists spc_user_idx
  on public.study_plan_completions (user_id, completed_at desc);

alter table public.study_plan_completions enable row level security;

drop policy if exists "spc_select_own"   on public.study_plan_completions;
drop policy if exists "spc_insert_own"   on public.study_plan_completions;
drop policy if exists "spc_select_staff" on public.study_plan_completions;

-- Só SELECT é exposto ao cliente. INSERT/UPDATE/DELETE ficam sem policy de
-- propósito: quem grava é exclusivamente advance_study_plan_day, que é
-- SECURITY DEFINER e roda como owner da tabela (RLS não se aplica ao owner).
-- Se o cliente pudesse inserir aqui, falsificaria o histórico de conclusões.
create policy "spc_select_own" on public.study_plan_completions
  for select using (auth.uid() = user_id);

create policy "spc_select_staff" on public.study_plan_completions
  for select using (public.is_staff());

-- RPC atômica
drop function if exists public.advance_study_plan_day(uuid, int) cascade;

create function public.advance_study_plan_day(
  p_plan_id uuid,
  p_expected_day int
)
returns table (
  plan_id uuid,
  current_day int,
  status text,
  total_days int,
  advanced boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_cur int;
  v_status text;
  v_total int;
  v_new_day int;
  v_new_status text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- Lock atômico da row do plano. Segunda transação concorrente aguarda
  -- aqui até a primeira commitar.
  select p.user_id, p.current_day, p.status, jsonb_array_length(p.days)
    into v_owner, v_cur, v_status, v_total
  from public.study_plans p
  where p.id = p_plan_id
  for update;

  if not found then
    raise exception 'plan not found' using errcode = 'P0002';
  end if;

  if v_owner <> v_uid then
    raise exception 'access denied' using errcode = '42501';
  end if;

  -- Idempotência 1: plan não está mais ativo → retorna estado sem alterar
  if v_status <> 'active' then
    return query select p_plan_id, v_cur, v_status, v_total, false;
    return;
  end if;

  -- Idempotência 2: dia esperado não bate → outra requisição já avançou
  if v_cur <> p_expected_day then
    return query select p_plan_id, v_cur, v_status, v_total, false;
    return;
  end if;

  -- Registra conclusão. Unique(plan_id, day_number) impede duplicata
  -- mesmo se dois callers passarem pela validação em janela microscópica
  -- (não deveria acontecer com FOR UPDATE, mas defense-in-depth).
  insert into public.study_plan_completions (plan_id, day_number, user_id)
  values (p_plan_id, v_cur, v_uid)
  on conflict (plan_id, day_number) do nothing;

  -- Calcula próximo dia. Nunca ultrapassa total_days+1 (marker de "completed").
  v_new_day := least(v_cur + 1, v_total + 1);
  v_new_status := case
    when v_new_day > v_total then 'completed'
    else 'active'
  end;

  -- Libera a escrita de current_day para o trigger de guarda (030).
  -- `true` = local à transação, então reseta sozinho no fim desta chamada.
  -- O cliente não consegue setar esse GUC: PostgREST não expõe set_config e
  -- cada request roda na própria transação.
  perform set_config('atenis.plan_advance', 'on', true);

  update public.study_plans
    set current_day = v_new_day,
        status = v_new_status,
        updated_at = now()
    where id = p_plan_id;

  return query select p_plan_id, v_new_day, v_new_status, v_total, true;
end;
$$;

grant execute on function public.advance_study_plan_day(uuid, int) to authenticated;

notify pgrst, 'reload schema';
