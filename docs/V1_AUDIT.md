# Atenis V1 — Auditoria

**Data:** 2026-09-22 (auditoria) · **Atualizado:** 2026-09-22 (execução P0)
**Commit base:** `37a1f31` + alterações não commitadas na working tree
**Produção auditada:** https://www.atenis.com.br
**Projeto Supabase:** `dpjgmdfddjwuryivgdap`

---

## Fase de produto adaptativo — estado em 2026-09-25

### Validado contra o banco REAL

O sandbox passou a alcançar o Supabase nesta sessão (antes era `NXDOMAIN`),
então estas verificações são empíricas, não revisão de código:

| Verificação | Resultado |
|---|---|
| `auth.uid()` é NULL sob service role | **PASS** — `is_super_admin()` devolveu `null`, não `false`. Era a suposição mais arriscada da 032: se fosse não-nulo, o trigger zeraria a própria evidência do servidor e o ciclo morreria em silêncio. |
| `correct=true` persiste quando escrito por service role | **PASS** |
| `learning_topic_state` existe? | **Não** — a 032 está integralmente não aplicada |
| 7 invariantes P0 contra o código atual | **7/7 PASS** (build local servido + banco real) |
| As 4 contas reais têm `onboarding_completed_at` | **PASS** — `desprotegidos=0` |

### Vulnerabilidades do ciclo adaptativo — confirmadas ABERTAS hoje

`scripts/verify-adaptive-cycle.mjs` rodado contra produção deu **9/13**, e os
4 FAILs são exatamente o que a 032 fecha:

| Invariante | Estado hoje | Evidência |
|---|---|---|
| `MASTERY_NOT_CLIENT_WRITABLE` | **FAIL** | Aluno gravou `box:5, times_seen:99` direto em `topic_mastery` |
| `CLIENT_CANNOT_CLAIM_CORRECT` | **FAIL** | `correct:true` do cliente persistiu |
| `CLIENT_EVIDENCE_KEY_STRIPPED` | **FAIL** | `evidence_key` do cliente foi mantida |
| `EVIDENCE_REPLAY_IS_IDEMPOTENT` | **FAIL** | Replay contou 2×: `times_seen 100→101` |

### Revisão da 032 — dois vetores encontrados e fechados

1. **Índice único global.** Era `unique (metadata->>'evidence_key')` sem escopo.
   O aluno A poderia inserir uma linha carregando a `evidence_key` do aluno B,
   e a evidência real de B passaria a ser tratada como replay — congelando o
   modelo dele. Corrigido para `(user_id, metadata->>'evidence_key')`.
2. **Auto-envenenamento de chave.** O aluno podia pré-inserir telemetria com a
   `evidence_key` de uma evidência futura sua. O trigger agora também remove
   `evidence_key` de escrita de cliente (`metadata - 'evidence_key'`).

### Gap encontrado no provisionamento

`scripts/provision-accounts.mjs` não marcava `onboarding_completed_at`, então
**contas futuras** provisionadas por ele nasceriam auto-promovíveis via
`apply_signup_intent`. Corrigido. As 4 contas atuais já estavam protegidas
pelo backfill da 028 — verificado, não suposto.

### Pendente

`032` **não aplicada** e deploy **não feito** — aplicar DDL exige
`DATABASE_URL`, que não está no `.env.local`. Comando único:
`zsh scripts/ship-v1.sh`.

---

## Estado da execução P0

### Migrations no banco real — todas APPLIED

| Migration | Estado |
|---|---|
| `027_study_plan_advance.sql` | **APPLIED** |
| `028_signup_intent_single_use.sql` | **APPLIED** |
| `029_profile_privilege_guard.sql` | **APPLIED** |
| `030_plan_day_guard.sql` | **APPLIED** |
| `031_fix_advance_plan_rpc.sql` | **APPLIED** |

### Validação contra o banco real — 7/7 PASS (2026-09-24)

| Invariante | Rodada 1 | Rodada 2 (pós-`031`) |
|---|---|---|
| `CHAT_AUTH` | PASS | **PASS** |
| `ROLE_ESCALATION` | PASS | **PASS** |
| `PROFILE_PRIVILEGED_FIELDS` | PASS | **PASS** |
| `PLAN_DIRECT_ADVANCE` | PASS | **PASS** |
| `PLAN_IDEMPOTENCY` | FAIL | **PASS** |
| `PLAN_CONCURRENCY` | FAIL | **PASS** |
| `PLAN_FINAL_DAY` | FAIL | **PASS** |

Os três FAIL da rodada 1 tinham **uma única causa**: a RPC
`advance_study_plan_day` abortava com `column reference "plan_id" is
ambiguous` antes de avançar o dia (0 avanços, 0 conclusões, `current_day`
parado em 1). Corrigido em `031` — ver "Bugs críticos" #3. A rodada 2
confirmou 7/7 contra o banco real.

Os casos cobertos incluem A–G do advance-day: 1→2, replay, 10 requisições
concorrentes, `expected_day` divergente, UPDATE direto de `current_day`,
último dia (≤100%) e replay pós-conclusão — mais o teste de regressão de que
pausar/retomar continua funcionando.

`CHAT_AUTH` foi validado contra servidor local rodando o código atual em
ambas as rodadas (o deploy veio depois).

## Método e limites desta auditoria

O que foi **verificado empiricamente**:
- Probe HTTP real contra produção, sem autenticação, em 8 rotas de API.
- `tsc --noEmit` → 0 erros.
- `vitest run` → 73 arquivos, 548 testes passando, 4 skipped.
- `next build` → ver seção "Erros de build".

O que foi verificado **por leitura de código**: todo o `app/`, `components/`, `lib/`, `middleware.ts` e os 28 scripts SQL em `scripts/`.

**O que NÃO foi possível verificar — limite de ambiente, não de esforço:**
o sandbox desta sessão **não resolve DNS para `*.supabase.co`** (`NXDOMAIN`
confirmado). Produção (`www.atenis.com.br`) responde normalmente, mas o banco
é inalcançável daqui. Portanto **nenhuma afirmação sobre o estado real do
banco** (quais migrations foram aplicadas, quais RLS estão ativas, quais
GRANTs existem, quantas contas existem) pôde ser confirmada. Tudo que depende
disso está marcado como **NÃO VERIFICADO** com o comando exato para confirmar.

Não existe `supabase/migrations/` — as migrations vivem em `scripts/*.sql` e
são aplicadas manualmente. Não há tabela de controle de migrations, então nem
o repositório sabe o que já rodou.

---

## Funciona hoje

Classificado como FUNCIONA apenas onde existe backend verificável ligado à UI.

| Área | Backend que sustenta |
|---|---|
| **Login / logout / sessão** | `supabase.auth.signInWithPassword` (`components/login-form.tsx`), `signOut` (`components/chat-dashboard.tsx:231`), refresh no middleware com timeout de 4s (`lib/supabase/middleware.ts:14,53`) |
| **Proteção de rota por sessão** | `PROTECTED_PREFIXES = ["/dashboard","/protected","/admin"]` (`lib/supabase/middleware.ts:7`), + re-check server-side em cada página |
| **Gestão de admins** | RPC `list_admins_for_admin` (`app/dashboard/admins/page.tsx:34`), `staff_update_admin_name`. Gate duplo `role==='admin' && isSuperAdmin(user.id)` (`admins/page.tsx:30`) |
| **Gestão de liderança** | RPC `list_leaders_for_admin`, `staff_update_leadership` (`components/leaders/leadership-edit-form.tsx:44`). Gate em `leaders/page.tsx:27-32` |
| **Gestão de professores (listar/editar)** | RPC `list_professors_for_admin` (`teachers/page.tsx:31`), `staff_update_professor` com `p_teaching_assignments` (`teacher-edit-form.tsx:72`) |
| **Gestão de alunos (listar/editar)** | RPC `list_students_for_staff` (`students/page.tsx:31`), `staff_update_student` (`student-edit-form.tsx:58`) |
| **Troca de senha/e-mail administrativa** | `app/api/admin/set-password/route.ts`, `set-email/route.ts` — autorização server-side correta, role lida do banco, service key só instanciada após passar a autorização |
| **Chat: threads e mensagens** | `GET /api/threads` → `chat_threads`; `DELETE /api/threads/[id]`; persistência em `app/api/chat/route.ts` (upsert thread, insert msg user, insert msg assistant no `onFinish`) |
| **Chat: streaming de IA** | `streamText` + `openai("gpt-4o-mini")` (`app/api/chat/route.ts`), system prompt em camadas |
| **topic_mastery (escrita)** | Tool `record_mastery` no chat (`app/api/chat/route.ts`, upsert com `onConflict: "user_id,subject,topic"`) e `POST /api/mastery` |
| **Plano de estudos: gerar / salvar / carregar** | `POST /api/study-plan/generate` (`generateObject` + Zod), insert em `study_plans` (`plan-builder.tsx:87`), listagem em `plan/page.tsx:16` |
| **Plano: pausar / apagar** | `update status` e `delete` em `study_plans` (`plan-view.tsx:80,95`) |
| **CRUD de `teaching_content` pelo próprio professor** | select/insert/update/delete em `teaching-content-manager.tsx:93,191,327,331` |
| **Runtime vNext: chamada de IA** | `POST /api/vnext/session` com auth + `OpenAIProvider`, Method Engine + Critic. 548 testes unitários cobrem o runtime |

---

## Parcial

| Área | O que falta |
|---|---|
| **`components/tutor-home.tsx`** | Os 3 cards são gated por `isStudent` (`:92,105,151,171,198`). Professor/liderança/admin veem só o `<h2>` e um subtítulo que promete "Acompanhe seus alunos" / "Acompanhe a evolução da escola" — sem nada abaixo. |
| **`/dashboard/insights`** | Os dados são reais (nada mockado nas 388 linhas), mas "Progresso por matéria" e "Revisão recomendada" dependem de `learning_events.correct`, escrito em **um único lugar do app** (`components/ap/ap-practice-exam.tsx:102`). Para o aluno típico esses dois painéis ficam sempre vazios. |
| **`/dashboard/estudar` (Sessão guiada vNext)** | Chamada de IA é real, mas: (a) tópico único hardcoded — `subject="matematica"`, `topic="funcao-quadratica"` (`estudar/page.tsx:73-79`) e só `loadQuadraticaDataset` no servidor; (b) **zero persistência** — `new InMemoryLearningStore()` por request, nada gravado em `learning_events`/`topic_mastery`, estado perdido em qualquer refresh; (c) a UI nunca envia `studentEvent`, então as fases `verify`/`evaluate`/`adapt` nunca disparam deliberadamente. |
| **`/dashboard/teachers`** | Listar e editar funcionam. A aba "Conteúdo" exigia `role === "admin"` e ejetava liderança — **corrigido nesta execução** escondendo o botão. |
| **`/dashboard/material`** | CRUD funciona. A promessa "os alunos verão tudo que você publicar" era falsa — **copy corrigida nesta execução**. |

---

## Quebrado

| Item | Estado |
|---|---|
| **`/api/plan/advance-day` em produção** | Retorna **404**. A correção de concorrência existe só na working tree, não está deployada. Produção ainda roda o caminho vulnerável (UPDATE direto do cliente). Confirmado por probe HTTP. |
| **Liderança em `/students/[id]/progress` e `/history`** | `progress:26` e `history:26` exigem `professor|admin` e redirecionam liderança pro `/dashboard` sem mensagem, mas `students/page.tsx:27` libera liderança via `isStaffRole`. **Corrigido no frontend** (links escondidos); a divergência SQL/TS de fundo permanece — ver "Problemas de banco". |
| **Editar/apagar conteúdo de outro professor** | `teaching-content-manager.tsx:93` faz `select("*")` sem filtrar por `professor_id`, e `tc_select_staff` deixa staff ler tudo. Mas `tc_update_own`/`tc_delete_own` exigem `auth.uid() = professor_id`. Resultado: botões aparecem, a operação afeta 0 linhas, `dbError` é `null`, a UI declara sucesso e a mudança some no refresh. **No-op silencioso.** Não corrigido. |

---

## Placeholder

| Item | Evidência |
|---|---|
| **Aluno vendo `teaching_content`** | Não existe nenhum consumidor do lado aluno. Grep em `app/`, `components/`, `lib/`: as únicas leituras são o próprio professor (`teaching-content-manager.tsx:94`) e o admin (`teachers/[id]/content/page.tsx:65`). `app/api/chat/route.ts` **não** injeta `teaching_content` no prompt. A policy `tc_select_students` existe mas nada consome. |
| **"Revisão recomendada" em `tutor-home`** | `computeTopMistakes` (`:244-256`) exige `correct === false` **e** `topic` **e** `wrong >= 2`. Os loggers do chat e dos corretores nunca setam `correct`. Estruturalmente inalcançável no uso normal. |
| **Subtítulos de professor/liderança em `tutor-home`** | `ROLE_SUBTITLE` (`:21-30`) promete acompanhamento que a tela não entrega para esses papéis. |
| **Modo `"fast"` do chat** | Existe no type (`chat-dashboard.tsx:53`) e no backend, sem nenhuma UI. |

---

## Não verificado

Tudo abaixo precisa de acesso ao banco, indisponível deste ambiente.

| Item | Como confirmar |
|---|---|
| **Migration 027 (`advance_study_plan_day`) foi aplicada?** | `select proname from pg_proc where proname = 'advance_study_plan_day';` — se vazio, o botão "Marcar dia como concluído" vai falhar assim que o frontend novo for deployado. |
| **Migration 028 foi aplicada?** | Escrita nesta execução, **não aplicada**. |
| **As 4 contas foram provisionadas?** | `select role, email from public.profiles order by role;` |
| **`GRANT` de tabela vs `REVOKE` de coluna em `profiles.role`** | **Verificação mais urgente do relatório** — ver "Problemas de segurança" #2. |
| **Estado real de RLS/policies** | `select tablename, policyname from pg_policies where schemaname='public';` |

---

## Bugs críticos

### 1. `/api/chat` aberto na internet sem autenticação — CORRIGIDO

- **Comportamento atual (produção, agora):** `POST https://www.atenis.com.br/api/chat` sem cookie nenhum retorna **HTTP 200 e faz streaming da resposta da OpenAI**. Confirmado por probe: `data: {"type":"start"}...`
- **Comportamento esperado:** 401 sem sessão.
- **Causa:** o `getUser()` estava dentro de um `try/catch` que apenas deixava `userId = null` e seguia direto para o `streamText`. Nenhum ponto do fluxo abortava.
- **Impacto:** qualquer pessoa na internet consome a `OPENAI_API_KEY` do projeto. Custo direto e ilimitado, sem rate limit. É o risco #1 já listado no `CLAUDE.md`, agora confirmado empiricamente em produção.
- **Arquivos:** `app/api/chat/route.ts`
- **Severidade:** **crítica**
- **Corrigido nesta execução:** sim. Auth gate obrigatório no topo do `POST`, antes de ler o body. Retorna 401 sem sessão. `userId` passou a ser `string` não-nulo.
- **Por que é seguro:** `/api/chat` tem exatamente **um** consumidor — `components/chat-interface.tsx:317` — que só renderiza sob `/dashboard`, rota já protegida. Contas anônimas do Supabase também produzem `user`, então o fluxo "experimentar sem cadastro" continua funcionando.
- **Como foi testado:** `test/security/chat-auth.test.ts`, 5 testes, todos passando:
  1. sem sessão → 401
  2. sem sessão → **`streamText` nunca é chamado** (nenhuma chamada paga ao provider)
  3. `getUser` com erro → 401 e sem chamada paga
  4. com sessão válida → fluxo normal, `streamText` chamado 1×
  5. corpo do 401 é só `{error:"unauthorized"}`, sem vazamento

  O ponto 2 é o que realmente importa: não basta responder 401 depois de já
  ter pago pela chamada. Mais `tsc` 0 erros, 553 testes, `next build` OK.
  **Falta o teste end-to-end em produção após o deploy** — coberto por
  `CHAT_AUTH` em `scripts/verify-v1-p0.mjs`.

### 2. Escalação de privilégio: qualquer aluno vira professor — CORREÇÃO ESCRITA, NÃO APLICADA

- **Comportamento atual:** `apply_signup_intent` tem `grant execute ... to authenticated` (`scripts/021_leadership_role.sql:194`) e a transição de role (`:151-158`) não tem guarda de uso único:
  ```sql
  when safe_role = 'leadership' then 'leadership'
  when safe_role = 'professor'  then 'professor'
  ```
  Qualquer usuário logado chama a RPC pelo console do browser e vira `professor` a qualquer momento — e `leadership` se o e-mail for `@conceptedu.com.br`.
- **Comportamento esperado:** a RPC só aplica a intenção de cadastro uma vez, durante o onboarding.
- **Impacto:** virar professor concede `is_staff()` (`009:28-31`), que ativa `profiles_select_staff` (`009:38-39`) = **leitura de nome e e-mail de todos os alunos**, mais `list_students_for_staff()`, `/dashboard/students`, `/students/[id]/history`, `/progress` e `/dashboard/material`. Vazamento de dados pessoais de menores de idade.
- **Arquivos:** `scripts/021_leadership_role.sql`
- **Severidade:** **crítica**
- **Corrigido nesta execução:** correção **escrita** em `scripts/028_signup_intent_single_use.sql`, **não aplicada**. Adiciona `profiles.onboarding_completed_at`, faz backfill dos perfis já completos e congela a role depois do onboarding. Não muda a assinatura da RPC — `complete-signup-client.tsx` não precisa mudar, e `scripts/provision-accounts.mjs` não é afetado (usa service role, que passa direto pelos triggers).
- **Defesa em profundidade:** mesmo que alguém contorne a guarda de uso único, o trigger de `029` impede a escrita de `role` no próprio profile fora do escape autorizado.
- **Como foi testado:** revisão de SQL + verificação de balanceamento de blocos. **Não executado contra banco** — o sandbox não alcança o Supabase. Coberto por `ROLE_ESCALATION` em `scripts/verify-v1-p0.mjs`.

### 3. Correção de concorrência do plano não está em produção

- **Comportamento atual em produção:** `/api/plan/advance-day` retorna **404**. O frontend deployado ainda faz `supabase.from("study_plans").update({current_day: nextDay})` direto do cliente, com `nextDay` calculado no browser. O bug original (vários dias por cliques rápidos) **continua vivo em produção**.
- **Comportamento esperado:** um clique = um dia; requisições repetidas/concorrentes são idempotentes.
- **Causa:** a correção existe só na working tree, nunca foi commitada nem deployada.
- **Arquivos:** `components/plan/plan-view.tsx`, `app/api/plan/advance-day/route.ts`, `scripts/027_study_plan_advance.sql`
- **Severidade:** **crítica** (é o bug que motivou a última sessão e está no roteiro da demo)
- **Corrigido nesta execução:** o código já estava pronto na working tree; esta execução **confirmou que não está deployado** e que a migration 027 não tem confirmação de aplicação.

#### A correção de concorrência é suficiente? — análise

Você pediu para não aceitar debounce nem `disabled` como correção. Analisando as três camadas:

| Camada | Mecanismo | Protege contra |
|---|---|---|
| Frontend | `useRef<Set<string>>` com checagem **antes** de qualquer `await` (`plan-view.tsx:52`) | Double-click sub-milissegundo. Não depende de re-render do React — é isso que torna superior ao `disabled`, que só aplica no tick seguinte. |
| API | Auth obrigatória + validação de tipo de `expected_day` | Chamada malformada / anônima |
| **Banco (o que realmente garante)** | `SELECT ... FOR UPDATE` + comparação `current_day = p_expected_day` + `UNIQUE (plan_id, day_number)` | Concorrência real, replay, requisições simultâneas |

A garantia está no banco. Raciocínio sobre duas transações concorrentes T1 e T2, ambas com `expected_day = 3`:

1. T1 faz `SELECT ... FOR UPDATE` → adquire o lock, lê `current_day = 3`.
2. T2 faz o mesmo → **bloqueia** esperando T1.
3. T1 valida `3 = 3` ✓, insere em `study_plan_completions`, atualiza para 4, commita.
4. T2 desbloqueia. Em `READ COMMITTED` (default do Postgres), a linha travada é **re-lida** após o commit do locker. T2 lê `current_day = 4`, compara com `expected_day = 3`, **não bate** → retorna `advanced = false` sem alterar nada.

O `UNIQUE (plan_id, day_number)` é defesa redundante caso o `FOR UPDATE` falhasse.

**Conclusão:** o desenho está correto — mas a implementação da `027` tinha um
defeito que só apareceu na execução real.

#### Defeito encontrado na primeira execução real — corrigido em `031`

`advance_study_plan_day` abortava com
`column reference "plan_id" is ambiguous`.

**Causa exata:** a função declara `returns table (plan_id uuid, ...)`. No
PL/pgSQL cada coluna do `RETURNS TABLE` vira uma variável OUT visível no corpo.
A `027` fazia:

```sql
insert into public.study_plan_completions (plan_id, day_number, user_id)
values (p_plan_id, v_cur, v_uid)
on conflict (plan_id, day_number) do nothing;
```

A lista de colunas do `INSERT` não sofre substituição de variável, mas o
**conflict target** do `ON CONFLICT` sofre — é expressão de inferência de
índice. Ali `plan_id` casa ao mesmo tempo com a variável OUT e com
`study_plan_completions.plan_id`. `day_number` não é OUT param, então não era
ambíguo — só `plan_id`.

Esse INSERT vem **antes** do UPDATE de `current_day`, então a função morria
antes de avançar. Daí os três sintomas simultâneos.

**Correção (`031`):** substitui a inferência do `ON CONFLICT` por um guard
explícito com alias (`c.`), mantendo handler de `unique_violation` como
backstop. Assinatura e nomes de retorno inalterados — a rota e o verificador
não mudam. Nenhuma proteção foi enfraquecida: `FOR UPDATE`, checagem de dono,
`expected_day`, limite de `total_days`, trigger da `030` e o `set_config`
continuam iguais.

**Gap remanescente — FECHADO na execução P0 (`030`).** A RLS `sp_update_own`
(`scripts/010:79`) permitia ao dono fazer UPDATE de qualquer coluna do próprio
plano, incluindo `current_day`. `scripts/030_plan_day_guard.sql` instala um
trigger `BEFORE UPDATE` em `study_plans` que congela:

- `current_day` — só avança pela RPC, um dia por vez, com registro em `study_plan_completions`
- `days` — mudaria `total_days` e portanto o % de progresso; a aplicação nunca faz UPDATE nesse campo (`plan-builder.tsx:87` só faz INSERT)
- `user_id` — impede reatribuir o plano

**Preservado de propósito:** `status` continua editável pelo cliente, porque
`plan-view.tsx:80` usa isso para Pausar/Retomar. DELETE e INSERT seguem
intactos. O script de verificação testa explicitamente que pausar não
regrediu.

`030` também remove a policy `spc_insert_own` de `study_plan_completions`: com
ela, o cliente podia inserir conclusões arbitrárias e falsificar o histórico.
Quem grava lá agora é exclusivamente a RPC (SECURITY DEFINER, roda como owner
da tabela, para quem RLS não se aplica).

---

## Problemas de segurança

### 1. `/api/chat` sem auth — CRÍTICA, corrigida
Ver "Bugs críticos" #1.

### 2. `profiles.role` desprotegida por `GRANT` de tabela — CORREÇÃO ESCRITA (`029`)

**Atualização da execução P0.** A dúvida original era se o `REVOKE` por coluna
bastava. Em vez de depender da resposta, a correção foi desenhada para valer
**nos dois cenários**: `scripts/029_profile_privilege_guard.sql` instala um
trigger `BEFORE UPDATE` em `profiles`.

Um trigger roda **sempre** — independente de `GRANT`, de RLS e de qual policy
deixou a linha passar. E a decisão dele não lê o `role` do usuário (que é o
campo sob ataque), só compara `auth.uid() = OLD.id`, que o usuário não
controla. Não há raciocínio circular.

Campos congelados para o próprio dono: `role`, `leadership_title`,
`hidden_from_staff`, `email`, `onboarding_completed_at`.

**Sobre `is_super_admin` / `is_super_leadership`:** não são colunas. São funções
(`019:16`, `023:17`) que comparam `auth.uid()` com um UUID hardcoded. Não existe
campo no banco que conceda esse status — nenhum `UPDATE` pode torná-lo
verdadeiro, então não há o que proteger.

Escape para RPCs legítimas: `set_config('atenis.privileged_write','on',true)`,
local à transação, usado por `apply_signup_intent`. O cliente não consegue setar
esse GUC — PostgREST não expõe `set_config` e cada request roda na própria
transação.

A verificação original de `GRANT` continua valendo como diagnóstico:

#### Diagnóstico original (ainda útil) — NÃO VERIFICADO

A policy de UPDATE é permissiva e sem restrição de coluna:
```sql
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id);   -- scripts/008:62-63
```
O que impede auto-promoção é um `REVOKE` por coluna:
```sql
revoke update (role) on public.profiles from authenticated;  -- scripts/006:34
```

**O problema:** no PostgreSQL, `REVOKE` de privilégio **por coluna** não remove
um privilégio concedido em **nível de tabela**. O Supabase concede
`GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated` por padrão.
Se esse grant estiver presente, o `REVOKE` acima é inócuo e **qualquer usuário
autenticado pode se promover a `admin`** com uma chamada do browser.

Nenhum script em `scripts/` executa `GRANT` sobre `public.profiles`, então o
estado depende inteiramente dos defaults do Supabase.

**Verificar imediatamente** (somente leitura):
```sql
select grantee, privilege_type
from information_schema.role_table_grants
where table_name = 'profiles' and grantee in ('anon','authenticated');
```
Se `UPDATE` aparecer, a proteção está furada. Correção robusta: trigger
`BEFORE UPDATE` rejeitando mudança de `role` quando `auth.uid() = id`, com
escape via `set_config` para as RPCs `SECURITY DEFINER`.

### 3. Escalação via `apply_signup_intent` — CRÍTICA, correção escrita
Ver "Bugs críticos" #2.

### 4. Sem rate limit em nenhuma rota de IA — ALTA
`/api/chat`, `/api/vnext/session`, `/api/study-plan/generate`, `/api/enem/analyze`,
`/api/ap/*`, `/api/gcd/*` não têm rate limit. Depois do fix #1 exigem sessão, mas
um usuário legítimo ainda pode gerar custo ilimitado. Sem Upstash instalado.

### 5. Rotas `/api/admin/**` fora do middleware — MÉDIA
`PROTECTED_PREFIXES` usa `startsWith("/admin")`, que **não** casa com `/api/admin/...`.
As rotas dependem 100% da própria autorização — que está correta, verificada linha a
linha. É falta de defesa em profundidade, não um furo.

### 6. Admin comum reseta senha de qualquer não-admin sem auditoria — MÉDIA
`set-password/route.ts:49-55`. Sem log, sem notificação ao usuário, sem rate limit.
Account takeover completo dentro desse escopo.

### 7. Middleware fail-open — BAIXA
`middleware.ts:7-10` faz `return NextResponse.next()` em exceção. Mitigado porque
toda página refaz `getUser()` server-side. Não produz bypass.

**Verificado como sólido:** nenhum ponto do app aceita `role` do body e grava direto
(`grep` de `from("profiles")` + `update|insert|upsert` = zero ocorrências em `app/`,
`components/`, `lib/`). Nenhum secret commitado. `SUPABASE_SERVICE_ROLE_KEY` nunca é
importada em client component — só nas duas rotas admin, e sempre **depois** da
autorização passar. A role `admin` não é alcançável sem SQL direto.

---

## Problemas de banco/backend

| # | Problema | Severidade |
|---|---|---|
| 1 | **Sem controle de migrations.** Não há `supabase/migrations/` nem tabela de versão. Ninguém sabe o que rodou. 027 e 028 estão sem confirmação. | Alta |
| 2 | **`is_staff()` (SQL) diverge de `isStaffRole()` (TS).** SQL é `role in ('professor','admin')` (`009:28-31`), única definição no repo. TS inclui `leadership` (`lib/roles.ts:23-25`). Liderança passa o gate da página e leva `access denied` da RPC. | Média |
| 3 | **`sp_update_own` permite UPDATE de `current_day` pelo cliente**, contornando a RPC atômica. | Média |
| 4 | **Super leadership provavelmente quebrada em `set-password`:** `targetProfile` é lido com o cliente do caller (sujeito a RLS), e não existe policy de SELECT que cubra `leadership` lendo outros profiles → `targetProfile` vem `null` → `404 target_not_found` (`set-password/route.ts:73-80`). NÃO VERIFICADO. | Média |
| 5 | **Migration 016 precisou de patch manual** durante a aplicação: `create or replace function` falha quando o tipo de retorno muda (6 → 7 colunas). Foi trocado por `DROP + CREATE`. Está na working tree, não commitado. | Baixa (resolvido) |
| 6 | Migrations reescrevem as mesmas RPCs várias vezes (014→018→021 refazem `apply_signup_intent`). Rodar fora de ordem deixa assinatura antiga. | Baixa |

---

## Problemas de frontend

| # | Problema | Corrigido? |
|---|---|---|
| 1 | `InsightsDashboard` sem prop `mastery` em `/students/[id]/progress` → 4 MetricCards sempre 0 mesmo com dados no banco | **Sim** |
| 2 | Liderança via links para `/progress`, `/history`, `/teachers/[id]/content` que a ejetam sem mensagem | **Sim** (links escondidos) |
| 3 | `/dashboard/material` prometia "os alunos verão tudo que você publicar" — funcionalidade inexistente | **Sim** (copy) |
| 4 | Editar/apagar conteúdo alheio é no-op silencioso que reporta sucesso | Não |
| 5 | Contagem de cards em `students-list.tsx:96` hardcoded para 10º/11º/12º — alunos de 6º–9º somem dos contadores | Não |
| 6 | UUID de liderança hardcoded no componente (`chat-dashboard.tsx:464`) em vez de usar `lib/super-admin.ts` | Não |
| 7 | `plan-view.tsx` usa `alert()` como UI de erro | Não |
| 8 | `teacher-detail-header.tsx:59` exibe "Admin" hardcoded mesmo para liderança | Não |
| 9 | `tutor-home.tsx:70-72` engole erro no `catch` sem estado de erro | Não |

---

## Fluxos necessários para a demo

Ordenado por risco de quebrar ao vivo.

1. **Login com as 4 contas** → depende de provisionamento confirmado. NÃO VERIFICADO.
2. **Dashboard por role** → admin e liderança FUNCIONAM; aluno FUNCIONA; professor vê `tutor-home` quase vazio.
3. **Chat com streaming** → FUNCIONA, mas o deploy do auth gate precisa ser validado para não quebrar o fluxo logado.
4. **Criar plano com IA → salvar → concluir dia** → o "concluir dia" **só funciona** se a migration 027 estiver aplicada **e** o frontend novo deployado. Hoje: 404.
5. **Sessão guiada (`/dashboard/estudar`)** → funciona para o tópico único de função quadrática. Não persiste nada; um refresh zera a sessão. Não demonstrar refresh.
6. **Insights** → mostra tópicos em memória se o aluno usou o chat; os painéis de "progresso por matéria" e "revisão" ficam vazios.
7. **Gestão de alunos/professores** → FUNCIONA para admin.

---

## Bloqueadores da V1

1. Deploy do auth gate de `/api/chat` (endpoint aberto na internet agora).
2. Aplicar `027` e `028`, confirmar aplicação, deployar frontend do plano.
3. Confirmar o `GRANT` de tabela em `profiles` (segurança #2).
4. Confirmar que as 4 contas existem e logam.
5. Decidir o que fazer com `/dashboard/estudar` na demo (tópico único, sem persistência).

---

## Melhorias pós-V1

- Rate limit (Upstash) nas rotas de IA.
- `learning_events.correct` escrito pelo chat e pela sessão guiada — desbloqueia 3 painéis.
- Persistência do Runtime vNext (`SupabaseLearningStore`, já previsto no código).
- Mais datasets além de função quadrática.
- Superfície de aluno para `teaching_content`.
- Alinhar `is_staff()` com `isStaffRole()`.
- Log de auditoria nas rotas admin.
- Controle de migrations versionado.
- Observabilidade (Sentry) — hoje falha em produção é invisível.
