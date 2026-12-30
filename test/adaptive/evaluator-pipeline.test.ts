// AVALIAÇÃO EM CAMADAS — roteamento, conferência do veredito e inconclusivo.
// Modelos mockados: o que se testa aqui é a DECISÃO do servidor.
import { describe, it, expect, vi, beforeEach } from "vitest"

type Raw = {
  solution: string
  finalAnswer: string
  kind: "answered" | "not_an_answer"
  items: Array<{ comparison: string; wrongPart?: string; missingPart?: string; skillIndex: number | null; verdict: string; errorType: string | null }>
  needsClarification: boolean
  clarifyingQuestion: string
}
const queues: Record<string, Raw[]> = {}
const seen: string[] = []
vi.mock("ai", async (orig) => {
  const real = await orig<typeof import("ai")>()
  return {
    ...real,
    generateObject: vi.fn(async (opts: { model: { id: string } }) => {
      seen.push(opts.model.id)
      const next = queues[opts.model.id]?.shift()
      if (!next) throw new Error("sem resposta mockada")
      return { object: next, usage: { inputTokens: 1000, outputTokens: 100 } }
    }),
  }
})

const { assessAnswer, contradictions, figureLabels, judgeSaysLiteral, needsInterpretation, noAttemptVerdict } = await import(
  "@/lib/adaptive/evaluator"
)
const { modelConfig, parseModelSpec, providerOptionsFor } = await import("@/lib/adaptive/evaluator-config")

const weak = { model: { id: "weak" } as never, label: "weak" }
const strong = { model: { id: "strong" } as never, label: "strong" }
const raw = (verdict: string, finalAnswer: string, extra: Partial<Raw> = {}, parts: { wrongPart?: string; missingPart?: string } = {}): Raw => ({
  solution: "s",
  finalAnswer,
  kind: "answered",
  items: [{ comparison: "c", wrongPart: parts.wrongPart ?? "", missingPart: parts.missingPart ?? "", skillIndex: null, verdict, errorType: verdict === "correct" ? null : "CONCEPTUAL" }],
  needsClarification: false,
  clarifyingQuestion: "",
  ...extra,
})

beforeEach(() => {
  for (const k of Object.keys(queues)) delete queues[k]
  seen.length = 0
})

const FIG = "> Ela fechou a porta e foi dormir cedo.\n\nNo trecho acima, que recurso de linguagem aparece? Justifique."

describe("roteamento", () => {
  it("'não sei' é decidido sem modelo", async () => {
    const a = await assessAnswer({ question: "Resolva 2x = 4.", answer: "não sei", models: { primary: weak, escalation: strong } })
    expect(a.route).toBe("deterministic")
    expect(a.calls).toBe(0)
    expect(a.verdict?.items[0]).toMatchObject({ verdict: "incorrect", errorType: null })
  })

  it("'não sei' num simulado com várias questões vai ao modelo (itens separados)", () => {
    expect(noAttemptVerdict("**Questão 1** ...\n**Questão 2** ...", "não sei")).toBeNull()
  })

  it("interpretação de trecho vai DIRETO ao avaliador mais capaz — uma chamada, sem avaliação dupla", async () => {
    queues.strong = [raw("incorrect", "nenhuma figura: frase literal")]
    const a = await assessAnswer({ question: FIG, answer: "metáfora, porque compara sem como", models: { primary: weak, escalation: strong } })
    expect(seen).toEqual(["strong"])
    expect(a.route).toBe("direct-escalation")
    expect(a.status).toBe("decided")
    expect(a.verdict?.items[0].verdict).toBe("incorrect")
  })

  it("pergunta objetiva coerente: só o avaliador rápido", async () => {
    queues.weak = [raw("correct", "x = 5")]
    const a = await assessAnswer({ question: "Resolva: 3x + 5 = 20.", answer: "x = 5", models: { primary: weak, escalation: strong } })
    expect(seen).toEqual(["weak"])
    expect(a.route).toBe("primary")
  })

  it("rápido diz 'correct' com número diferente da própria solução → escala", async () => {
    queues.weak = [raw("correct", "x = 5")]
    queues.strong = [raw("incorrect", "x = 5")]
    const a = await assessAnswer({ question: "Resolva: 3x + 5 = 20.", answer: "x = 25/3", models: { primary: weak, escalation: strong } })
    expect(seen).toEqual(["weak", "strong"])
    expect(a.reasons).toContain("numero_diferente_julgado_certo")
    expect(a.verdict?.items[0].verdict).toBe("incorrect")
  })

  it("veredito parcial do rápido (com lacuna conferível) → confirmado pelo mais capaz", async () => {
    queues.weak = [raw("partial", "", {}, { wrongPart: "só pela água" })]
    queues.strong = [raw("correct", "")]
    const a = await assessAnswer({ question: "O que é erosão?", answer: "desgaste do solo só pela água", models: { primary: weak, escalation: strong } })
    expect(seen).toEqual(["weak", "strong"])
    expect(a.route).toBe("escalated")
    expect(a.verdict?.items[0].verdict).toBe("correct")
  })

  // Regra 24 (medido com modelo real, 28/12): partial sem lacuna conferível
  // era evidência negativa para resposta certa dita com outras palavras.
  it("parcial SEM lacuna conferível (nada errado na resposta, nada pedido faltando) → correct, sem escalar", async () => {
    queues.weak = [raw("partial", "", {}, { missingPart: "falta a justificativa" })]
    const a = await assessAnswer({
      question: "Explique o que é densidade.",
      answer: "é o tanto de matéria que cabe num espaço, tipo massa por volume",
      models: { primary: weak, escalation: strong },
    })
    expect(seen).toEqual(["weak"])
    expect(a.verdict?.items[0].verdict).toBe("correct")
  })

  it("controle: parcial com pedido da pergunta realmente não atendido continua parcial (sem avaliador caro)", async () => {
    queues.weak = [raw("partial", "", {}, { missingPart: "diga se foi aprovado" })]
    const a = await assessAnswer({
      question: "As notas foram 6, 8 e 10. Calcule a média e diga se foi aprovado (média 7).",
      answer: "a média é 8",
      models: { primary: weak, escalation: null },
    })
    expect(a.verdict?.items[0].verdict).toBe("partial")
    expect(a.verdict?.items[0].missingPart).toBe("diga se foi aprovado")
  })

  it("controle: parcial por imprecisão copiada da resposta continua parcial", async () => {
    queues.weak = [raw("partial", "", {}, { wrongPart: "mais leve" })]
    const a = await assessAnswer({ question: "Explique por que o gelo flutua na água.", answer: "porque o gelo é mais leve", models: { primary: weak, escalation: null } })
    expect(a.verdict?.items[0].verdict).toBe("partial")
  })

  it("contestação vai ao mais capaz mesmo em pergunta objetiva", async () => {
    queues.strong = [raw("correct", "R$ 16")]
    const a = await assessAnswer({
      question: "5 maçãs custam R$ 10. Quanto custam 8?",
      answer: "16 reais",
      contest: { argument: "mas 16 tá certo", previous: "item 1: incorrect" },
      models: { primary: weak, escalation: strong },
    })
    expect(seen).toEqual(["strong"])
    expect(a.verdict?.items[0].verdict).toBe("correct")
  })

  it("sem avaliador mais capaz: comportamento anterior (rápido + conferência numérica que promove)", async () => {
    queues.weak = [raw("incorrect", "R$ 16")]
    const a = await assessAnswer({ question: "5 maçãs custam R$ 10. Quanto custam 8?", answer: "16 reais", models: { primary: weak, escalation: null } })
    expect(a.route).toBe("primary")
    expect(a.verdict?.items[0].verdict).toBe("correct")
  })
})

describe("inconclusivo — nenhuma evidência definitiva", () => {
  it("o mais capaz se contradiz (literal julgado certo) → inconclusivo com pergunta específica", async () => {
    queues.strong = [raw("correct", "nenhuma figura, a frase é literal")]
    const a = await assessAnswer({ question: FIG, answer: "metáfora", models: { primary: weak, escalation: strong } })
    expect(a.status).toBe("inconclusive")
    expect(a.reasons).toContain("final:trecho_literal_julgado_certo")
    expect(a.clarification).toMatch(/qual palavra ou expressão do trecho/i)
  })

  it("resposta ambígua: usa a pergunta de esclarecimento do avaliador", async () => {
    queues.strong = [
      raw(
        "partial",
        "personificação",
        { needsClarification: true, clarifyingQuestion: "Você citou metáfora e personificação: qual das duas é a do trecho?" },
        { wrongPart: "metáfora ou personificação" },
      ),
    ]
    const a = await assessAnswer({ question: FIG, answer: "metáfora ou personificação", models: { primary: weak, escalation: strong } })
    expect(a.status).toBe("inconclusive")
    expect(a.clarification).toBe("Você citou metáfora e personificação: qual das duas é a do trecho?")
  })

  it("os dois avaliadores falham → sem veredito (nada é gravado)", async () => {
    const a = await assessAnswer({ question: "Resolva 2x = 4.", answer: "2", models: { primary: weak, escalation: strong } })
    expect(a.verdict).toBeNull()
    expect(a.route).toBe("failed")
  })
})

describe("conferência — o detector pega os dois lados", () => {
  const v = (verdict: string, finalAnswer: string) => ({
    solution: "",
    finalAnswer,
    kind: "answered" as const,
    items: [{ comparison: "", skillIndex: null, verdict: verdict as "correct", errorType: null }],
    needsClarification: false,
    clarifyingQuestion: "",
  })
  it("rótulos com sinônimos e 'comparação implícita' = metáfora", () => {
    expect(figureLabels("prosopopeia, o vento canta")).toEqual(["personificação"])
    expect(figureLabels("é metáfora, uma comparação implícita")).toEqual(["metáfora"])
    expect(figureLabels("símile")).toEqual(["comparação"])
  })
  it("literal", () => {
    expect(judgeSaysLiteral("Nenhuma figura; a frase é literal.")).toBe(true)
    expect(judgeSaysLiteral("metáfora")).toBe(false)
  })
  it("positivo: veredito coerente não é contradição", () => {
    expect(contradictions(v("correct", "personificação"), FIG, "personificação, a lua espia")).toEqual([])
    expect(contradictions(v("incorrect", "metáfora"), FIG, "comparação")).toEqual([])
    expect(contradictions(v("correct", "x = 9"), "Resolva", "9")).toEqual([])
  })
  it("negativo: veredito contra a própria solução é contradição", () => {
    expect(contradictions(v("correct", "metáfora"), FIG, "comparação, por causa do como")).toContain("rotulo_diferente_julgado_certo")
    expect(contradictions(v("incorrect", "personificação"), FIG, "personificação")).toContain("rotulo_igual_julgado_errado")
    expect(contradictions(v("correct", "x = 9"), "Resolva", "x = 2")).toContain("numero_diferente_julgado_certo")
    expect(contradictions(v("incorrect", "R$ 16"), "Quanto", "16 reais")).toContain("numero_igual_julgado_errado")
  })
  it("interpretação detectada pelo servidor", () => {
    expect(needsInterpretation(FIG)).toBe(true)
    expect(needsInterpretation("Que crítica o texto faz?")).toBe(true)
    expect(needsInterpretation("Resolva: 2x = 4.")).toBe(false)
  })
})

describe("config dos modelos — servidor decide; produção exige aprovação explícita", () => {
  it("padrões", () => {
    const c = modelConfig({})
    expect(c.main.id).toBe("gpt-4o-mini")
    expect(c.evaluator.id).toBe("gpt-4o-mini")
    expect(c.escalation).not.toBeNull()
    expect(c.escalationSource).toBe("default")
  })
  it("produção sem a variável: avaliador mais capaz DESLIGADO (custo novo aguarda aprovação)", () => {
    const c = modelConfig({ VERCEL_ENV: "production" })
    expect(c.escalation).toBeNull()
    expect(c.escalationSource).toBe("production-awaiting-approval")
  })
  it("produção com a variável: liga", () => {
    const c = modelConfig({ VERCEL_ENV: "production", ATENIS_EVAL_ESCALATION_MODEL: "gpt-4.1" })
    expect(c.escalation?.id).toBe("gpt-4.1")
  })
  it("'off' desliga; valor inválido não quebra", () => {
    expect(modelConfig({ ATENIS_EVAL_ESCALATION_MODEL: "off" }).escalation).toBeNull()
    expect(modelConfig({ ATENIS_MAIN_MODEL: "rm -rf /" }).main.id).toBe("gpt-4o-mini")
  })
  it("esforço de raciocínio só para modelos que raciocinam", () => {
    expect(providerOptionsFor(parseModelSpec("gpt-5.4-mini:none"))).toEqual({ openai: { reasoningEffort: "none" } })
    expect(providerOptionsFor(parseModelSpec("gpt-4.1"))).toEqual({})
  })
})

// ─── GABARITO CEGO (resolvido sem ver a resposta do aluno) ────────────────
const key = (finalAnswer: string, extra: { requirements?: string[]; notEnough?: string } = {}) => ({
  items: [{ solution: "s", finalAnswer, requirements: extra.requirements ?? ["r"], notEnough: extra.notEnough ?? "" }],
})

describe("gabarito cego", () => {
  it("aceite que diverge do gabarito literal → contradição; rejeição com rótulo em negação → nenhuma", () => {
    const k = key("nenhuma figura (sentido literal)")
    const aceita = raw("correct", "personificação")
    expect(contradictions(aceita as never, FIG, "personificação, a chuva age", k)).toContain("avaliador_diverge_do_gabarito")
    // Controle positivo: o avaliador REJEITOU e citou o rótulo só para negar.
    const rejeita = raw("incorrect", "não há personificação; a frase é literal")
    expect(contradictions(rejeita as never, FIG, "personificação, a chuva age", k)).toEqual([])
  })

  it("número do aluno = gabarito e avaliador rápido julgou errado → contradição", () => {
    expect(contradictions(raw("incorrect", "x = 6") as never, "Resolva 4x - 6 = 18.", "x = 5", key("x = 5"))).toContain(
      "numero_igual_julgado_errado",
    )
  })

  it("pergunta de várias partes aceita pelo rápido → confirma no mais capaz", async () => {
    queues.weak = [raw("correct", "sólido, líquido e gasoso")]
    queues.strong = [raw("partial", "sólido, líquido e gasoso; exemplos", {}, { missingPart: "um exemplo de cada" })]
    const a = await assessAnswer({
      question: "Cite os três estados físicos e um exemplo de cada.",
      answer: "sólido, líquido e gasoso",
      models: { primary: weak, escalation: strong },
      answerKey: key("sólido (gelo), líquido (água), gasoso (vapor)", { requirements: ["citar os três", "exemplo de cada"] }),
    })
    expect(a.reasons).toContain("gabarito_multiparte")
    expect(seen).toEqual(["weak", "strong"])
    expect(a.verdict?.items[0].verdict).toBe("partial")
  })

  it("imprecisão conhecida que troca o conceito aceita pelo rápido → confirma no mais capaz", async () => {
    queues.weak = [raw("correct", "menos denso")]
    queues.strong = [raw("partial", "menos denso que a água", {}, { wrongPart: "mais leve" })]
    const a = await assessAnswer({
      question: "Por que o gelo flutua na água?",
      answer: "porque é mais leve",
      models: { primary: weak, escalation: strong },
      answerKey: key("menos denso que a água líquida", { notEnough: "porque é mais leve" }),
    })
    expect(a.reasons).toContain("imprecisao_conhecida")
    expect(a.verdict?.items[0].verdict).toBe("partial")
  })

  it("controle: pergunta de uma parte, sem imprecisão conhecida, aceita → uma chamada só", async () => {
    queues.weak = [raw("correct", "x = 5")]
    const a = await assessAnswer({
      question: "Resolva: 3x = 15.",
      answer: "x = 5",
      models: { primary: weak, escalation: strong },
      answerKey: key("x = 5"),
    })
    expect(seen).toEqual(["weak"])
    expect(a.route).toBe("primary")
  })
})

describe("pergunta de várias partes com resposta curta", () => {
  const k2 = { items: [{ solution: "s", finalAnswer: "média 8; aprovado", requirements: ["calcular a média", "dizer se foi aprovado"], notEnough: "" }] }
  it("'8' aceito como completo → inconclusivo e pergunta a parte que faltou", async () => {
    queues.weak = [raw("correct", "8")]
    queues.strong = [raw("correct", "média 8; aprovado")]
    const a = await assessAnswer({ question: "Qual a média de 6, 8 e 10 e o aluno foi aprovado (média 7)?", answer: "8", models: { primary: weak, escalation: strong }, answerKey: k2 })
    expect(a.status).toBe("inconclusive")
    expect(a.clarification).toContain("dizer se foi aprovado")
  })
  it("controle: resposta que cobre as duas partes → decidido", async () => {
    queues.weak = [raw("correct", "média 8; aprovado")]
    queues.strong = [raw("correct", "média 8; aprovado")]
    const a = await assessAnswer({ question: "Qual a média de 6, 8 e 10 e o aluno foi aprovado (média 7)?", answer: "a média é 8, então foi aprovado", models: { primary: weak, escalation: strong }, answerKey: k2 })
    expect(a.status).toBe("decided")
    expect(a.verdict?.items[0].verdict).toBe("correct")
  })
})
