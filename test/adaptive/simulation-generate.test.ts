// O SIMULADO ESTRUTURADO NÃO PODE CAIR NO TEXTO LIVRE À TOA.
//
// Medido (dez/2026, livro real, 10 execuções): 3 simulados caíram no texto
// livre ("simulado estruturado sem questões válidas"), e o texto livre
// escreveu "Encontre a hipérbole em um dos trechos" — pergunta que entrega
// o conceito. Causa: o @ai-sdk/openai 2.x só SUGERE o esquema
// (strictJsonSchema=false por padrão) e qualquer desvio derrubava tudo.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { toJSONSchema } from "zod"

const queue: Array<() => unknown> = []
const calls: Array<{ providerOptions?: { openai?: { strictJsonSchema?: boolean } } }> = []
vi.mock("ai", async (orig) => {
  const real = await orig<typeof import("ai")>()
  return {
    ...real,
    generateObject: vi.fn(async (opts: { providerOptions?: { openai?: { strictJsonSchema?: boolean } } }) => {
      calls.push({ providerOptions: opts.providerOptions })
      const next = queue.shift()
      if (!next) throw new Error("sem resposta")
      return { object: next() }
    }),
  }
})

const { generateSimulation, simulationModelSchema } = await import("@/lib/adaptive/simulation")

const bank = [
  "As pernas, gêmeos paradoxos: quanto mais magras, mais fortes.",
  "Ele não tinha mais sapatos e seus pés já eram outra coisa: um par de bichos disformes.",
  "A cidade inteira dormia, mas o vento acordado batia as janelas.",
]
const materialText = bank.join("\n")
const base = { model: {} as never, bank, materialText, objective: "figuras de linguagem", skills: ["metáfora", "personificação"], gradeLabel: "9º ano", language: "pt", concepts: ["metáfora", "personificação", "hipérbole"] }
const good = (i: number) => ({ excerptIndex: i, question: "No trecho acima, que recurso expressivo aparece? Justifique com palavras do trecho.", skillIndex: 0 })

beforeEach(() => {
  queue.length = 0
  calls.length = 0
})

describe("generateSimulation", () => {
  it("pede saída ESTRITA com esquema todo obrigatório", async () => {
    queue.push(() => ({ questions: [good(0), good(1)] }))
    expect(await generateSimulation(base)).toHaveLength(2)
    expect(calls[0].providerOptions?.openai?.strictJsonSchema).toBe(true)
    const js = toJSONSchema(simulationModelSchema) as { properties: { questions: { items: { required: string[] } } } }
    expect(js.properties.questions.items.required.sort()).toEqual(["excerptIndex", "question", "skillIndex"])
  })

  it("uma questão longa demais sai sozinha; não derruba o simulado", async () => {
    queue.push(() => ({ questions: [good(0), { ...good(1), question: "x".repeat(700) }, good(2)] }))
    const qs = await generateSimulation(base)
    expect(qs?.map((q) => q.excerptIndex)).toEqual([0, 2])
  })

  it("1ª tentativa inválida → tenta de novo uma vez", async () => {
    queue.push(() => { throw new Error("No object generated") }, () => ({ questions: [good(0), good(1)] }))
    expect(await generateSimulation(base)).toHaveLength(2)
    expect(calls).toHaveLength(2)
  })

  it("questão que nomeia o conceito continua barrada pelo portão", async () => {
    const leak = { excerptIndex: 2, question: "No trecho acima, encontre a personificação e explique.", skillIndex: 1 }
    queue.push(() => ({ questions: [good(0), leak] }), () => ({ questions: [good(0), leak] }))
    expect(await generateSimulation(base)).toBeNull()
  })
})
