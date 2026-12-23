# Roteiro dos testes reais — constituição v1.8

Estes testes usam **modelo real, Supabase real e contas de teste criadas e apagadas pelo próprio
script**. Consomem créditos da OpenAI e escrevem no banco. Nada roda por acidente:

- `ATENIS_LIVE=1` é obrigatório;
- `APP_URL` é obrigatório (local ou Preview); o domínio de produção é recusado, salvo
  `ALLOW_PRODUCTION=1` com autorização explícita de Donati;
- `.env.local` é lido da raiz (nunca impresso). Contas: `verify-…@atenis-verify.test`,
  criadas pela Admin API com `email_confirm` e apagadas no `finally`;
- relatórios `scripts/live/*.out.json` ficam fora do Git.

Pré-requisitos (decisões de Donati): créditos na conta OpenAI usada pelo ambiente; autorização
para criar contas de teste; para o Preview, autorização do push.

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
