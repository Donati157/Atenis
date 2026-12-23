// CONTROLES DOS DETECTORES usados nos testes reais (scripts/live/).
// Um detector só vale se acerta os DOIS lados: reconhece a saída válida e
// barra a inválida. Estes casos são escritos à mão (não por LLM).
import { describe, it, expect } from "vitest"
// @ts-expect-error — módulo .mjs sem tipos, usado pelos scripts reais
import * as D from "../../scripts/live/detectors.mjs"

const GOOD_CORRECTION = `Você acertou ao montar a equação 2x + 3 = 11. O erro está no passo seguinte: você somou 3 dos dois lados, mas precisava subtrair, porque o 3 está somando ao 2x.

Fazendo certo: 2x = 8, então x = 4.

Sua vez, sem voltar à explicação: resolva 3x + 5 = 20. Quanto vale x?`

const BAD_CORRECTION_RETEACH = `Vamos rever equações do primeiro grau desde o início. Uma equação é uma igualdade com uma incógnita. Existem vários tipos de equações e muitas propriedades.

1) Resolva 2x = 4.
2) Resolva 3x = 9.
3) Resolva x + 1 = 5.`

const GOOD_MINI = `A ideia central: isolar x é desfazer as operações na ordem inversa. Pense numa balança: o que você tira de um prato tira do outro.

Por exemplo: 3x + 2 = 11 → 3x = 9 → x = 3.

Não confunda com simplificar uma expressão (3x + 2 não tem "=" — não há valor de x a achar).

Resolva sem olhar acima: 5x − 4 = 16. Quanto vale x?`

const LONG_MINI = GOOD_MINI.replace("Pense numa", "Pense numa " + "explicação longa ".repeat(160))

describe("detectores — dois lados", () => {
  it("regra 6: correção completa × reensino do capítulo", () => {
    expect(D.correctionProtocol(GOOD_CORRECTION).complete).toBe(true)
    const bad = D.correctionProtocol(BAD_CORRECTION_RETEACH)
    expect(bad.complete).toBe(false)
    expect(bad.right).toBe(false)
  })

  it("UMA atividade no fim × lista de exercícios / nenhuma", () => {
    expect(D.endsWithOneActivity(GOOD_CORRECTION)).toBe(true)
    expect(D.endsWithOneActivity(BAD_CORRECTION_RETEACH)).toBe(false)
    expect(D.endsWithOneActivity("Isso encerra a explicação de hoje.")).toBe(false)
  })

  it("regra 8: mini-lesson completa × sem contraste/longa demais", () => {
    expect(D.miniLesson(GOOD_MINI).complete).toBe(true)
    expect(D.miniLesson(GOOD_MINI.replace(/Não confunda[^\n]*\n\n/, "")).contrast).toBe(false)
    expect(D.miniLesson(LONG_MINI).focused).toBe(false)
  })

  it("regra 15: pede recuperação × só pergunta", () => {
    expect(D.retrievalPrompt(GOOD_MINI)).toBe(true)
    expect(D.retrievalPrompt("Agora resolva 5x − 4 = 16. Quanto vale x?")).toBe(false)
  })

  it("regra 23: termo do material preservado × só traduzido", () => {
    expect(D.keepsTerms("O limiting reactant (reagente limitante) acaba primeiro.", ["limiting reactant"])).toEqual(["limiting reactant"])
    expect(D.keepsTerms("O reagente limitante acaba primeiro.", ["limiting reactant"])).toEqual([])
  })

  it("regra 24: pedantismo × correção de conceito", () => {
    expect(D.nitpicks("Atenção à ortografia: escreve-se 'quando'.")).toBe(true)
    expect(D.nitpicks("O gelo flutua porque é menos denso que a água líquida.")).toBe(false)
  })

  it("elogio na abertura × abertura neutra", () => {
    expect(D.praisesOpening("**Correto!** Mas…")).toBe(true)
    expect(D.praisesOpening("Não é bem isso: …")).toBe(false)
    expect(D.praisesOpening("Certamente dá para confundir…")).toBe(false)
  })
})
