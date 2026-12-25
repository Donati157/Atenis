# Roteiro dos testes reais — constituição v1.8

Estes testes usam **modelo real, Supabase real e contas de teste criadas e apagadas pelo próprio
script**. Consomem créditos da OpenAI e escrevem no banco. Nada roda por acidente:

- `ATENIS_LIVE=1` é obrigatório;
- `APP_URL` é obrigatório (local ou Preview); o domínio de produção é recusado, salvo
  `ALLOW_PRODUCTION=1` com autorização explícita de Donati;
- chaves do Supabase vêm de `LIVE_ENV_FILE` (padrão `.env.local`; nunca impresso). Contas:
  `verify-…@atenis-verify.test`, criadas pela Admin API com `email_confirm` e apagadas no
  `finally` (a remoção é conferida);
- **banco de produção recusado** (salvo `ALLOW_PRODUCTION_DB=1`, só contas de aluno, decisão de
  Donati); **conta admin temporária (`E2E_ADMIN=1`) no banco de produção recusada sempre**;
- relatórios `scripts/live/*.out.json` e o histórico `scripts/live/history.jsonl` (uma linha por
  verificação, com commit/banco/URL/horário) ficam fora do Git.

Pré-requisitos (decisões de Donati): créditos na conta OpenAI usada pelo ambiente; autorização
para criar contas de teste; para o Preview, autorização do push.

## Banco de teste isolado (decisão de Donati)

O Preview e o `.env.local` apontam hoje para o Supabase de produção. Para a validação real, os
scripts exigem um banco separado. Opções:

| Opção | Isola o Preview? | Precisa de | Custo |
|---|---|---|---|
| **A. Projeto Supabase de teste** (recomendada) | Sim | criar o projeto; aplicar `scripts/0*.sql` em ordem numérica; na Vercel, variáveis `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` **só no ambiente Preview** apontando para ele; `.env.test` local com as mesmas chaves (`LIVE_ENV_FILE=.env.test`) | Plano Free: US$ 0 se houver vaga de projeto gratuito; em organização paga, conferir o custo de mais um projeto no painel antes |
| **B. Supabase local** (CLI + Docker) | Não — testa o app rodando local (`npm run dev` com `.env.test`), não o build do Preview | instalar Docker (ou Colima) e a CLI do Supabase nesta máquina; `supabase start`; aplicar as migrations | US$ 0 |
| C. Branching do Supabase | Sim | plano pago | pago — não recomendado agora |

Com A, os passos 0–9 do E2E (inclusive a conta admin de teste) rodam sem tocar em dados reais.
Nenhuma destas opções foi criada: criar projeto, instalar software ou mudar variáveis da Vercel
depende de Donati.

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
