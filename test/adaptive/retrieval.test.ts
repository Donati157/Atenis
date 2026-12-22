// RECUPERAÇÃO ATIVA (princípio 15): transcrever a explicação não é evidência.
import { describe, it, expect } from "vitest"
import { copiedFraction, copiesExplanation, retrievalRetry } from "@/lib/adaptive/turn-engine"

const EXPL = `A personificação acontece quando o texto atribui características humanas, como sentimentos e ações, a seres que não são humanos.

> A lua, curiosa, espiava pela janela do quarto.

Aqui a lua é curiosa e espia, que são comportamentos de gente.

**Sua vez:** no trecho "As árvores dançavam com o vento forte", que recurso aparece? Justifique.`

describe("copiesExplanation", () => {
  it("negativo (cópia): repete a definição da explicação → detectado", () => {
    const a = "é personificação porque o texto atribui características humanas, como sentimentos e ações, a seres que não são humanos"
    expect(copiedFraction(a, EXPL)).toBeGreaterThanOrEqual(0.6)
    expect(copiesExplanation(a, EXPL)).toBe(true)
  })
  it("positivo (recuperação): mesma ideia com palavras próprias → não é cópia", () => {
    const a = "personificação, porque árvore não dança de verdade, quem dança é gente, então deram uma ação humana pra elas"
    expect(copiesExplanation(a, EXPL)).toBe(false)
  })
  it("repetir o TRECHO citado não conta como cópia da aula", () => {
    const a = "no trecho a lua curiosa espiava pela janela do quarto e isso mostra que ela age como pessoa de verdade aqui"
    expect(copiesExplanation(a, EXPL)).toBe(false)
  })
  it("resposta curta nunca é tratada como cópia", () => {
    expect(copiesExplanation("personificação", EXPL)).toBe(false)
  })
  it("pedido de nova tentativa sem consultar", () => {
    expect(retrievalRetry(null)).toMatch(/sem voltar à explicação/i)
  })
})
