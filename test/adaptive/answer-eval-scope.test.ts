// O AVALIADOR SÓ VÊ OS TRECHOS QUE A PERGUNTA CITA.
//
// Medido no livro real (dez/2026, auditoria com juiz externo gpt-4o): na
// pergunta aberta do servidor ("Me explica com suas palavras o que você já
// sabe sobre a personificação"), o aluno respondia "dá uma ação humana a uma
// coisa" — definição certa — e o avaliador marcava INCORRECT. Ele recebia
// todos os trechos do material e julgava como se a pergunta pedisse para
// identificar a figura de um deles. 7 de 29 vereditos injustos. Errar por
// causa da pergunta é erro do tutor; o aluno não pode ser penalizado.
import { describe, it, expect, vi, beforeEach } from "vitest"

const calls: Array<{ system: string }> = []
vi.mock("ai", async (orig) => {
  const real = await orig<typeof import("ai")>()
  return {
    ...real,
    generateObject: vi.fn(async (opts: { system: string }) => {
      calls.push({ system: opts.system })
      return { object: { kind: "answered", items: [{ skillIndex: 0, verdict: "correct", errorType: null }] } }
    }),
  }
})

const { evaluateAnswer, citedExcerpts, quotesSomething } = await import("@/lib/adaptive/answer-eval")

const T1 = "Ele não tinha mais sapatos e seus pés, àquela altura, já eram outra coisa: um par de bichos disformes."
const T2 = "As pernas, gêmeos paradoxos: quanto mais magras, mais fortes."
const model = {} as never

beforeEach(() => {
  calls.length = 0
})

describe("citedExcerpts / quotesSomething", () => {
  it("acha o trecho exibido em bloco, ignorando acento e espaço", () => {
    const q = `Próxima:\n\n> Ele nao tinha mais sapatos e  seus pés, àquela altura, já eram outra coisa: um par de bichos disformes.\n\nQue recurso aparece?`
    expect(citedExcerpts(q, [T1, T2])).toEqual([T1])
    expect(quotesSomething(q)).toBe(true)
  })

  it("pergunta aberta não cita nada", () => {
    const q = "Não é por aí. Próxima: Me explica com suas palavras o que você já sabe sobre a personificação."
    expect(citedExcerpts(q, [T1, T2])).toEqual([])
    expect(quotesSomething(q)).toBe(false)
  })
})

describe("evaluateAnswer — escopo do julgamento", () => {
  it("pergunta ABERTA: nenhum trecho do material vai ao avaliador, e a regra de pergunta aberta vai", async () => {
    await evaluateAnswer({
      model,
      question: "Me explica com suas palavras o que você já sabe sobre a personificação. Pode ser um palpite.",
      answer: "acho que é personificação, porque dá uma ação humana a uma coisa",
      skills: ["personificação"],
      excerpts: [T1, T2],
    })
    const sys = calls[0].system
    expect(sys).not.toContain("bichos disformes")
    expect(sys).not.toContain("gêmeos paradoxos")
    expect(sys).toMatch(/NÃO cita trecho/)
    expect(sys).toMatch(/definição certa, mesmo simples, informal ou com outras palavras, é correct/)
  })

  it("pergunta ANCORADA: só o trecho citado vai, não os outros", async () => {
    await evaluateAnswer({
      model,
      question: `> ${T1}\n\nQue recurso aparece no trecho acima? Justifique.`,
      answer: "é uma metáfora",
      skills: ["metáfora"],
      excerpts: [T1, T2],
    })
    const sys = calls[0].system
    const material = sys.slice(sys.indexOf("Trecho(s) do material"))
    expect(material).toContain("bichos disformes")
    expect(material).not.toContain("gêmeos paradoxos")
    expect(sys).not.toMatch(/NÃO cita trecho/)
  })

  it("pergunta com trecho que não está na lista: sem a regra de pergunta aberta", async () => {
    await evaluateAnswer({
      model,
      question: `> A cidade parecia dormir com os olhos abertos.\n\nQue recurso aparece?`,
      answer: "personificação",
      excerpts: [T1],
    })
    expect(calls[0].system).not.toMatch(/NÃO cita trecho/)
    expect(calls[0].system).not.toContain("bichos disformes")
  })
})

describe("as regras do avaliador não trazem uma resposta concreta marcada como errada", () => {
  // Medido (2ª auditoria, dez/2026): o exemplo das regras era literalmente
  // "é uma comparação, porque usa o como" → incorrect. Num trecho com
  // "sujo COMO um desenterrado", essa resposta CERTA foi marcada errada.
  it("o exemplo é abstrato e manda conferir contra o trecho", async () => {
    await evaluateAnswer({ model, question: `> ${T1}\n\nQue recurso aparece?`, answer: "x", excerpts: [T1] })
    const sys = calls[0].system
    expect(sys).not.toMatch(/porque usa o como/i)
    expect(sys).toMatch(/confira SEMPRE contra o trecho/)
    // "não sei" não ganha diagnóstico inventado (cenário de simulado real).
    expect(sys).toMatch(/"não sei"[^\n]*errorType null/)
  })
})

