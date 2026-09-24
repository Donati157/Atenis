-- 030_plan_day_guard.sql
--
-- FECHA o bypass de study_plans.current_day pelo cliente.
--
-- Problema: a policy sp_update_own (010:79) é
--   `for update using (auth.uid() = user_id)`
-- sem WITH CHECK e sem restrição de coluna. O dono do plano pode fazer
--   supabase.from("study_plans").update({ current_day: 7 }).eq("id", planId)
-- e pular o plano inteiro, ignorando a RPC atômica advance_study_plan_day
-- (027) e a tabela study_plan_completions.
--
-- Mesma limitação do 029: REVOKE por coluna não vence GRANT de tabela.
-- Por isso a guarda é um trigger BEFORE UPDATE, que roda sempre.
--
-- Campos congelados para o cliente:
--   current_day  — só avança pela RPC (um dia por vez, com registro em
--                  study_plan_completions)
--   days         — muda total_days e portanto o % de progresso; a aplicação
--                  nunca faz UPDATE nesse campo (plan-builder.tsx:87 só faz
--                  INSERT), então congelar não quebra nada
--   user_id      — impede reatribuir o plano para outra pessoa
--
-- Campos que o cliente CONTINUA podendo alterar (fluxos legítimos):
--   status       — plan-view.tsx:80 (Pausar / Retomar)
--   title, goal  — sem UI hoje, mas sem risco
--   updated_at
-- DELETE e INSERT seguem intactos (plan-view.tsx:95, plan-builder.tsx:87).
--
-- Escape: `set_config('atenis.plan_advance','on',true)`, local à transação,
-- setado por advance_study_plan_day (027). O cliente não consegue setar esse
-- GUC — PostgREST não expõe set_config e cada request roda na própria
-- transação.
--
-- Idempotente. Não destrutivo. Não altera dados.

create or replace function public.guard_study_plan_progress()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- Sem sessão = service_role / SQL Editor / scripts. Confiável.
  if v_uid is null then
    return new;
  end if;

  -- advance_study_plan_day sinalizou a escrita legítima.
  if coalesce(current_setting('atenis.plan_advance', true), '') = 'on' then
    return new;
  end if;

  if new.current_day is distinct from old.current_day then
    raise exception 'alteracao direta de current_day negada: use advance_study_plan_day'
      using errcode = '42501';
  end if;

  if new.days is distinct from old.days then
    raise exception 'alteracao de days negada apos a criacao do plano'
      using errcode = '42501';
  end if;

  if new.user_id is distinct from old.user_id then
    raise exception 'alteracao de user_id negada'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_study_plan_progress on public.study_plans;
create trigger trg_guard_study_plan_progress
  before update on public.study_plans
  for each row execute function public.guard_study_plan_progress();

-- Defesa em profundidade: vale quando não há grant de tabela sobrepondo.
revoke update (current_day) on public.study_plans from authenticated;
revoke update (current_day) on public.study_plans from anon;
revoke update (days)        on public.study_plans from authenticated;
revoke update (days)        on public.study_plans from anon;
revoke update (user_id)     on public.study_plans from authenticated;
revoke update (user_id)     on public.study_plans from anon;

-- study_plan_completions só é escrita pela RPC (SECURITY DEFINER). O cliente
-- não precisa de INSERT direto — a policy spc_insert_own (027) permitia
-- inserir conclusões arbitrárias, o que falsifica o histórico de progresso.
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'study_plan_completions'
  ) then
    execute 'drop policy if exists "spc_insert_own" on public.study_plan_completions';
    execute 'revoke insert on public.study_plan_completions from authenticated';
    execute 'revoke insert on public.study_plan_completions from anon';
    execute 'revoke update on public.study_plan_completions from authenticated';
    execute 'revoke update on public.study_plan_completions from anon';
    execute 'revoke delete on public.study_plan_completions from authenticated';
    execute 'revoke delete on public.study_plan_completions from anon';
  end if;
end;
$$;

notify pgrst, 'reload schema';
