// Rótulo de EXIBIÇÃO do objetivo. O objetivo guardado continua a frase do
// aluno (identificador estável das evidências); a tela mostra o conteúdo.
// Medido no navegador: o histórico exibia "Tenho prova de química semana que
// vem sobre balanceamento de…".
import { describe, it, expect } from "vitest"
import { objectiveLabel } from "@/lib/adaptive/objective"

describe("objectiveLabel", () => {
  it.each([
    ["Tenho prova de química semana que vem sobre balanceamento de equações químicas.", "Química: balanceamento de equações químicas"],
    ["tenho prova de história amanhã sobre revolução francesa", "História: revolução francesa"],
    ["Tenho prova sobre função quadrática", "Função quadrática"],
    // medido no cenário real: o ponto final segurava o "na semana que vem"
    ["Tenho prova de função quadrática na semana que vem.", "Função quadrática"],
    ["Preciso aprender figuras de linguagem para minha prova.", "Figuras de linguagem"],
    ["quero estudar plano cartesiano", "Plano cartesiano"],
    ["Me ajuda a entender estequiometria", "Estequiometria"],
    ["Oi! Tenho prova de português na sexta-feira sobre crase", "Português: crase"],
  ])("%s → %s", (input, expected) => {
    expect(objectiveLabel(input)).toBe(expected)
  })

  it("frase sem moldura fica como está (só capitaliza)", () => {
    expect(objectiveLabel("figuras de linguagem em A Cabeça do Santo")).toBe("Figuras de linguagem em A Cabeça do Santo")
  })

  it("nunca devolve vazio no lugar de um objetivo", () => {
    expect(objectiveLabel("tenho prova de")).toBe("Tenho prova de")
    expect(objectiveLabel("")).toBeNull()
    expect(objectiveLabel(null)).toBeNull()
  })
})
