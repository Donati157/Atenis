// TEXTO DO MATERIAL — extração, trechos relevantes e conferência de citação.
//
// Medido com o material real: o PDF de um livro de 159 páginas ia cru ao
// modelo, que não o lia ("NAO LI", 112 mil tokens, 13 s) e inventava
// citações atribuídas à obra. Estes testes travam a conferência das citações
// e a seleção de trechos — as duas peças que impedem a invenção.
import { describe, it, expect } from "vitest"
import {
  chunkPassages,
  fabricatedQuoteNote,
  fabricatedQuotes,
  quotedSpans,
  relevantPassages,
  withMaterialAsText,
  type MaterialText,
} from "@/lib/adaptive/material-text"
import type { UIMessage } from "ai"

const LIVRO = `Samuel chegou a Candeia numa tarde de muito calor.
A cidade parecia dormir com os olhos abertos, e as casas suspiravam de cansaço.

A cabeça do santo estava caída no chão havia anos, oca por dentro.
Ele entrou nela para fugir do sol e ouviu as rezas das mulheres da cidade.

Era um homem magro como um galho seco, que carregava o mundo nas costas.`

describe("quotedSpans", () => {
  it("acha trechos entre aspas de vários tipos", () => {
    const t = `No livro, "a cidade parecia dormir com os olhos abertos" e também «as casas suspiravam de cansaço».`
    expect(quotedSpans(t).map((x) => x.quote)).toEqual([
      "a cidade parecia dormir com os olhos abertos",
      "as casas suspiravam de cansaço",
    ])
  })

  it("ignora aspas curtas (uma palavra, um termo)", () => {
    expect(quotedSpans(`use o "como" para comparar`)).toEqual([])
  })
})

describe("fabricatedQuotes — citação atribuída ao material que não está nele", () => {
  it("citação REAL do livro passa", () => {
    const t = `No livro, a autora escreve: "A cidade parecia dormir com os olhos abertos".`
    expect(fabricatedQuotes(t, LIVRO)).toEqual([])
  })

  it("é robusta a espaçamento e acento quebrados no PDF", () => {
    const pdfQuebrado = LIVRO.replace("parecia", "pare cia").replace("cansaço", "cansaco")
    const t = `No trecho "as casas suspiravam de cansaço", há personificação.`
    expect(fabricatedQuotes(t, pdfQuebrado)).toEqual([])
  })

  it("citação INVENTADA e atribuída ao livro é pega", () => {
    // Exatamente o que aconteceu no fluxo real.
    const t = `No livro A Cabeça do Santo, quando se diz que "Samuel era uma sombra que andava pela praça", temos uma metáfora.`
    expect(fabricatedQuotes(t, LIVRO)).toEqual(["Samuel era uma sombra que andava pela praça"])
  })

  it("exemplo declarado como exemplo NÃO é acusado", () => {
    const t = `Um exemplo criado: "ela é forte como um touro bravo" — isso é comparação.`
    expect(fabricatedQuotes(t, LIVRO)).toEqual([])
  })

  it("frase entre aspas sem atribuição ao material NÃO é acusada", () => {
    const t = `Pense numa frase qualquer: "o tempo voa quando estamos felizes demais".`
    expect(fabricatedQuotes(t, LIVRO)).toEqual([])
  })

  it("sem material, nada é acusado", () => {
    expect(fabricatedQuotes(`No livro, "qualquer coisa inventada aqui mesmo"`, "")).toEqual([])
  })

  it("a nota do servidor nomeia o trecho e diz que não é citação", () => {
    const n = fabricatedQuoteNote(["Samuel era uma sombra"], "pt")
    expect(n).toMatch(/não encontrei/)
    expect(n).toMatch(/Samuel era uma sombra/)
    expect(n).toMatch(/não como citação/)
  })
})

describe("relevantPassages — texto real, não o livro inteiro", () => {
  it("escolhe os trechos que têm a ver com o turno", () => {
    const p = relevantPassages(LIVRO, ["cabeça do santo", "rezas"], 400)
    expect(p).toMatch(/cabeça do santo/)
    expect(p.length).toBeLessThanOrEqual(400)
  })

  it("respeita o teto de tamanho", () => {
    const grande = Array.from({ length: 300 }, (_, i) => `Parágrafo ${i} sobre metáfora e comparação.`).join("\n\n")
    expect(relevantPassages(grande, ["metáfora"], 2000).length).toBeLessThanOrEqual(2100)
  })

  it("sem termo casando, devolve o começo — texto real, nunca vazio", () => {
    const p = relevantPassages(LIVRO, ["xyzxyz"], 200)
    expect(p.length).toBeGreaterThan(0)
    expect(LIVRO.startsWith(p.slice(0, 40))).toBe(true)
  })

  it("chunkPassages não perde conteúdo", () => {
    const chunks = chunkPassages(LIVRO)
    expect(chunks.join(" ").replace(/\s+/g, "")).toBe(LIVRO.replace(/\s+/g, ""))
  })
})

describe("withMaterialAsText — PDF grande vira texto, pequeno continua arquivo", () => {
  const msgs = [
    {
      id: "u1",
      role: "user",
      parts: [
        { type: "file", mediaType: "application/pdf", filename: "livro.pdf", url: "data:application/pdf;base64,AAAA" },
        { type: "text", text: "tenho prova" },
      ],
    },
  ] as unknown as UIMessage[]

  const grande: MaterialText = { filename: "livro.pdf", pages: 159, text: LIVRO, large: true }
  const pequeno: MaterialText = { ...grande, pages: 2, large: false }

  it("grande + passages: troca o PDF por TRECHOS, com instrução de citar só deles", () => {
    const out = withMaterialAsText(msgs, [grande], "passages", ["cabeça"])
    const part = out[0].parts[0] as { type: string; text: string }
    expect(part.type).toBe("text")
    expect(part.text).toMatch(/TRECHOS DO MATERIAL/)
    expect(part.text).toMatch(/Cite SOMENTE o que está aqui/)
    expect(part.text).toMatch(/cabeça do santo/)
  })

  it("grande + full: texto completo para a análise", () => {
    const out = withMaterialAsText(msgs, [grande], "full")
    const part = out[0].parts[0] as { type: string; text: string }
    expect(part.text).toMatch(/159 páginas/)
    expect(part.text).toContain("Era um homem magro")
  })

  it("pequeno: continua indo como arquivo", () => {
    const out = withMaterialAsText(msgs, [pequeno], "passages", ["x"])
    expect((out[0].parts[0] as { type: string }).type).toBe("file")
  })
})

describe("citação em bloco também é conferida", () => {
  it("bloco com trecho que não está no material é pego (com ou sem aspas)", () => {
    expect(fabricatedQuotes(`Veja:\n\n> A dor dele era uma tempestade em seu coração.\n\nQue figura é?`, LIVRO))
      .toEqual(["A dor dele era uma tempestade em seu coração."])
    expect(fabricatedQuotes(`> "A dor dele era uma tempestade em seu coração."`, LIVRO))
      .toEqual(["A dor dele era uma tempestade em seu coração."])
  })

  it("bloco com trecho REAL passa", () => {
    expect(fabricatedQuotes(`> A cidade parecia dormir com os olhos abertos, e as casas suspiravam de cansaço.`, LIVRO))
      .toEqual([])
  })
})

describe("fabricatedQuoteNote — a mesma citação aparece uma vez só", async () => {
  const { fabricatedQuoteNote } = await import("@/lib/adaptive/material-text")
  it("em bloco e entre aspas → uma entrada na nota", () => {
    const q = "Voltaram dos mortos tão cheios de desejo que não demorou para casar."
    const note = fabricatedQuoteNote([`“${q}”`, q], "pt")
    expect(note.match(/Voltaram dos mortos/g)).toHaveLength(1)
    expect(note).toMatch(/esse trecho/)
  })
})
