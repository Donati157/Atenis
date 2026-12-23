// O critério pré-registrado da comparação de avaliadores decide nos DOIS
// sentidos: aprova quando há benefício real dentro do orçamento e reprova
// quando o custo extra não compra nada (ou piora a segurança).
import { describe, it, expect } from "vitest"
// @ts-expect-error — módulo .mjs sem tipos
import { decide, dryRun, CRITERIA } from "../../scripts/live/evaluator-compare.mjs"

const base = { accuracy: "80/99", criticalFP: 3, fnHard: 6, errors: 0, inconclusive: 1, p90ms: 2400, costPerEvalUSD: 0.000273 }
const opts = { budgetPer1000Sessions: 41, evalsPerSession: 36 }

describe("comparação de avaliadores — critério pré-registrado", () => {
  it("aprova benefício real (menos dano ao aluno) dentro do orçamento", () => {
    const cand = { ...base, accuracy: "90/99", criticalFP: 2, fnHard: 2, p90ms: 5200, costPerEvalUSD: 0.001423 }
    const r = decide(base, cand, { ...opts, budgetPer1000Sessions: 45 })
    expect(r.recommend).toBe(true)
    expect(r.metrics.harm.reduction).toBe(5)
    expect(r.metrics.incrementalUSDper1000Sessions).toBeCloseTo(41.4, 0)
    // Fronteira: o orçamento é teto — US$ 41,40 não cabe em US$ 41,00.
    expect(decide(base, cand, opts).checks.C5_custo).toBe(false)
  })

  it("reprova quando o custo extra não reduz dano", () => {
    const cand = { ...base, accuracy: "81/99", criticalFP: 3, fnHard: 5, costPerEvalUSD: 0.001423 }
    expect(decide(base, cand, { ...opts, budgetPer1000Sessions: 100 }).checks.C2_beneficio).toBe(false)
  })

  it("reprova se falsos positivos críticos aumentam, mesmo com mais acurácia", () => {
    const cand = { ...base, accuracy: "92/99", criticalFP: 4, fnHard: 0, costPerEvalUSD: 0.0005 }
    const r = decide(base, cand, opts)
    expect(r.checks.C1_seguranca).toBe(false)
    expect(r.recommend).toBe(false)
  })

  it("reprova acima do orçamento e com latência alta", () => {
    const cand = { ...base, criticalFP: 0, fnHard: 1, p90ms: 9000, costPerEvalUSD: 0.003 }
    const r = decide(base, cand, opts)
    expect(r.checks.C5_custo).toBe(false)
    expect(r.checks.C4_latencia).toBe(false)
  })

  it("dry-run não chama modelo e reproduz a estimativa apresentada", () => {
    const d = dryRun()
    expect(d.incrementalUSDper1000Sessions).toBeCloseTo(41.4, 0)
    expect(d.measurementUSD).toBeLessThan(1)
    expect(Object.isFrozen(CRITERIA)).toBe(true)
  })
})
