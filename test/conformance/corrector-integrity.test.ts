// CORRETORES × CONSTITUIÇÃO — regra 1 (nunca inventar citação) aplicada à
// citação da redação do aluno, e soma/nível do servidor. Os dois lados:
// citação verdadeira fica; citação que o aluno não escreveu sai.
import { describe, it, expect } from "vitest"
import { verifyCorrectionQuotes } from "@/lib/skill/corrector-integrity"
import { normalizeEnemAnalysis } from "@/lib/enem-rubric"

const ESSAY =
  "A educação no Brasil enfrenta desafios históricos. Segundo o IBGE, milhões de jovens abandonam a escola antes de concluir o ensino médio. Portanto, cabe ao Ministério da Educação ampliar programas de permanência estudantil."

describe("citação da redação conferida contra o texto real", () => {
  it("trecho que está na redação fica; trecho inventado sai e é sinalizado", () => {
    const { items, report } = verifyCorrectionQuotes(
      [
        { id: "c2", feedback: 'Bom uso de dado em "milhões de jovens abandonam a escola antes de concluir".', justification: "ok" },
        { id: "c3", feedback: "ok", justification: 'O trecho "a juventude brasileira está completamente perdida hoje" quebra a progressão.' },
      ],
      ESSAY,
    )
    expect(items[0].feedback).toContain("milhões de jovens abandonam a escola antes de concluir")
    expect(items[1].justification).not.toContain("juventude brasileira está completamente perdida")
    expect(items[1].justification).toContain("não está na sua redação")
    expect(report).toEqual({ quotesVerified: true, removedQuotes: 1 })
  })

  it("sugestões e reescrita não são citação — ficam intactas", () => {
    const { items } = verifyCorrectionQuotes(
      [{ id: "c5", feedback: "ok", justification: "ok", suggestions: ['Use "Dessa forma, o governo federal deve…"'] }],
      ESSAY,
    )
    expect(items[0].suggestions).toEqual(['Use "Dessa forma, o governo federal deve…"'])
  })

  it("redação só em imagem: não finge que conferiu", () => {
    const r = verifyCorrectionQuotes([{ id: "c1", feedback: 'Em "qualquer coisa inventada aqui no texto" há erro.' }], "")
    expect(r.report.quotesVerified).toBe(false)
    expect(r.items[0].feedback).toContain("qualquer coisa inventada")
  })
})

describe("nota do ENEM é do servidor, não do modelo", () => {
  it("pontuação fora da escala é ajustada e a soma recalculada; fuga do tema zera", () => {
    const comp = (id: string, p: number) => ({ id, pointsAwarded: p, level: 9, feedback: "", justification: "", suggestions: [] })
    const a = normalizeEnemAnalysis({
      totalScore: 1000,
      fleeingTheme: false,
      violatesHumanRights: false,
      competencies: [comp("c1", 190), comp("c2", 200), comp("c3", 130), comp("c4", 160), comp("c5", 999)],
    } as never)
    const pts = a.competencies.map((c: { pointsAwarded: number }) => c.pointsAwarded)
    expect(pts.every((p: number) => p % 40 === 0 && p >= 0 && p <= 200)).toBe(true)
    expect(a.totalScore).toBe(pts.reduce((x: number, y: number) => x + y, 0))
    expect(a.totalScore).not.toBe(1000)
    const z = normalizeEnemAnalysis({ totalScore: 900, fleeingTheme: true, violatesHumanRights: false, competencies: [comp("c1", 200)] } as never)
    expect(z.totalScore).toBe(0)
  })
})
