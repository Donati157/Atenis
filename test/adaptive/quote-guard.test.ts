// GUARDA DE CITAÇÕES — nenhuma citação inventada chega ao aluno, nem durante
// o streaming. Os testes provam os DOIS lados do detector: deixa passar o que
// é do material (controle positivo) e retém o que não é (controle negativo).
import { describe, it, expect } from "vitest"
import { QuoteGuard, guardText, isVerbatim, closestSentence, materialSentences, REMOVED_INLINE } from "@/lib/adaptive/quote-guard"
import { squash, fabricatedQuotes } from "@/lib/adaptive/material-text"

// Material sintético (frases originais) com quebras de PDF de propósito.
const MATERIAL = `Capítulo 1

Ele não tinha mais sapatos e seus pés, àquela altura, já eram outra coisa: um par de bichos disfor-
mes. Nem o ar tinha esperança de ser vento.

Voltaram da viagem tão cheios de saudade que não demorou para que ele pedisse a mão de uma das moças em casamento.
A lua, curiosa, espiava pela janela do quarto.`

/** Simula o streaming em pedaços de tamanho variado. */
function streamThrough(text: string, sizes = [1, 3, 7, 2, 11, 5]): { shown: string[]; final: string; guard: QuoteGuard } {
  const g = new QuoteGuard(MATERIAL)
  const shown: string[] = []
  let i = 0
  let k = 0
  while (i < text.length) {
    const n = sizes[k++ % sizes.length]
    const out = g.push(text.slice(i, i + n))
    if (out) shown.push(out)
    i += n
  }
  const tail = g.flush()
  if (tail) shown.push(tail)
  return { shown, final: shown.join(""), guard: g }
}

describe("isVerbatim / closestSentence", () => {
  it("confere ignorando acento, pontuação, espaço e hífen de quebra de linha", () => {
    const hay = squash(MATERIAL)
    expect(isVerbatim("um par de bichos disformes", hay)).toBe(true)
    expect(isVerbatim("Nem o ar tinha esperanca de ser vento", hay)).toBe(true)
  })
  it("reticências: cada parte confere, em ordem", () => {
    const hay = squash(MATERIAL)
    expect(isVerbatim("seus pés, àquela altura […] um par de bichos disformes", hay)).toBe(true)
    expect(isVerbatim("um par de bichos disformes … seus pés, àquela altura", hay)).toBe(false)
  })
  it("controle negativo: frase inventada não confere", () => {
    expect(isVerbatim("A dor dele era uma tempestade em seu coração.", squash(MATERIAL))).toBe(false)
  })
  it("paráfrase próxima → a frase REAL; frase sem relação → null", () => {
    const sents = materialSentences(MATERIAL)
    const real = closestSentence(
      "Voltaram dos mortos tão cheios de desejo que não demorou para que pedisse a mão de uma das moças em casamento.",
      sents,
    )
    expect(real).toMatch(/^Voltaram da viagem tão cheios de saudade/)
    expect(closestSentence("A dor dele era uma tempestade em seu coração.", sents)).toBeNull()
  })
})

describe("QuoteGuard — streaming", () => {
  it("o caso real da regressão: bloco inventado NUNCA aparece em nenhum pedaço exibido", () => {
    const text =
      "Aqui vai um exercício:\n\n**Identifique a hipérbole no trecho:**\n\n> “A dor dele era uma tempestade que arrasava o coração inteiro.”\n\nO que é a hipérbole nesse trecho?"
    const { shown, final, guard } = streamThrough(text)
    for (const piece of shown) expect(piece).not.toMatch(/tempestade/)
    expect(final).not.toMatch(/tempestade/)
    expect(guard.removed).toHaveLength(1)
    // O texto ao redor continua.
    expect(final).toMatch(/Aqui vai um exercício/)
    expect(final).toMatch(/O que é a hipérbole nesse trecho\?/)
  })

  it("paráfrase de um trecho real é trocada pela frase literal", () => {
    const text =
      "Identifique o recurso no trecho:\n\n> “Voltaram dos mortos tão cheios de desejo que não demorou para que pedisse a mão de uma das moças em casamento.”\n\nQual é?"
    const { final, guard } = streamThrough(text)
    expect(final).not.toMatch(/dos mortos/)
    expect(final).toMatch(/> Voltaram da viagem tão cheios de saudade/)
    expect(guard.repaired).toHaveLength(1)
  })

  it("controle positivo: citação literal passa intacta (bloco e aspas)", () => {
    const text =
      "Veja o trecho do livro:\n\n> Nem o ar tinha esperança de ser vento.\n\nNo livro, o narrador diz “um par de bichos disformes” sobre os pés."
    const { final, guard } = streamThrough(text)
    expect(final).toBe(text)
    expect(guard.decisions.filter((d) => d.outcome === "verified")).toHaveLength(2)
  })

  it("citação inline atribuída ao material e inventada → removida", () => {
    const text = "No texto, a autora escreve “o céu chorava lágrimas de prata sobre a cidade”, o que mostra tristeza."
    const { final } = streamThrough(text)
    expect(final).not.toMatch(/lágrimas de prata/)
    expect(final).toContain(REMOVED_INLINE)
  })

  it("exemplo declarado como criado não é citação do material", () => {
    const text = "Um exemplo criado por mim: “o vento sussurrava segredos para as árvores”. Percebe a personificação?"
    expect(streamThrough(text).final).toBe(text)
  })

  it("aspas curtas e aspas sem atribuição passam", () => {
    const text = 'Você respondeu "metáfora" e disse "porque compara sem como". Boa tentativa.'
    expect(streamThrough(text).final).toBe(text)
  })

  it("aspa que não fecha antes da quebra de linha é liberada (não trava o stream)", () => {
    const text = 'Ele disse "oi\ne foi embora.'
    expect(streamThrough(text).final).toBe(text)
  })

  it("texto sem citação flui sem retenção (o que entra sai no mesmo push)", () => {
    const g = new QuoteGuard(MATERIAL)
    expect(g.push("Vamos praticar ")).toBe("Vamos praticar ")
    expect(g.push("agora.")).toBe("agora.")
  })

  it("bloco inventado em qualquer fatiamento: nunca exibido", () => {
    const text = "Exercício:\n> “Ela era um vulcão de ideias acesas na sala escura.”\nQue figura aparece?"
    for (const sizes of [[1], [2], [4, 1], [9], [50]]) {
      const { shown } = streamThrough(text, sizes)
      expect(shown.join("")).not.toMatch(/vulcão/)
    }
  })
})

describe("guardText × fabricatedQuotes (o detector antigo concorda)", () => {
  it("o que a guarda libera não tem citação inventada; a entrada tinha", () => {
    const raw = "Releia o trecho:\n\n> “A noite engoliu a casa e cuspiu as estrelas no quintal.”\n\nQual é a figura?"
    expect(fabricatedQuotes(raw, MATERIAL)).toHaveLength(1)
    const { text } = guardText(raw, MATERIAL)
    expect(fabricatedQuotes(text, MATERIAL)).toHaveLength(0)
  })
})
