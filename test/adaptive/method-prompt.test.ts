// test/adaptive/method-prompt.test.ts
//
// Travas das regras do Método no prompt REALMENTE COMPOSTO.
//
// A versão anterior destes testes fazia grep em TEACHING_METHODS_PROMPT —
// uma constante que nem entrava mais no request. Provava que um arquivo
// continha uma frase, não que o aluno recebia aquele comportamento. Agora os
// testes montam o prompt pela mesma função que a rota usa e verificam o que
// sai, inclusive o que NÃO pode sair em cada fase.

import { describe, it, expect } from "vitest"
import { composeSystemPrompt } from "../../lib/adaptive/prompt-compose"
import { derivePhase } from "../../lib/adaptive/pedagogical-phase"
import { summarize } from "../../lib/adaptive/knowledge-state"
import { languageDirectivePrompt } from "../../lib/adaptive/response-language"
import type { MasteryRow } from "../../lib/adaptive/recommendation"

const GRADE = "## CONTEXTO DO ALUNO\nSérie: 11º ano."

const row = (topic: string, box: number, seen = 4): MasteryRow => ({
  subject: "Português",
  topic,
  box,
  times_seen: seen,
  times_correct: box >= 4 ? seen : 1,
  last_seen: new Date().toISOString(),
  next_review: null,
})

function build(opts: {
  objective?: string | null
  mastery?: MasteryRow[]
  hasMaterial?: boolean
  materialSummary?: string | null
  materialAnalyzed?: boolean
  confused?: boolean
  language?: "pt" | "en" | "es" | null
}) {
  const mastery = opts.mastery ?? []
  const decision = derivePhase({
    objective: opts.objective ?? "figuras de linguagem no livro",
    matchedMastery: mastery,
    hasMaterial: opts.hasMaterial,
    materialAnalyzed: opts.hasMaterial ? (opts.materialAnalyzed ?? true) : undefined,
    studentConfused: opts.confused,
  })
  return {
    decision,
    prompt: composeSystemPrompt({
      gradeContext: GRADE,
      decision,
      knowledge: summarize(mastery),
      hasMaterial: opts.hasMaterial ?? false,
      materialSummary: opts.materialSummary ?? null,
      objective: opts.objective ?? "figuras de linguagem no livro",
      languageDirective: opts.language ? languageDirectivePrompt(opts.language) : null,
    }),
  }
}

describe("regras duras do produto sobrevivem à compactação", () => {
  const { prompt } = build({})

  it("escopo 6º–12º continua sendo regra dura", () => {
    expect(prompt).toMatch(/6º ao 12º ano/)
    expect(prompt).toMatch(/recuse/i)
  })

  it("não rotular prova como ENEM/Fuvest/AP por conta própria", () => {
    expect(prompt).toMatch(/NUNCA chame algo de "Simulado ENEM"/)
    expect(prompt).toMatch(/aluno escreveu literalmente o nome do exame/)
  })

  it("não inventar fonte nem citação", () => {
    expect(prompt).toMatch(/Não invente fato, fórmula, data, nome ou citação/)
    expect(prompt).toMatch(/BNCC/)
  })

  it("não pede série, material já anexado nem objetivo de novo", () => {
    expect(prompt).toMatch(/Não peça o que já tem/)
    expect(prompt).toMatch(/série \(está no perfil\)/)
  })

  it("não exige data e não vira cronograma", () => {
    expect(prompt).toMatch(/Não exija data de prova/)
    expect(prompt).toMatch(/nada de "dia 1"/)
  })

  it("diagnóstica é tarefa, não autorrelato", () => {
    expect(prompt).toMatch(/DIAGNÓSTICA É TAREFA, NÃO AUTORRELATO/)
    expect(prompt).toMatch(/nunca "o que você já sabe\?"/)
  })

  it("mensagem do aluno vence o sidebar", () => {
    expect(prompt).toMatch(/MENSAGEM DO ALUNO > SIDEBAR/)
  })

  it("o objetivo delimita o escopo e não generaliza", () => {
    expect(prompt).toMatch(/Não suba para a disciplina inteira/)
  })
})

describe("o prompt só carrega a fase atual", () => {
  it("DIAGNÓSTICO não recebe instruções de simulado", () => {
    const { prompt, decision } = build({})
    expect(decision.phase).toBe("diagnostic")
    expect(prompt).toMatch(/FASE: DIAGNÓSTICO/)
    expect(prompt).not.toMatch(/FASE: SIMULADO/)
    expect(prompt).not.toMatch(/estilo do material/)
  })

  it("ENSINO + PRÁTICA não recebe instruções de diagnóstico", () => {
    const { prompt, decision } = build({ mastery: [row("metáfora", 1)] })
    expect(decision.phase).toBe("teach_practice")
    expect(prompt).toMatch(/FASE: ENSINO \+ PRÁTICA/)
    expect(prompt).not.toMatch(/FASE: DIAGNÓSTICO/)
  })

  it("SIMULADO não recebe instruções de descoberta", () => {
    const { prompt, decision } = build({
      mastery: [row("metáfora", 5), row("anáfora", 5), row("hipérbole", 5)],
    })
    expect(decision.phase).toBe("simulation")
    expect(prompt).toMatch(/FASE: SIMULADO/)
    expect(prompt).not.toMatch(/FASE: DESCOBERTA/)
  })

  it("regras de fonte só entram quando há material", () => {
    expect(build({ hasMaterial: false }).prompt).not.toMatch(/MATERIAL DO ALUNO É A FONTE/)
    expect(build({ hasMaterial: true }).prompt).toMatch(/MATERIAL DO ALUNO É A FONTE/)
  })
})

describe("tamanho do prompt", () => {
  it("o prompt da fase cabe numa fração do anterior (~53k chars)", () => {
    const { prompt } = build({ hasMaterial: true, materialSummary: "Cobre figuras de linguagem." })
    // O anterior tinha ~53.600 chars em TODO request.
    expect(prompt.length).toBeLessThan(14_000)
  })

  it("mesmo com todas as camadas opcionais segue bem abaixo do anterior", () => {
    const decision = derivePhase({
      objective: "figuras de linguagem no livro",
      matchedMastery: [row("metáfora", 1)],
    })
    const prompt = composeSystemPrompt({
      gradeContext: GRADE,
      decision,
      knowledge: summarize([row("metáfora", 1), row("anáfora", 4)]),
      hasMaterial: true,
      materialSummary: "Cobre figuras de linguagem em A Cabeça do Santo.",
      objective: "figuras de linguagem no livro",
      extras: ["## MATÉRIA\nPortuguês.", "## PREP\nENEM."],
      languageDirective: languageDirectivePrompt("pt"),
    })
    expect(prompt.length).toBeLessThan(16_000)
  })
})

describe("estado do aluno entra no prompt", () => {
  it("lacuna e domínio aparecem, e o dominado é marcado como 'não reensine'", () => {
    const { prompt } = build({ mastery: [row("metáfora", 1), row("anáfora", 5)] })
    expect(prompt).toMatch(/LACUNAS: metáfora/)
    expect(prompt).toMatch(/DOMINADO \(não reensine\): anáfora/)
  })

  it("sem evidência, nenhum estado é afirmado", () => {
    const { prompt } = build({ mastery: [] })
    expect(prompt).not.toMatch(/ESTADO DO ALUNO/)
  })
})

describe("idioma é a última camada", () => {
  for (const lang of ["pt", "en", "es"] as const) {
    it(`${lang} entra depois da fase`, () => {
      const { prompt } = build({ language: lang })
      const iFase = prompt.indexOf("## FASE PEDAGÓGICA")
      const iIdioma = prompt.indexOf("## IDIOMA DA RESPOSTA")
      expect(iFase).toBeGreaterThan(-1)
      expect(iIdioma).toBeGreaterThan(iFase)
    })
  }
})
