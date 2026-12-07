// CONFERÊNCIA NUMÉRICA — o avaliador não pode contradizer a própria solução.
//
// Medido no navegador e repetido em lote (dez/2026): "Se 5 maçãs custam
// R$ 10, quanto custam 8 maçãs?" → "16 reais, porque cada maçã custa 2" foi
// marcado ERRADO em 8 de 8 chamadas do gpt-4o-mini. Com a solução escrita
// antes do veredito, caiu para ~1 em 6, ainda com contradições como
// "16 está errado… totalizando 16". O servidor fecha o resto.
import { describe, it, expect } from "vitest"
import { reconcileNumeric, studentFinalNumber } from "@/lib/adaptive/answer-eval"

const v = (finalAnswer: string, verdict: string, n = 1) => ({
  kind: "answered",
  finalAnswer,
  items: Array.from({ length: n }, () => ({ verdict, errorType: "CALCULATION" as unknown })),
})

describe("studentFinalNumber", () => {
  it("resposta primeiro: o primeiro número", () => {
    expect(studentFinalNumber("16 reais, porque cada maçã custa 2")).toBe(16)
    expect(studentFinalNumber("R$ 16, cada uma sai 2")).toBe(16)
  })
  it("raciocínio primeiro: o último número", () => {
    expect(studentFinalNumber("cada maçã custa 2, então 8 custam 16")).toBe(16)
  })
  it("formatos brasileiros", () => {
    expect(studentFinalNumber("1.650,00")).toBe(1650)
    expect(studentFinalNumber("3/4")).toBe(0.75)
    expect(studentFinalNumber("2,5 litros")).toBe(2.5)
  })
  it("sem número: null", () => {
    expect(studentFinalNumber("não sei")).toBeNull()
  })
})

describe("reconcileNumeric", () => {
  it("o caso real: solução R$ 16, aluno 16, veredito 'incorrect' → correct", () => {
    const r = reconcileNumeric(v("R$ 16", "incorrect"), "16 reais, porque cada maçã custa 2")
    expect(r.items[0].verdict).toBe("correct")
    expect(r.items[0].errorType).toBeNull()
  })
  it("número diferente: o veredito do avaliador fica", () => {
    expect(reconcileNumeric(v("R$ 16", "incorrect"), "20 reais").items[0].verdict).toBe("incorrect")
    // começa pela resposta errada; o 16 depois não conta
    expect(reconcileNumeric(v("R$ 16", "incorrect"), "20, porque 8 x 2 = 16").items[0].verdict).toBe("incorrect")
  })
  it("o servidor nunca REBAIXA: correct com número diferente continua correct", () => {
    expect(reconcileNumeric(v("16", "correct"), "20").items[0].verdict).toBe("correct")
  })
  it("parcial não é mexido (pode faltar uma justificativa pedida)", () => {
    expect(reconcileNumeric(v("16", "partial"), "16").items[0].verdict).toBe("partial")
  })
  it("simulado (várias questões) e resposta final não numérica ficam com o avaliador", () => {
    expect(reconcileNumeric(v("16", "incorrect", 3), "16").items.every((i) => i.verdict === "incorrect")).toBe(true)
    expect(reconcileNumeric(v("metáfora", "incorrect"), "metáfora").items[0].verdict).toBe("incorrect")
    expect(reconcileNumeric(v("entre 10 e 20", "incorrect"), "10").items[0].verdict).toBe("incorrect")
  })
})
