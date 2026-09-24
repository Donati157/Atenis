-- 029_profile_privilege_guard.sql
--
-- FECHA em definitivo a alteração de campos privilegiados do próprio profile.
--
-- Por que um REVOKE não basta:
--   006:34 e 008:66 fazem `revoke update (role) on public.profiles from
--   authenticated`. No PostgreSQL, REVOKE de privilégio POR COLUNA **não**
--   remove um privilégio concedido em NÍVEL DE TABELA. O Supabase concede
--   `grant all on all tables in schema public to anon, authenticated` por
--   padrão. Se esse grant estiver ativo, o revoke por coluna é inócuo e
--   qualquer authenticated pode fazer
--     update profiles set role='admin' where id = auth.uid()
--   porque a policy profiles_update_own (001:19 / 008:62) é
--   `for update using (auth.uid() = id)` — sem WITH CHECK e sem restrição
--   de coluna.
--
-- Solução: trigger BEFORE UPDATE. Um trigger roda SEMPRE, independente de
-- GRANT, de RLS e de qual policy deixou a linha passar. Não depende de ler
-- o `role` do próprio usuário (que é justamente o campo sob ataque), então
-- não há raciocínio circular: a decisão é baseada só em
-- `auth.uid() = OLD.id`, que o usuário não controla.
--
-- Campos protegidos: role, leadership_title, hidden_from_staff, email,
-- onboarding_completed_at.
--
-- NOTA sobre is_super_admin / is_super_leadership: NÃO são colunas. São
-- funções (019:16, 023:17) que comparam auth.uid() com um UUID hardcoded.
-- Não existe campo no banco que conceda esse status, logo não há o que
-- proteger — nenhum UPDATE pode torná-lo verdadeiro.
--
-- Escape para RPCs legítimas: `set_config('atenis.privileged_write','on',true)`,
-- local à transação. Usado por apply_signup_intent (028). O cliente não
-- consegue setar esse GUC — PostgREST não expõe set_config e cada request
-- roda na própria transação.
--
-- As RPCs de staff (staff_change_role, staff_update_*) atuam sobre OUTRO
-- usuário (auth.uid() <> NEW.id), então passam sem precisar do escape.
-- Os casos de auto-alteração que existiriam já são bloqueados pela matriz
-- de permissão das próprias RPCs (023:185-207).
--
-- Idempotente. Não destrutivo. Não altera dados.

-- ========== 1. Reforça os REVOKEs (defesa em profundidade) ==========
-- Continuam valendo quando não há grant de tabela sobrepondo.
revoke update (role)                    on public.profiles from authenticated;
revoke update (role)                    on public.profiles from anon;
revoke update (email)                   on public.profiles from authenticated;
revoke update (email)                   on public.profiles from anon;
revoke update (hidden_from_staff)       on public.profiles from authenticated;
revoke update (hidden_from_staff)       on public.profiles from anon;
revoke update (leadership_title)        on public.profiles from authenticated;
revoke update (leadership_title)        on public.profiles from anon;

-- onboarding_completed_at só existe se a 028 já rodou. Torna opcional pra
-- que a ordem de aplicação não quebre.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'onboarding_completed_at'
  ) then
    execute 'revoke update (onboarding_completed_at) on public.profiles from authenticated';
    execute 'revoke update (onboarding_completed_at) on public.profiles from anon';
  end if;
end;
$$;

-- ========== 2. Trigger de guarda ==========
create or replace function public.guard_profile_privileged_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- Sem sessão = service_role, SQL Editor, scripts de provisionamento ou
  -- trigger de signup. Esses caminhos são confiáveis por definição.
  if v_uid is null then
    return new;
  end if;

  -- RPC SECURITY DEFINER autorizada sinalizou a escrita.
  if coalesce(current_setting('atenis.privileged_write', true), '') = 'on' then
    return new;
  end if;

  -- Daqui pra baixo: usuário autenticado mexendo no PRÓPRIO profile.
  -- Staff alterando OUTRA pessoa passa direto (auth.uid() <> new.id) e
  -- continua governado pela matriz das RPCs.
  if v_uid = new.id then
    if new.role is distinct from old.role then
      raise exception 'alteracao de role negada: use as RPCs de gestao'
        using errcode = '42501';
    end if;
    if new.leadership_title is distinct from old.leadership_title then
      raise exception 'alteracao de leadership_title negada'
        using errcode = '42501';
    end if;
    if new.hidden_from_staff is distinct from old.hidden_from_staff then
      raise exception 'alteracao de hidden_from_staff negada'
        using errcode = '42501';
    end if;
    if new.email is distinct from old.email then
      raise exception 'alteracao de email negada: use /api/admin/set-email'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_profile_privileged on public.profiles;
create trigger trg_guard_profile_privileged
  before update on public.profiles
  for each row execute function public.guard_profile_privileged_fields();

-- onboarding_completed_at entra na guarda só depois da 028 existir.
create or replace function public.guard_profile_onboarding_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return new;
  end if;
  if coalesce(current_setting('atenis.privileged_write', true), '') = 'on' then
    return new;
  end if;
  if v_uid = new.id
     and new.onboarding_completed_at is distinct from old.onboarding_completed_at then
    raise exception 'alteracao de onboarding_completed_at negada'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'onboarding_completed_at'
  ) then
    execute 'drop trigger if exists trg_guard_profile_onboarding on public.profiles';
    execute 'create trigger trg_guard_profile_onboarding
               before update on public.profiles
               for each row execute function public.guard_profile_onboarding_flag()';
  end if;
end;
$$;

notify pgrst, 'reload schema';
