// COMPARAÇÃO DE AVALIADORES — o custo extra do avaliador mais capaz compra
// benefício pedagógico? Critério PRÉ-REGISTRADO (escrito antes de qualquer
// dado do HOLDOUT v2; não pode ser mudado depois de ver o resultado).
//
// Uso:
//   node scripts/live/evaluator-compare.mjs --dry-run
//       estimativa de custo da medição e do custo incremental em produção
//       (nenhuma chamada a modelo).
//   node scripts/live/evaluator-compare.mjs base.json cand.json [--budget=41]
//       aplica o critério a dois relatórios EVAL_OUT do teste
//       test/live/evaluator-reference.live.test.ts.
//
// Medição real (precisa de créditos; Donati autoriza):
//   ATENIS_LIVE=1 EVAL_SET=holdout2 EVAL_MODE=pipeline EVAL_REPS=3 \
//   EVAL_MODELS="gpt-4o-mini+off,gpt-4o-mini+gpt-5.4-mini:low" \
//   EVAL_OUT=/tmp/holdout2.json npx vitest run test/live
//   (o relatório traz as duas configurações; passe o mesmo arquivo duas vezes
//    com --base-key/--cand-key, ou separe em dois arquivos.)
import { readFileSync } from "node:fs"

/**
 * CRITÉRIO PRÉ-REGISTRADO (dez/2026). O candidato (com escalonamento) só é
 * recomendado se TODAS as condições valerem no conjunto nunca visto:
 *  C1 segurança: falsos positivos críticos (erro julgado "correto" — o aluno
 *     ganharia domínio que não tem) NÃO aumentam;
 *  C2 benefício: erros que prejudicam o aluno (FP crítico + FN duro — acerto
 *     julgado "incorreto", regra 24/"nunca penalize") caem ≥ 2 itens E ≥ 30%;
 *  C3 estabilidade: erros de execução + inconclusivos não sobem mais que 2 pp;
 *  C4 latência: p90 ≤ 8 000 ms;
 *  C5 custo: incremental por 1.000 sessões ≤ orçamento aprovado por Donati.
 */
export const CRITERIA = Object.freeze({
  minHarmReductionItems: 2,
  minHarmReductionRel: 0.3,
  maxInstabilityIncreasePP: 2,
  maxP90ms: 8000,
})

const num = (acc) => {
  const [a, b] = String(acc).split("/").map(Number)
  return { ok: a, n: b }
}

/**
 * @param {object} base relatório da configuração atual (report[m])
 * @param {object} cand relatório do candidato
 * @param {{budgetPer1000Sessions: number, evalsPerSession: number}} opts
 */
export function decide(base, cand, { budgetPer1000Sessions, evalsPerSession }) {
  const nB = num(base.accuracy).n
  const nC = num(cand.accuracy).n
  const harmB = base.criticalFP + base.fnHard
  const harmC = cand.criticalFP + cand.fnHard
  const instB = ((base.errors + base.inconclusive) / nB) * 100
  const instC = ((cand.errors + cand.inconclusive) / nC) * 100
  const incPerEval = cand.costPerEvalUSD - base.costPerEvalUSD
  const incPer1000 = incPerEval * evalsPerSession * 1000
  const reduction = harmB - harmC
  const checks = {
    C1_seguranca: cand.criticalFP <= base.criticalFP,
    C2_beneficio: reduction >= CRITERIA.minHarmReductionItems && (harmB === 0 ? false : reduction / harmB >= CRITERIA.minHarmReductionRel),
    C3_estabilidade: instC - instB <= CRITERIA.maxInstabilityIncreasePP,
    C4_latencia: cand.p90ms <= CRITERIA.maxP90ms,
    C5_custo: incPer1000 <= budgetPer1000Sessions,
  }
  const avoidedPer1000Evals = nB ? ((harmB / nB - harmC / nC) * 1000) : 0
  return {
    recommend: Object.values(checks).every(Boolean),
    checks,
    metrics: {
      accuracy: { base: base.accuracy, cand: cand.accuracy },
      harm: { base: harmB, cand: harmC, reduction },
      criticalFP: { base: base.criticalFP, cand: cand.criticalFP },
      fnHard: { base: base.fnHard, cand: cand.fnHard },
      instabilityPct: { base: Number(instB.toFixed(1)), cand: Number(instC.toFixed(1)) },
      p90ms: { base: base.p90ms, cand: cand.p90ms },
      incrementalUSDper1000Sessions: Number(incPer1000.toFixed(2)),
      harmfulVerdictsAvoidedPer1000Evals: Number(avoidedPer1000Evals.toFixed(1)),
      usdPerHarmAvoided: avoidedPer1000Evals > 0 ? Number(((incPerEval * 1000) / avoidedPer1000Evals).toFixed(4)) : null,
    },
  }
}

// Medido no DEV em dez/2026 (relatórios EVAL_OUT das rodadas anteriores):
// juiz rápido ≈ US$ 0,000273/avaliação (1 207 tok entrada, ~160 saída);
// pipeline com escalonamento ≈ US$ 0,001423/avaliação, 29% escalonadas
// (39/135). Avaliações por sessão: 36 — a premissa que reproduz a estimativa
// de ≈ US$ 41/1.000 sessões apresentada antes; ajuste com --evals-per-session.
export const MEASURED = Object.freeze({ basePerEval: 0.000273, candPerEval: 0.001423, escalationRate: 39 / 135, evalsPerSession: 36 })

export function dryRun({ items = 33, reps = 3, keyCostPerItem = 0.0006, evalsPerSession = MEASURED.evalsPerSession } = {}) {
  const measurement = items * reps * (MEASURED.basePerEval + MEASURED.candPerEval) + items * keyCostPerItem
  const incPer1000 = (MEASURED.candPerEval - MEASURED.basePerEval) * evalsPerSession * 1000
  return {
    measurementUSD: Number(measurement.toFixed(3)),
    incrementalUSDper1000Sessions: Number(incPer1000.toFixed(2)),
    assumptions: { items, reps, keyCostPerItem, evalsPerSession, ...MEASURED },
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const flag = (k, d) => {
    const a = args.find((x) => x.startsWith(`--${k}=`))
    return a ? a.split("=")[1] : d
  }
  if (args.includes("--dry-run")) {
    console.log(JSON.stringify(dryRun({ evalsPerSession: Number(flag("evals-per-session", MEASURED.evalsPerSession)) }), null, 2))
  } else {
    const [bf, cf] = args.filter((a) => !a.startsWith("--"))
    if (!bf || !cf) {
      console.error("uso: evaluator-compare.mjs --dry-run | base.json cand.json [--base-key=K] [--cand-key=K] [--budget=41]")
      process.exit(2)
    }
    const pick = (file, key) => {
      const j = JSON.parse(readFileSync(file, "utf8"))
      if (key) return j[key]
      const ks = Object.keys(j).filter((k) => k !== "keys")
      return j[ks[0]]
    }
    const out = decide(pick(bf, flag("base-key")), pick(cf, flag("cand-key")), {
      budgetPer1000Sessions: Number(flag("budget", 41)),
      evalsPerSession: Number(flag("evals-per-session", MEASURED.evalsPerSession)),
    })
    console.log(JSON.stringify(out, null, 2))
    process.exit(out.recommend ? 0 : 1)
  }
}
