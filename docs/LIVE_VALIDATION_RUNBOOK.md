# Roteiro dos testes reais — constituição v1.8

Estes testes usam **modelo real, Supabase real e contas de teste criadas e apagadas pelo próprio
script**. Consomem créditos da OpenAI e escrevem no banco. Nada roda por acidente:

- `ATENIS_LIVE=1` é obrigatório;
- `APP_URL` é obrigatório (local ou Preview); o domínio de produção é recusado, salvo
  `ALLOW_PRODUCTION=1` com autorização explícita de Donati;
- chaves do Supabase vêm de `LIVE_ENV_FILE` (padrão `.env.local`; nunca impresso). Contas:
  `verify-…@atenis-verify.test`, criadas pela Admin API com `email_confirm` e apagadas no
  `finally` (a remoção é conferida);
- **banco de produção recusado sempre** (decisão de Donati, 25/12/2026): nenhuma conta
  temporária — de aluno ou admin — é criada nele; não há variável que libere;
- relatórios `scripts/live/*.out.json` e o histórico `scripts/live/history.jsonl` (uma linha por
  verificação, com commit/banco/URL/horário) ficam fora do Git.

Pré-requisitos (decisões de Donati): créditos na conta OpenAI usada pelo ambiente; autorização
para criar contas de teste; para o Preview, autorização do push.

## Validação com modelo real sem banco (caminho oficial desde 28/12/2026)

Decisão de Donati (28/12/2026): **não criar outro projeto Supabase**; usar só o existente
(`dpjgmdfddjwuryivgdap`, que é o de produção) e **sem contas temporárias nele**. Por isso a
validação com modelo real roda o `/api/chat` **real** em processo, com um banco **em memória**:

```bash
ATENIS_LIVE_MODEL=1 npm run test:live-model            # todos os cenários, 3 repetições
ATENIS_LIVE_MODEL=1 ONLY=R30 LIVE_RUNS=1 npm run test:live-model   # rodada mínima
```

- **Código testado:** a rota de produção (`app/api/chat/route.ts`) e a rota da missão, sem mocks de
  lógica — só o Supabase (`test/live-model/fake-supabase.ts`, com as restrições de unicidade das
  migrations, inclusive a da evidência) e o provedor do modelo são trocados.
- **Nenhuma requisição a Supabase:** a URL configurada é `https://harness.invalid`; o `.env.local`
  só é lido para `AI_GATEWAY_API_KEY`. Papel `admin` da regra 25 é uma linha do perfil **em
  memória** — nenhuma conta é criada em lugar nenhum.
- **Modelo:** `gpt-4o-mini` via Vercel AI Gateway com a chave já existente
  (`AI_GATEWAY_API_KEY`; saldo grátis consultável sem custo em `GET /v1/credits`). A cota grátis
  é **5 requisições/minuto**: o harness só começa um turno com folga para 4 chamadas na janela de
  60 s (as chamadas internas têm timeout de 20 s — esperar dentro delas viraria falso
  "fallback"). Uma bateria completa leva ~1 h e custa centavos.
- **Rodada inválida não conta:** qualquer erro do modelo (429, timeout) durante um cenário faz o
  cenário falhar como "RODADA INVÁLIDA"; cenários de veredito exigem que o veredito exista
  (um "0 falsos positivos" sem vereditos não passa).
- **Critérios:** os mesmos de `scripts/live/quality-rules.mjs` e `s10-s14.mjs`, detectores de
  `scripts/live/detectors.mjs` com controles dos dois lados em
  `test/conformance/live-detectors.test.ts`. Nenhum LLM é juiz. `ATENIS_EVAL_ESCALATION_MODEL=off`.
- **Relatório:** `.test-results/live-model-<data>.json` (commit, uso de tokens, saldo antes/depois,
  textos e vereditos), fora do Git.
- **O que este caminho NÃO prova:** RLS e isolamento entre contas (provados no Postgres real —
  PGlite com as migrations, e na rodada real de 25/12), o navegador logado e a produção.

## Banco de teste isolado (opcional — não exigido desde 28/12/2026)

Não existe projeto Supabase de teste (confirmado pela supervisão em 25/12/2026) e esta máquina
não tem Docker. Caminho preparado — **criar o projeto é decisão de Donati** (plano Free: US$ 0
se houver vaga; senão conferir o custo no painel antes):

1. **Criar** um projeto Supabase novo e vazio (ex.: `atenis-test`), com as mesmas proteções de
   autenticação da produção (as contas de teste já nascem confirmadas pela Admin API).
2. **Esquema:** `node scripts/db/bootstrap-test-db.mjs --print > /tmp/atenis-test-bootstrap.sql`
   e colar no SQL Editor **do projeto de teste**. São as migrations 001–034 em ordem, sem 005/007;
   o SQL recusa rodar se o projeto já tiver usuários. A mesma sequência foi aplicada num Postgres
   real local (`--verify`, PGlite): 32/32 migrations, cadastro cria perfil como aluno mesmo
   pedindo admin, índice único da evidência presente.
3. **`.env.test`** (fora do Git) a partir de `.env.test.example`: URL, anon key e service role
   **do projeto de teste**; `OPENAI_API_KEY` do projeto OpenAI **com crédito**;
   `ATENIS_EVAL_ESCALATION_MODEL=off`.
4. **Preview** (Vercel → Settings → Environment Variables), escopo **Preview, branch
   `feat/skill-v1-8-constituicao`** apenas: `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (todas do projeto de teste),
   `OPENAI_API_KEY` (projeto com crédito), `ATENIS_EVAL_ESCALATION_MODEL=off`. **Nunca** copiar as
   chaves administrativas de produção para o Preview. (Hoje o build do Preview desta branch falha
   porque `NEXT_PUBLIC_SUPABASE_ANON_KEY` está configurada só para `preview/cadastro-independente`.)
5. **Servidor local isolado:** configuração `atenis-isolado` em `.claude/launch.json` — carrega
   `.env.test`, recusa se ele apontar para produção, força `ATENIS_EVAL_ESCALATION_MODEL=off` e
   faz `next build` antes do `next start` (as `NEXT_PUBLIC_*` entram no bundle na hora do build —
   um build feito com `.env.local` continuaria apontando para produção).
6. **Rodar:** `LIVE_ENV_FILE=.env.test ATENIS_LIVE=1 APP_URL=<preview ou http://localhost:3000>
   node scripts/live/e2e-constitution.mjs` (com `E2E_ADMIN=1` para a regra 25 — permitido só
   porque o banco é o de teste) e a ordem abaixo.

**Chave OpenAI:** o projeto da chave aparece de graça no cabeçalho `openai-project` de
`GET /v1/models`; saldo só se confirma com uma chamada mínima (1 token). Em 25/12/2026 a chave do
`.env.local` é do projeto `proj_DdxzllFdLyTlJshtceZhrkkb` (organização pessoal `user-pp9i…`) e
respondeu `credit_balance_exhausted` — a recarga não foi para esse projeto.

## Preview protegido e correspondência de commit

1. Push só da branch `feat/skill-v1-8-constituicao` (com autorização). A Vercel gera o Preview.
2. Deployment Protection ligado no Preview. Para os scripts passarem, exportar no shell
   `VERCEL_AUTOMATION_BYPASS_SECRET` (Vercel → Settings → Deployment Protection → Protection
   Bypass for Automation). O `lib-live.mjs` manda o cabeçalho `x-vercel-protection-bypass` só
   para o `APP_URL`; o segredo não é impresso nem gravado.
3. Antes de rodar: `git rev-parse HEAD` deve ser igual ao commit do deployment (Vercel →
   Deployments → o Preview → *Source*). Anotar o SHA no relatório. Commit diferente = resultados
   não valem para este código.
4. Conferir que `ATENIS_VNEXT_SESSION_ENABLED` **não** está ligado no ambiente Preview (a Sessão
   Guiada fica desligada) e que `ATENIS_EVAL_ESCALATION_MODEL=off` está definido no Preview e no
   servidor de teste local. **Atenção:** sem valor, o avaliador mais caro fica LIGADO fora da
   produção (`gpt-5.4-mini:low`); só `VERCEL_ENV=production` o desliga sozinho. Para validar o
   comportamento de produção, `off` explícito. A medição dos avaliadores liga o escalonamento só
   no próprio comando, nunca no ambiente.

## Ordem sugerida e custo estimado

| # | Comando | O que decide | Custo aprox. |
|---|---|---|---|
| 1 | `node scripts/live/evaluator-compare.mjs --dry-run` | Estimativa — **sem chamadas** | US$ 0 |
| 2 | `ATENIS_LIVE=1 APP_URL=$URL node scripts/live/e2e-constitution.mjs` | Fluxo autenticado completo + lousa (+ `E2E_ADMIN=1` para a regra 25) | < US$ 0,10 |
| 3 | `ATENIS_LIVE=1 APP_URL=$URL node scripts/live/s10-s14.mjs` (`ONLY=S10,S12`, `S12_RUNS=3`) | S10–S14 | < US$ 0,30 |
| 4 | `ATENIS_LIVE=1 APP_URL=$URL node scripts/live/quality-rules.mjs` (`QUALITY_RUNS=3`) | Regras 6, 8, 15, 23 por taxa; corretor ENEM | < US$ 0,40 |
| 5 | `ATENIS_LIVE=1 APP_URL=$URL node scripts/live/s1-s9.mjs` | Regressão S1–S9 | < US$ 0,30 |
| 6 | Medição dos avaliadores (abaixo) | Escalonamento vale o custo? | ≈ US$ 0,19 |
| 7 | `BOOK_PDF=… BOOK_TXT=… ATENIS_LIVE=1 APP_URL=$URL node scripts/live/book-regression.mjs` | Regressão 10× com o livro (fora do repositório) | < US$ 0,50 |

Valores aproximados pelas medições de dez/2026 (gpt-4o-mini no tutor e no juiz).

## Medição dos avaliadores (item 8)

```bash
ATENIS_LIVE=1 EVAL_SET=holdout2 EVAL_MODE=pipeline EVAL_REPS=3 \
EVAL_MODELS="gpt-4o-mini+off,gpt-4o-mini+gpt-5.4-mini:low" \
EVAL_OUT=/tmp/holdout2.json npx vitest run test/live
node scripts/live/evaluator-compare.mjs /tmp/holdout2.json /tmp/holdout2.json \
  --base-key="gpt-4o-mini+off" --cand-key="gpt-4o-mini+gpt-5.4-mini:low" --budget=41
```

**Pela chave do Gateway (30/12/2026 — a `OPENAI_API_KEY` do projeto está sem crédito):** acrescente
`EVAL_PROVIDER=gateway` (usa `AI_GATEWAY_API_KEY` do `.env.local`). O teste espera antes de cada
item até ter folga na cota grátis de 5 requisições/min e roda um item por vez: ~300 chamadas,
**cerca de 75–90 min**, custo estimado ≈ US$ 0,19 (`--dry-run`). Confirme antes que o Gateway
oferece o modelo candidato (`openai/gpt-5.4-mini`); se não oferecer, a primeira chamada falha sem
custo relevante.

```bash
ATENIS_LIVE=1 EVAL_PROVIDER=gateway EVAL_SET=holdout2 EVAL_MODE=pipeline EVAL_REPS=3 \
EVAL_MODELS="gpt-4o-mini+off,gpt-4o-mini+gpt-5.4-mini:low" \
EVAL_OUT=/tmp/holdout2.json node --env-file=.env.local ./node_modules/.bin/vitest run test/live
```

A base (`gpt-4o-mini+off`) já inclui a correção da regra 24 de 30/12 (parcial só com lacuna
conferível): a medição responde se o avaliador caro ainda compra benefício **depois** da correção
gratuita. **Não executada** — aguarda a autorização do orçamento por Donati.

Isto **não** liga o escalonamento em produção; só mede. O HOLDOUT v2 (33 itens) nunca foi usado
para ajuste — rodar **uma vez**; depois de revelado, vira conjunto de desenvolvimento.

Critério pré-registrado (`CRITERIA` em `evaluator-compare.mjs`, congelado e testado):

| | Condição |
|---|---|
| C1 | falsos positivos críticos (erro julgado "correto") não aumentam |
| C2 | dano ao aluno (FP crítico + acerto julgado "incorreto") cai ≥ 2 itens **e** ≥ 30% |
| C3 | erros + inconclusivos não sobem mais que 2 pontos percentuais |
| C4 | p90 de latência ≤ 8 s |
| C5 | custo incremental ≤ orçamento aprovado por 1.000 sessões |

A saída também traz **veredictos prejudiciais evitados por 1.000 avaliações** e **US$ por
veredicto prejudicial evitado** — o número que responde se o custo extra compra benefício
pedagógico.

## Como ler os resultados

- Cada script imprime `PASS`/`FAIL` por verificação e um placar; sai com código 0 só se tudo passar.
- Critérios por **taxa** (≥ 90%, ≥ 70%…) valem para texto gerado; critérios de **segurança**
  (veredito, evidência, elogio a erro, missão, isolamento) são 100%.
- Detectores determinísticos em `scripts/live/detectors.mjs`, com controles dos dois lados em
  `test/conformance/live-detectors.test.ts`. Se um FAIL parecer injusto, corrija o detector **e**
  acrescente o caso ao teste de controle — nunca só afrouxe o detector.

## Falhas intermitentes

- Testes offline: toda execução grava `.test-results/vitest-*.json`; `npm run test:repeat -- 20`
  lista testes que passaram e falharam em rodadas diferentes (`.test-results/flaky-summary.json`).
- Testes reais: comparar a mesma `check` em `scripts/live/history.jsonl` entre `runId`s do mesmo
  `sha`. Uma verificação que alterna PASS/FAIL no mesmo commit é intermitente — não conta como
  aprovada.
- Prova de atomicidade da evidência (sem rede, sem créditos):
  `npm i --no-save @electric-sql/pglite && node scripts/db/evidence-atomicity.mjs`.
