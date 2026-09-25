# Atenis V1 — Plano de Execução

Derivado de [`V1_AUDIT.md`](./V1_AUDIT.md). Cada item é concreto e verificável.
Formato: **o que fazer** → **como verificar que ficou pronto**.

## Fechamento da V1 — um comando

```bash
cd ~/Documents/Claude/Projects/Atenis && zsh scripts/ship-v1.sh
```

Faz, em ordem e abortando na primeira falha: checks locais (tsc, vitest,
build) → aplica **somente** a `032` → deploy de produção → 7 invariantes P0
contra produção → 13 invariantes do ciclo adaptativo. Só imprime
`V1 STATUS: READY` se as quatro etapas passarem.

Migration e código são acoplados nas **duas** direções, por isso o mesmo
script faz os dois sem intervalo:

- **Código sem 032:** `learning_topic_state` não existe → o
  `SupabaseLearningStore` não persiste e, como `priorState` saiu do contrato,
  a Sessão Guiada trava em `diagnose`. Regressão dura.
- **032 sem código:** o handler antigo escreve `topic_mastery` com o client do
  usuário, que a 032 acabou de revogar → o chat para de registrar domínio.

Os validadores criam usuários temporários próprios e os apagam no fim — não
pedem senha de conta real e não tocam em dado existente.

**Estado em 2026-09-25:** tsc 0 erros, **611 testes** (58 do ciclo
adaptativo), build exit 0, **7/7 P0 PASS** contra o código atual.
`032` não aplicada, deploy não feito.

---

**Estado em 2026-09-24 — P0 FECHADO.**

- Banco real: `027`, `028`, `029`, `030` e `031` **APPLIED**
- Invariantes P0: **7/7 PASS** contra o banco real
- Checks locais: typecheck 0 erros, **553 testes** (5 de segurança), `next build` exit 0
- Deploy de produção: realizado (ver seção "Deploy" no fim deste documento)

## Revalidar a qualquer momento

Roda os 7 invariantes contra o banco real sem aplicar nada:

```bash
cd ~/Documents/Claude/Projects/Atenis && print -n "Senha do aluno: " && read -s P_DAVI_STU && echo && export P_DAVI_STU && PATH="$HOME/.local/node/bin:$PATH" node scripts/verify-v1-p0.mjs; echo "exit=$?"; unset P_DAVI_STU
```

Exit 0 = os 7 passaram. Exit 2 = pelo menos um falhou. Exit 1 = erro de setup.

Cobre os casos A–G da validação de advance-day:
A (1→2), B (replay), C (10 concorrentes), D (`expected_day` divergente),
E (UPDATE direto de `current_day`), F (último dia, ≤100%), G (replay final).
Também testa que **pausar o plano não regrediu** — a guarda não pode bloquear
fluxo legítimo.

`CHAT_AUTH` aponta para produção por padrão; para testar local, prefixe
`ATENIS_BASE_URL=http://localhost:3000`.

## Ordem das migrations

```
027 → 028 → 029 → 030   (JÁ APLICADAS)
031                      (pendente — só corrige o corpo da RPC)
```

`029` e `030` instalam triggers que bloqueiam escrita privilegiada; `027` e
`028` contêm o `set_config` que libera a escrita legítima dessas RPCs. Aplicar
um trigger antes da RPC correspondente quebraria o fluxo legítimo — por isso a
ordem importou na primeira rodada.

`031` é um `CREATE OR REPLACE` isolado da função `advance_study_plan_day`:
não recria tabela, policy, trigger nem constraint, e não depende de ordem.
**Não reaplicar 027–030.**

---

## P0 — CONCLUÍDO (7/7 no banco real, 2026-09-24)

Todos os itens abaixo estão fechados. Mantidos como registro do que foi feito.

### P0.1 — Fechar `/api/chat` em produção — ✅ FEITO
Endpoint estava aberto: `POST /api/chat` sem cookie retornava 200 e fazia
streaming, queimando a `OPENAI_API_KEY`.

- Corrigido em `app/api/chat/route.ts`: auth gate antes de ler o body e antes
  de qualquer chamada paga ao provider.
- Coberto por 5 testes em `test/security/chat-auth.test.ts`, incluindo a
  asserção de que `streamText` **não** é chamado sem sessão.
- `CHAT_AUTH` PASS na validação real.

### P0.2 — Blindar campos privilegiados de `profiles` — ✅ CÓDIGO PRONTO (`029`)

A dúvida sobre `GRANT` de tabela vs `REVOKE` de coluna foi **contornada em vez de
investigada**: `scripts/029_profile_privilege_guard.sql` usa trigger
`BEFORE UPDATE`, que vale nos dois cenários. Congela `role`,
`leadership_title`, `hidden_from_staff`, `email` e `onboarding_completed_at`
para o próprio dono.

- **Aplicar:** ver "Ordem obrigatória" acima.
- **Verificar:** `PROFILE_PRIVILEGED_FIELDS` no comando único. Ou manualmente,
  logado como aluno no console:
  `await supabase.from('profiles').update({role:'admin'}).eq('id', user.id)` → deve falhar.
- **Diagnóstico opcional** (não bloqueia mais nada, mas é bom saber):
  ```sql
  select grantee, privilege_type
  from information_schema.role_table_grants
  where table_name = 'profiles' and grantee in ('anon','authenticated');
  ```

### P0.3 — Aplicar migration 028 (escalação de privilégio)
Hoje qualquer aluno logado vira professor e lê nome + e-mail de todos os alunos.

```bash
cd ~/Documents/Claude/Projects/Atenis && print -n "DATABASE_URL: " && read -s DBURL && echo && export DATABASE_URL="$DBURL" && PATH="$HOME/.local/node/bin:$PATH" node scripts/run-migrations.mjs 028_signup_intent_single_use.sql; unset DBURL DATABASE_URL
```

- **Verificar:**
  ```sql
  select count(*) from public.profiles where onboarding_completed_at is null;
  ```
  Deve contar apenas perfis genuinamente incompletos.
- **Verificar o ataque:** logado como aluno já cadastrado, chamar
  `await supabase.rpc('apply_signup_intent', {p_role:'professor'})` e confirmar que
  `profiles.role` **continua** `student`.
- **Verificar que não quebrou o onboarding:** criar conta nova via Google, escolher
  professor com séries, confirmar que `role='professor'` foi aplicado.

### P0.4 — Aplicar migration 027 e deployar o frontend do plano
`/api/plan/advance-day` retorna **404** em produção. O bug de múltiplos dias
**continua vivo** no ambiente que vai ser demonstrado.

```bash
cd ~/Documents/Claude/Projects/Atenis && print -n "DATABASE_URL: " && read -s DBURL && echo && export DATABASE_URL="$DBURL" && PATH="$HOME/.local/node/bin:$PATH" node scripts/run-migrations.mjs 027_study_plan_advance.sql; unset DBURL DATABASE_URL
```

- **Verificar a RPC:**
  ```sql
  select proname from pg_proc where proname = 'advance_study_plan_day';
  ```
- **Verificar os 7 cenários de concorrência** com o script já escrito:
  ```bash
  cd ~/Documents/Claude/Projects/Atenis && print -n "Senha do aluno: " && read -s P_DAVI_STU && echo && export P_DAVI_STU && PATH="$HOME/.local/node/bin:$PATH" node scratchpad/test-advance-day.mjs; unset P_DAVI_STU
  ```
  Cobre: 1 clique, 2 sequenciais, 10 concorrentes, último dia, pós-completed,
  integridade da tabela, unique constraint. Esperado: **7/7 passando**.
- **Verificar em produção após deploy:** ir no plano, clicar 5× rápido em
  "Marcar dia como concluído", confirmar que avançou **exatamente 1 dia**, dar F5
  e confirmar que o estado persiste.

### P0.5 — Confirmar que as 4 contas existem e logam
Toda a demo depende disso e não há confirmação.

```sql
select role, email, onboarding_completed_at from public.profiles order by role;
```
- **Verificar:** login manual das 4 contas em produção → dashboard correto por role.

---

## P1 — necessário para V1

### P1.1 — Fechar o bypass de `current_day` — ✅ PROMOVIDO A P0 E RESOLVIDO (`030`)

Era P1; virou P0 nesta execução porque é exatamente o vetor "pular o plano".
`scripts/030_plan_day_guard.sql` congela `current_day`, `days` e `user_id` via
trigger, preserva `status` (Pausar/Retomar) e remove a policy que deixava o
cliente inserir conclusões falsas em `study_plan_completions`.

- **Verificar:** `PLAN_DIRECT_ADVANCE` no comando único (inclui o teste de
  regressão do Pausar).

### P1.2 — Rate limit nas rotas de IA
Depois de P0.1 exigem sessão, mas um usuário legítimo ainda gera custo ilimitado.
- Instalar `@upstash/ratelimit` + `@upstash/redis`, aplicar em `/api/chat`,
  `/api/vnext/session`, `/api/study-plan/generate`, `/api/enem/analyze`, `/api/ap/*`, `/api/gcd/*`.
- Sugestão: 20 req / 5 min por `user.id`.
- **Verificar:** 25 requisições seguidas autenticadas → as últimas retornam 429.

### P1.3 — Gravar `learning_events.correct` no chat
Causa-raiz de 3 painéis vazios. Hoje só `components/ap/ap-practice-exam.tsx:102` escreve.
- No tool `record_mastery` de `app/api/chat/route.ts`, além do upsert em `topic_mastery`,
  inserir em `learning_events` com `kind='exercise_answer'`, `subject`, `topic`, `correct`.
- **Verificar:** responder 2 exercícios errados do mesmo tópico no chat → o tópico
  aparece em "Revisão recomendada" na `tutor-home` e em "Progresso por matéria" nos Insights.

### P1.4 — Alinhar `is_staff()` com `isStaffRole()`
SQL é `('professor','admin')`; TS inclui `leadership`. Liderança passa o gate da
página e leva `access denied` da RPC.
- Decidir a semântica: **ou** incluir `leadership` em `is_staff()` (e então reverter
  os links escondidos em `students-list.tsx` / `teachers-list.tsx`), **ou** remover
  `leadership` de `isStaffRole()` no TS.
- **Verificar:** logar como liderança e percorrer `/dashboard/students` e
  `/dashboard/teachers` inteiros sem nenhum redirect inesperado.

### P1.5 — Corrigir o no-op silencioso em `teaching_content`
Editar/apagar item de outro professor reporta sucesso e não faz nada.
- Em `teaching-content-manager.tsx:93`, filtrar `.eq("professor_id", uid)` no `select`,
  **ou** checar `count` do retorno do update/delete e mostrar erro quando 0.
- **Verificar:** como admin, abrir conteúdo de outro professor → ou os botões somem,
  ou a tentativa mostra erro explícito.

### P1.6 — Corrigir `set-password` para super leadership
`targetProfile` é lido sob RLS que não cobre `leadership` → `404 target_not_found`.
- Ler `targetProfile` com `adminSupabase` (service role) em vez do cliente do caller,
  **depois** da autorização já ter passado.
- **Verificar:** como super leadership, resetar a senha de outra liderança → 200.

### P1.7 — Contadores de série em `students-list.tsx:96`
Hardcoded para 10º/11º/12º; alunos de 6º–9º somem dos cards.
- Derivar de `GRADE_LABELS` / `SUBJECTS_BY_GRADE`.
- **Verificar:** com um aluno de 8º ano cadastrado, o card do 8º aparece com contagem 1.

---

## P2 — melhora significativamente a apresentação

### P2.1 — `tutor-home` para professor/liderança/admin
Hoje esses papéis veem só um título e um subtítulo que promete acompanhamento inexistente.
- Renderizar para staff: nº de alunos, últimas atividades, atalhos de gestão.
- **Verificar:** logar como professor → a home tem conteúdo abaixo do subtítulo.

### P2.2 — Persistência da Sessão guiada (vNext)
`new InMemoryLearningStore()` por request; refresh zera tudo, e nada alimenta os Insights.
- Implementar `SupabaseLearningStore` (já previsto em `app/api/vnext/session/route.ts:8-11`),
  gravando em `learning_events` e `topic_mastery`.
- **Verificar:** fazer uma sessão, dar F5 → a sessão continua de onde parou; o tópico
  aparece nos Insights.

### P2.3 — Enviar `studentEvent` na Sessão guiada
O backend aceita `start`/`confused`/`answer`/`self-report-ready`, mas a UI nunca envia
(0 ocorrências em 546 linhas). As fases `verify`/`evaluate`/`adapt` nunca disparam.
- Adicionar botões "Entendi" / "Não entendi" / resposta de exercício.
- **Verificar:** clicar "Não entendi" → a resposta muda de fase visivelmente.

### P2.4 — Mais de um tópico na Sessão guiada
`subject="matematica"`, `topic="funcao-quadratica"` hardcoded.
- Passar o tópico por query param e carregar o dataset correspondente.
- **Verificar:** `/dashboard/estudar?topic=<outro>` roda uma sessão diferente.

### P2.5 — Superfície de aluno para `teaching_content`
A policy `tc_select_students` existe; nada consome.
- Criar `/dashboard/material` na visão do aluno, filtrando pela série dele.
- Reverter a copy de `app/dashboard/material/page.tsx` quando isso existir.
- **Verificar:** professor publica → aluno da série vê.

### P2.6 — Substituir `alert()` por toast em `plan-view.tsx`

---

## P3 — pós-evento

- **P3.1** Controle de migrations versionado (`supabase/migrations/` + tabela de versão).
- **P3.2** Observabilidade (Sentry) — falha em produção é invisível hoje.
- **P3.3** Log de auditoria nas rotas `/api/admin/**`.
- **P3.4** ESLint configurado (`next lint` hoje pede setup interativo; não há lint no CI).
- **P3.5** Testes de integração de auth/RLS (os 548 testes cobrem só o runtime vNext).
- **P3.6** Mover UUID hardcoded de `chat-dashboard.tsx:464` para `lib/super-admin.ts`.
- **P3.7** Incluir `/api/admin` em `PROTECTED_PREFIXES` (defesa em profundidade).
- **P3.8** Decidir o destino do sub-app `corretor de rubricas/`.
- **P3.9** Gamificação (#4 do roadmap) — depende de P1.3.

---

## Ordem sugerida de execução

```
P0.2 (verificar GRANT)  ──┐
                          ├──► se furado, corrigir ANTES de qualquer deploy
P0.1 (auth /api/chat)   ──┘
        │
        ▼
P0.3 (028) ──► P0.4 (027 + testes) ──► deploy ──► P0.5 (contas)
        │
        ▼
P1.1 ... P1.7
```

P0.2 primeiro porque o resultado dele pode mudar o escopo de tudo o mais.
