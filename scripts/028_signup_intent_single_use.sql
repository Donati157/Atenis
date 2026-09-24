-- 028_signup_intent_single_use.sql
--
-- CORRIGE ESCALAÇÃO DE PRIVILÉGIO em apply_signup_intent.
--
-- Vulnerabilidade (introduzida em 021, confirmada por leitura de código):
--   A RPC apply_signup_intent tem `grant execute ... to authenticated`
--   (021:194) e a transição de role (021:151-158) não tem NENHUMA guarda de
--   uso único:
--       when safe_role = 'leadership' then 'leadership'
--       when safe_role = 'professor'  then 'professor'
--   Logo QUALQUER usuário logado pode chamar a RPC pelo console do browser
--   e virar 'professor' a qualquer momento (e 'leadership' se o e-mail for
--   @conceptedu.com.br). Virar professor concede is_staff() (009:28-31), que
--   ativa a policy profiles_select_staff (009:38-39) = LEITURA DE TODOS OS
--   PROFILES, incluindo nome e e-mail de todos os alunos, mais
--   list_students_for_staff() e as telas de gestão.
--
-- Correção: guarda de uso único via profiles.onboarding_completed_at.
--   - A RPC só promove role enquanto onboarding_completed_at IS NULL.
--   - Marca como concluído quando o profile fica válido para a role
--     (student com série / professor com séries / leadership com cargo).
--   - Perfis já existentes e completos são marcados no backfill, então
--     ficam protegidos imediatamente.
--   - Onboarding incompleto continua podendo repetir a chamada (o usuário
--     não fica preso), e esse usuário não consegue usar o dashboard mesmo
--     (é redirecionado pra /auth/complete).
--
-- NÃO altera a assinatura da RPC — o cliente
-- (components/complete-signup-client.tsx:64) continua igual.
--
-- Idempotente. Não destrutivo.

-- ========== 1. Coluna de controle ==========
alter table public.profiles
  add column if not exists onboarding_completed_at timestamptz;

-- Cliente não pode mexer nessa coluna (mesma blindagem de role/email).
revoke update (onboarding_completed_at) on public.profiles from authenticated;
revoke update (onboarding_completed_at) on public.profiles from anon;

-- ========== 2. Backfill — protege quem já existe ==========
-- Todo profile que já está num estado "concluído" passa a ser imutável
-- pela RPC. Usa updated_at/created_at pra não inventar timestamp.
update public.profiles
set onboarding_completed_at = coalesce(updated_at, created_at, now())
where onboarding_completed_at is null
  and (
    role in ('professor', 'leadership', 'admin')
    or (role = 'student' and grade_level is not null)
  );

-- ========== 3. RPC com guarda de uso único ==========
drop function if exists public.apply_signup_intent(text,text,text,text[],text[],jsonb,text) cascade;

create function public.apply_signup_intent(
  p_role text,
  p_full_name text default null,
  p_grade_level text default null,
  p_teaching_grades text[] default null,
  p_teaching_natural_sub text[] default null,
  p_teaching_assignments jsonb default null,
  p_leadership_title text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  user_email text;
  current_role text;
  v_onboarded timestamptz;
  v_can_promote boolean;
  safe_role text;
  safe_grade text;
  safe_teaching_grades text[];
  safe_teaching_sub text[];
  safe_assignments jsonb;
  safe_title text;
  derived_grades text[];
  final_role text;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  select email into user_email from auth.users where id = uid;

  -- Sanitiza role: 'leadership' só com e-mail @conceptedu.com.br.
  -- 'admin' NUNCA vem daqui.
  safe_role := case
    when p_role = 'leadership' and user_email like '%@conceptedu.com.br' then 'leadership'
    when p_role = 'leadership' then 'student'
    when p_role in ('student','professor') then p_role
    else 'student'
  end;

  safe_grade := case
    when p_grade_level in ('6th_grade','7th_grade','8th_grade','9th_grade',
                           '10th_grade','11th_grade','12th_grade') then p_grade_level
    else null
  end;

  if p_teaching_assignments is not null and jsonb_typeof(p_teaching_assignments) = 'object' then
    safe_assignments := p_teaching_assignments;

    select array_agg(g order by g) into derived_grades
    from jsonb_each(p_teaching_assignments) as kv(g, subjects)
    where g in ('6th_grade','7th_grade','8th_grade','9th_grade',
                '10th_grade','11th_grade','12th_grade')
      and jsonb_typeof(subjects) = 'array'
      and jsonb_array_length(subjects) > 0;

    safe_teaching_grades := derived_grades;
  else
    safe_assignments := null;
    safe_teaching_grades := case
      when p_teaching_grades is null then null
      else (
        select array_agg(g) from unnest(p_teaching_grades) g
        where g in ('6th_grade','7th_grade','8th_grade','9th_grade',
                    '10th_grade','11th_grade','12th_grade')
      )
    end;
  end if;

  safe_teaching_sub := case
    when p_teaching_natural_sub is null then null
    else (
      select array_agg(s) from unnest(p_teaching_natural_sub) s
      where s in ('fisica','quimica','biologia')
    )
  end;

  safe_title := case
    when safe_role = 'leadership' then nullif(trim(p_leadership_title), '')
    else null
  end;

  -- Garante que o profile existe (caso o trigger não tenha rodado).
  insert into public.profiles (id, full_name, role)
  values (uid, coalesce(nullif(trim(p_full_name), ''), ''), 'student')
  on conflict (id) do nothing;

  select p.role, p.onboarding_completed_at
    into current_role, v_onboarded
  from public.profiles p
  where p.id = uid;

  -- ===== GUARDA DE USO ÚNICO =====
  -- Só promove enquanto o onboarding não foi concluído. Depois disso a
  -- role é imutável por esta via (só staff_change_role, que tem matriz de
  -- permissão própria, consegue alterar).
  v_can_promote := (v_onboarded is null);

  final_role := case
    when current_role = 'admin' then 'admin'
    -- Onboarding já concluído: role congelada.
    when not v_can_promote then current_role
    when current_role = 'leadership' and safe_role <> 'admin' then 'leadership'
    when current_role = 'professor' and safe_role not in ('admin','leadership') then 'professor'
    when safe_role = 'leadership' then 'leadership'
    when safe_role = 'professor' then 'professor'
    else 'student'
  end;

  -- Libera a escrita de campos privilegiados para o trigger de guarda (029).
  -- `true` = local à transação. O cliente não consegue setar esse GUC:
  -- PostgREST não expõe set_config e cada request roda na própria transação.
  perform set_config('atenis.privileged_write', 'on', true);

  update public.profiles
  set
    role = final_role,
    full_name = case
      when (public.profiles.full_name is null or public.profiles.full_name = '')
        and p_full_name is not null
        then nullif(trim(p_full_name), '')
      else public.profiles.full_name
    end,
    grade_level = case
      when final_role = 'student' and safe_grade is not null then safe_grade
      else public.profiles.grade_level
    end,
    teaching_grades = case
      when final_role = 'professor' and safe_teaching_grades is not null
        then safe_teaching_grades
      else public.profiles.teaching_grades
    end,
    teaching_natural_sub = case
      when final_role = 'professor' and safe_teaching_sub is not null
        then safe_teaching_sub
      else public.profiles.teaching_natural_sub
    end,
    teaching_assignments = case
      when final_role = 'professor' and safe_assignments is not null
        then safe_assignments
      else public.profiles.teaching_assignments
    end,
    leadership_title = case
      when final_role = 'leadership' and safe_title is not null
        then safe_title
      else public.profiles.leadership_title
    end,
    -- Marca concluído SÓ quando o profile ficou válido pra role. Assim um
    -- onboarding interrompido pode ser repetido sem travar o usuário.
    onboarding_completed_at = case
      when public.profiles.onboarding_completed_at is not null
        then public.profiles.onboarding_completed_at
      when final_role = 'student'
        and coalesce(safe_grade, public.profiles.grade_level) is not null
        then now()
      when final_role = 'professor'
        and coalesce(array_length(
              coalesce(safe_teaching_grades, public.profiles.teaching_grades), 1), 0) > 0
        then now()
      when final_role = 'leadership'
        and coalesce(safe_title, public.profiles.leadership_title) is not null
        then now()
      else null
    end,
    updated_at = now()
  where public.profiles.id = uid;
end;
$$;

grant execute on function public.apply_signup_intent(text,text,text,text[],text[],jsonb,text)
  to authenticated;

notify pgrst, 'reload schema';
