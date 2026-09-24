-- 031_fix_advance_plan_rpc.sql
--
-- CORRIGE: "column reference \"plan_id\" is ambiguous" em
-- advance_study_plan_day, detectado na primeira validação contra o banco real.
--
-- Causa exata:
--   A função declara `returns table (plan_id uuid, current_day int, ...)`.
--   No PL/pgSQL, cada coluna do RETURNS TABLE vira uma variável OUT visível
--   no corpo. O statement da 027 era:
--
--       insert into public.study_plan_completions (plan_id, day_number, user_id)
--       values (p_plan_id, v_cur, v_uid)
--       on conflict (plan_id, day_number) do nothing;
--
--   A lista de colunas do INSERT não sofre substituição de variável, mas o
--   CONFLICT TARGET (`on conflict (...)`) sofre — é uma expressão de inferência
--   de índice. Ali `plan_id` casa ao mesmo tempo com a variável OUT `plan_id`
--   e com a coluna `study_plan_completions.plan_id`, e o Postgres aborta.
--   `day_number` não é OUT param, então não era ambíguo — só `plan_id`.
--
--   Esse INSERT acontece ANTES do UPDATE de current_day, então a função
--   morria antes de avançar: 0 avanços, 0 conclusões, current_day parado.
--   Foi isso que derrubou PLAN_IDEMPOTENCY, PLAN_CONCURRENCY e PLAN_FINAL_DAY
--   de uma vez só — uma causa, três sintomas.
--
-- Correção: troca a inferência do ON CONFLICT por um guard explícito com
-- alias (`c.`), que elimina qualquer ambiguidade, mantendo um handler de
-- unique_violation como backstop (mesma semântica de DO NOTHING).
--
-- NÃO altera a assinatura nem os nomes das colunas de retorno — a rota
-- app/api/plan/advance-day/route.ts e o verificador continuam lendo
-- plan_id / current_day / status / total_days / advanced.
--
-- Garantias preservadas, sem enfraquecer nada:
--   - auth.uid() precisa ser o dono do plano
--   - SELECT ... FOR UPDATE serializa concorrentes
--   - expected_day precisa bater com o estado atual
--   - replay e requisição concorrente viram no-op (advanced=false)
--   - conclusão não duplica (guard + unique constraint)
--   - current_day nunca passa de total_days+1
--   - set_config('atenis.plan_advance') continua liberando só a escrita
--     legítima para o trigger da 030
--   - o cliente continua sem poder escrever current_day direto
--
-- Idempotente. Não destrutivo. Não altera dados. Não recria tabela,
-- policy, trigger nem constraint — só substitui o corpo da função.

create or replace function public.advance_study_plan_day(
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
  -- aqui até a primeira commitar e, em READ COMMITTED, relê a linha já
  -- atualizada — por isso o expected_day dela não bate e vira no-op.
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

  -- Idempotência 1: plano não está mais ativo → devolve estado sem alterar.
  if v_status <> 'active' then
    return query select p_plan_id, v_cur, v_status, v_total, false;
    return;
  end if;

  -- Idempotência 2: dia esperado não bate → outra requisição já avançou.
  if v_cur <> p_expected_day then
    return query select p_plan_id, v_cur, v_status, v_total, false;
    return;
  end if;

  -- Registra a conclusão. Todas as referências são qualificadas pelo alias
  -- `c`, então nenhuma colide com as variáveis OUT (plan_id, current_day,
  -- status, total_days, advanced).
  begin
    insert into public.study_plan_completions (plan_id, day_number, user_id)
    select p_plan_id, v_cur, v_uid
    where not exists (
      select 1
      from public.study_plan_completions c
      where c.plan_id = p_plan_id
        and c.day_number = v_cur
    );
  exception when unique_violation then
    -- Inalcançável com o FOR UPDATE acima, mas mantém a semântica de
    -- DO NOTHING caso a constraint dispare por qualquer motivo.
    null;
  end;

  -- Próximo dia. Nunca passa de total_days+1 (marcador de "completed").
  v_new_day := least(v_cur + 1, v_total + 1);
  v_new_status := case
    when v_new_day > v_total then 'completed'
    else 'active'
  end;

  -- Libera a escrita de current_day para o trigger de guarda (030).
  -- `true` = local à transação, então reseta sozinho no fim desta chamada.
  -- O cliente não consegue setar esse GUC: PostgREST não expõe set_config
  -- e cada request roda na própria transação.
  perform set_config('atenis.plan_advance', 'on', true);

  update public.study_plans sp
    set current_day = v_new_day,
        status      = v_new_status,
        updated_at  = now()
    where sp.id = p_plan_id;

  return query select p_plan_id, v_new_day, v_new_status, v_total, true;
end;
$$;

grant execute on function public.advance_study_plan_day(uuid, int) to authenticated;

notify pgrst, 'reload schema';
