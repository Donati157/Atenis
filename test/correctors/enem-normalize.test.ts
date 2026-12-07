// A ARITMÉTICA DA CORREÇÃO ENEM É DO SERVIDOR.
//
// Medido (dez/2026, cenário real): o modelo devolveu totalScore=520 com
// competências 160+120+120+120+100 (soma 620; 100 não é nota do ENEM) e,
// em outra chamada, omitiu strengths/improvements do nível de cima — a
// rota respondia 500 e o aluno ficava sem correção.
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { normalizeEnemAnalysis, snapEnemPoints } from "@/lib/enem-rubric"

const comp = (id: string, pointsAwarded: number, extra: Record<string, unknown> = {}) => ({
  id, pointsAwarded, level: 0, feedback: "f", justification: "j", suggestions: [], ...extra,
})

describe("snapEnemPoints", () => {
  it("só 0/40/80/120/160/200; entre níveis, o de baixo", () => {
    expect([0, 40, 100, 159, 200, 260, -5, Number.NaN].map(snapEnemPoints)).toEqual([0, 40, 80, 120, 200, 200, 0, 0])
  })
})

describe("normalizeEnemAnalysis", () => {
  const raw = {
    totalScore: 520,
    fleeingTheme: false,
    violatesHumanRights: false,
    competencies: [
      comp("c1", 160, { strengths: ["Poucos erros"], improvements: ["Pontuação"] }),
      comp("c2", 120, { strengths: ["Tema claro", "poucos erros"] }),
      comp("c3", 120),
      comp("c4", 120),
      comp("c5", 100, { improvements: ["Detalhar o agente"] }),
    ],
    strengths: [] as string[],
    improvements: [] as string[],
  }

  it("total = soma das notas válidas; nível = nota/40", () => {
    const a = normalizeEnemAnalysis(raw)
    expect(a.competencies.map((c) => c.pointsAwarded)).toEqual([160, 120, 120, 120, 80])
    expect(a.competencies.map((c) => c.level)).toEqual([4, 3, 3, 3, 2])
    expect(a.totalScore).toBe(600)
  })

  it("visão geral ausente → reaproveita o que o modelo escreveu nas competências, sem repetir", () => {
    const a = normalizeEnemAnalysis(raw)
    expect(a.strengths).toEqual(["Poucos erros", "Tema claro"])
    expect(a.improvements).toEqual(["Pontuação", "Detalhar o agente"])
    expect(a.competencies.every((c) => !("strengths" in c))).toBe(true)
  })

  it("visão geral presente → é ela que vale", () => {
    expect(normalizeEnemAnalysis({ ...raw, strengths: ["Geral"] }).strengths).toEqual(["Geral"])
  })

  it("fuga ao tema zera tudo; direitos humanos zera só a C5", () => {
    expect(normalizeEnemAnalysis({ ...raw, fleeingTheme: true }).totalScore).toBe(0)
    const dh = normalizeEnemAnalysis({ ...raw, violatesHumanRights: true })
    expect(dh.competencies.find((c) => c.id === "c5")!.pointsAwarded).toBe(0)
    expect(dh.totalScore).toBe(520)
  })

  it("a rota usa a normalização e a saída ESTRITA (o modelo não pode omitir campos)", () => {
    const src = readFileSync("app/api/enem/analyze/route.ts", "utf8")
    expect(src).toMatch(/normalizeEnemAnalysis\(object\)/)
    expect(src).toMatch(/strictJsonSchema: true/)
  })
})

describe("AP e GCD: a soma também é do servidor", async () => {
  const { normalizeApAnalysis, apRubrics } = await import("@/lib/ap-rubric")
  const { normalizeGcdAnalysis, rubricCriteria } = await import("@/lib/gcd-rubric")

  it("AP: cada critério limitado ao máximo da rubrica; total = soma", () => {
    const rubric = apRubrics[0]
    const [c0] = rubric.criteria
    const a = normalizeApAnalysis(
      { totalScore: 99, criteria: [{ id: c0.id, pointsAwarded: c0.maxPoints + 5 }, { id: "desconhecido", pointsAwarded: -2 }] },
      rubric,
    )
    expect(a.criteria[0].pointsAwarded).toBe(c0.maxPoints)
    expect(a.criteria[1].pointsAwarded).toBe(0)
    expect(a.totalScore).toBe(c0.maxPoints)
  })

  it("GCD: cada critério limitado ao peso; overallScore = soma", () => {
    const [r0, r1] = rubricCriteria
    const a = normalizeGcdAnalysis({ overallScore: 7, criteria: [{ id: r0.id, score: r0.weight + 30 }, { id: r1.id, score: 10 }] })
    expect(a.criteria[0].score).toBe(r0.weight)
    expect(a.overallScore).toBe(r0.weight + 10)
  })

  it("as rotas usam a normalização e a saída ESTRITA, com esquema todo obrigatório", () => {
    for (const [f, fn] of [["app/api/ap/analyze/route.ts", /normalizeApAnalysis\(object, rubric\)/], ["app/api/gcd/analyze/route.ts", /normalizeGcdAnalysis\(object\)/], ["app/api/enem/analyze/route.ts", /normalizeEnemAnalysis/]] as const) {
      const src = readFileSync(f, "utf8")
      expect(src).toMatch(fn)
      expect(src).toMatch(/strictJsonSchema: true/)
      // strict da OpenAI rejeita campo opcional/padrão: o esquema tem de ser todo obrigatório
      expect(src.slice(src.indexOf("const analysisSchema"), src.indexOf("export async function POST"))).not.toMatch(/\.(optional|default|nullish)\(/)
    }
  })
})
