// REGRA 24 — "parcial" só com lacuna que o servidor confere (e regra 6: o
// trecho do erro é literal da resposta). Os casos de "promove" vêm da
// medição com modelo real de 28/12/2026; os de "mantém" são os controles.
import { describe, it, expect } from "vitest"
import { demandCount, groundItem, groundedMissingPart, groundedWrongPart } from "@/lib/adaptive/answer-eval"

const item = (verdict: "correct" | "partial" | "incorrect", wrongPart = "", missingPart = "") => ({
  comparison: "c",
  wrongPart,
  missingPart,
  skillIndex: 0,
  verdict,
  errorType: verdict === "correct" ? null : ("CONCEPTUAL" as const),
})

describe("trecho errado (wrongPart) — literal da resposta", () => {
  it("aceita com diferenças de espaço, acento, aspas e × / x", () => {
    expect(groundedWrongPart("n = m x M = 36 x 18 = 648 mol", "36 × 18")).toBe("36 × 18")
    expect(groundedWrongPart("porque o gelo é mais leve", "«mais leve»")).toBe("«mais leve»")
    expect(groundedWrongPart("Porque o gelo e MAIS   leve", "é mais leve")).toBe("é mais leve")
  })
  it("recusa o que não está na resposta (o avaliador não pode atribuir ao aluno o que ele não disse)", () => {
    expect(groundedWrongPart("2x + 3 = 11, 2x = 11 + 3", "2x = 8")).toBe("")
    expect(groundedWrongPart("x = 4", "")).toBe("")
  })
})

describe("pedido não atendido (missingPart) — literal da pergunta", () => {
  const Q = "As notas foram 6, 8 e 10. Calcule a média e diga se foi aprovado (média 7)."
  it("aceita um pedido real da pergunta", () => {
    expect(groundedMissingPart(Q, "diga se foi aprovado")).toBe("diga se foi aprovado")
    expect(groundedMissingPart("O que o comportamento de Joana revela? Justifique com o texto.", "Justifique com o texto")).not.toBe("")
    expect(groundedMissingPart("Identifique a figura e justifique.", "justifique")).toBe("justifique")
  })
  it("aceita o pedido com outras palavras, se as palavras de conteúdo estão na pergunta (medido 30/12)", () => {
    expect(groundedMissingPart("Calcule a média e diga se ela foi aprovada (média mínima 7).", "dizer se foi aprovada")).toBe("dizer se foi aprovada")
    expect(groundedMissingPart("Cite dois estados físicos da matéria e dê um exemplo de cada.", "exemplos de cada estado")).not.toBe("")
  })
  it("recusa: fora da pergunta, a pergunta inteira, verbo genérico, ou o tema sozinho", () => {
    expect(groundedMissingPart("Explique o que é densidade.", "falta a justificativa")).toBe("")
    expect(groundedMissingPart("Explique o que é densidade.", "Explique o que é densidade")).toBe("")
    expect(groundedMissingPart("Explique o que é densidade.", "Explique")).toBe("")
    expect(groundedMissingPart("Explique o que é densidade.", "densidade")).toBe("")
    expect(groundedMissingPart("Explique com suas palavras o que é erosão.", "com suas palavras")).toBe("")
  })
})

describe("quantos pedidos a pergunta tem", () => {
  it("um pedido × vários", () => {
    expect(demandCount("Explique o que é densidade.")).toBe(1)
    expect(demandCount("Uma camiseta de R$ 50 teve aumento de 10%. Qual o novo preço?")).toBe(1)
    expect(demandCount("Explique por que o gelo flutua na água.")).toBe(1)
    expect(demandCount("As notas de Ana foram 6, 8 e 10. Calcule a média e diga se ela foi aprovada (média mínima 7).")).toBe(2)
    expect(demandCount("Cite dois estados físicos da matéria e dê um exemplo de cada.")).toBe(2)
    expect(demandCount("O que o comportamento de Joana revela? Justifique com o texto.")).toBe(2)
    expect(demandCount("Cite os três estados físicos e um exemplo de cada.")).toBe(2)
  })
  it("gabarito cego com várias exigências manda mais que a heurística", () => {
    expect(groundItem("Fale sobre os estados físicos.", "sólido e líquido", item("partial"), 2).verdict).toBe("partial")
    expect(groundItem("Fale sobre os estados físicos.", "sólido e líquido", item("partial"), 0).verdict).toBe("correct")
  })
})

describe("groundItem", () => {
  it("promove a correct o parcial sem lacuna conferível (medido: 'massa por volume' → parcial 6/6)", () => {
    const g = groundItem("Explique o que é densidade.", "é o tanto de matéria que cabe num espaço, tipo massa por volume", item("partial", "", "falta a justificativa"))
    expect(g.verdict).toBe("correct")
    expect(g.errorType).toBeNull()
    expect(g.grounding).toBe("partial_sem_lacuna")
  })
  it("promove '55 reais, porque 10% de 50 é 5' (medido: parcial)", () => {
    const g = groundItem("Uma camiseta de R$ 50 teve aumento de 10%. Qual o novo preço?", "55 reais, porque 10% de 50 é 5", item("partial"))
    expect(g.verdict).toBe("correct")
  })
  it("controle: avaliador apontou um trecho errado que não confere literalmente → continua parcial (sem exibir o trecho)", () => {
    const g = groundItem("Explique por que o gelo flutua na água.", "porque o gelo é mais leve", item("partial", "é mais leve que a água"))
    expect(g.verdict).toBe("partial")
    expect(g.wrongPart).toBe("")
  })
  it("controle: imprecisão copiada da resposta continua parcial", () => {
    expect(groundItem("Explique por que o gelo flutua na água.", "porque o gelo é mais leve", item("partial", "mais leve")).verdict).toBe("partial")
  })
  it("controle: pedido da pergunta não atendido continua parcial", () => {
    const g = groundItem("Calcule a média de 6, 8 e 10 e diga se foi aprovado.", "8", item("partial", "", "diga se foi aprovado"))
    expect(g.verdict).toBe("partial")
    expect(g.missingPart).toBe("diga se foi aprovado")
  })
  it("controle (medido 30/12): pergunta de VÁRIOS pedidos, parcial sem lacuna conferível, continua parcial — nunca domínio falso", () => {
    const Q = "As notas de Ana foram 6, 8 e 10. Calcule a média e diga se ela foi aprovada (média mínima 7)."
    expect(groundItem(Q, "a média é 8", item("partial")).verdict).toBe("partial")
    expect(groundItem(Q, "a média é 8", item("partial", "", "falou só da média")).verdict).toBe("partial")
  })
  it("nunca rebaixa nem promove 'incorrect': só limpa o trecho que não confere", () => {
    const g = groundItem("Resolva 2x + 3 = 11.", "x = 7", item("incorrect", "x = 5"))
    expect(g.verdict).toBe("incorrect")
    expect(g.wrongPart).toBe("")
    expect(groundItem("Resolva 2x + 3 = 11.", "x = 4", item("correct")).verdict).toBe("correct")
  })
})
