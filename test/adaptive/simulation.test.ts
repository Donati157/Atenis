// SIMULADO ESTRUTURADO — trechos literais por construção (princípios 20, 21).
import { describe, it, expect } from "vitest"
import { quoteBank, renderSimulation } from "@/lib/adaptive/simulation"

const PASSAGES = `Samuel chegou a Candeia numa tarde de muito calor e poeira.
A cidade parecia dormir com os olhos abertos, e as casas suspiravam de cansaço no fim do dia.
Ele entrou na cabeça do santo para fugir do sol e ouviu as rezas das mulheres da cidade.`

describe("quoteBank — só texto real", () => {
  it("os trechos verificados da análise vêm primeiro", () => {
    const bank = quoteBank(["As casas suspiravam de cansaço no fim do dia, uma por uma."], PASSAGES)
    expect(bank[0]).toBe("As casas suspiravam de cansaço no fim do dia, uma por uma.")
  })

  it("completa com frases dos trechos relevantes, sem repetir", () => {
    const bank = quoteBank([], PASSAGES)
    expect(bank.length).toBeGreaterThanOrEqual(2)
    expect(new Set(bank).size).toBe(bank.length)
    for (const b of bank) expect(PASSAGES.replace(/\s+/g, " ")).toContain(b)
  })

  it("descarta frase curta demais para ancorar uma questão", () => {
    expect(quoteBank(["Curta."], "")).toEqual([])
  })
})

describe("renderSimulation — o servidor monta, o trecho exibido é o do banco", () => {
  it("numera as questões e mostra o trecho do banco acima de cada uma", () => {
    const bank = ["A cidade parecia dormir com os olhos abertos.", "As casas suspiravam de cansaço."]
    const out = renderSimulation(
      [
        { excerptIndex: 1, question: "Que recurso aparece no trecho acima? Justifique.", skillIndex: 0 },
        { excerptIndex: 0, question: "Explique o efeito de sentido do trecho acima.", skillIndex: 1 },
      ],
      bank,
      "pt",
    )
    expect(out).toMatch(/\*\*Questão 1\*\*\n> As casas suspiravam de cansaço\./)
    expect(out).toMatch(/\*\*Questão 2\*\*\n> A cidade parecia dormir/)
    expect(out).toMatch(/responda numerando/)
  })
})

describe("quoteBank — marca d'água do arquivo não vira trecho", async () => {
  const { isBoilerplate } = await import("@/lib/adaptive/simulation")
  it("descarta marca d'água, URL e ficha técnica; mantém prosa", () => {
    expect(isBoilerplate("ddLivrosLivros { Baixe Livros de forma Rápida e Gratuita } Converted by ePubtoPDF")).toBe(true)
    expect(isBoilerplate("Visite www.exemplo.com.br para mais títulos desta coleção completa")).toBe(true)
    expect(isBoilerplate("Copyright 2014 — todos os direitos reservados a esta edição brasileira")).toBe(true)
    expect(isBoilerplate("As pernas, gêmeos paradoxos: quanto mais magras, mais fortes.")).toBe(false)
    expect(isBoilerplate("Ele não tinha mais sapatos e seus pés já eram outra coisa: um par de bichos disformes.")).toBe(false)
  })
  it("o banco não inclui a marca d'água mesmo vinda do texto real", () => {
    // Colada a uma frase da obra, a frase inteira sai (perder uma frase é melhor que exibir a marca).
    const text = "ddLivrosLivros { Baixe Livros de forma Rápida e Gratuita e leia onde quiser hoje mesmo }.\n\nAs pernas, gêmeos paradoxos: quanto mais magras, mais fortes, sustentavam o corpo inteiro."
    const bank = quoteBank([], text)
    expect(bank.some((b) => /Baixe Livros/.test(b))).toBe(false)
    expect(bank.some((b) => /gêmeos paradoxos/.test(b))).toBe(true)
  })
})
