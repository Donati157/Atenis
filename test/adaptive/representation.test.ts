// REPRESENTAÇÃO ESTRUTURADA NA CONFUSÃO (princípios 9–12).
//
// Medido no cenário real (dez/2026): com um esquema único cheio de campos
// opcionais, o gpt-4o-mini devolvia a analogia com tudo vazio (5 de 8), ou
// sem "check" — e a rota caía no texto livre, que repetia a explicação.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { toJSONSchema } from "zod"

const queue: Array<() => unknown> = []
const calls: Array<{ schema: unknown; providerOptions?: { openai?: { strictJsonSchema?: boolean } } }> = []
vi.mock("ai", async (orig) => {
  const real = await orig<typeof import("ai")>()
  return {
    ...real,
    generateObject: vi.fn(async (opts: { schema: unknown; providerOptions?: { openai?: { strictJsonSchema?: boolean } } }) => {
      calls.push({ schema: opts.schema, providerOptions: opts.providerOptions })
      const next = queue.shift()
      if (!next) throw new Error("sem resposta")
      return { object: next() }
    }),
  }
})

const { SCHEMAS, isComplete, renderRepresentation, generateRepresentation, representationSchema, fallbackCheck } =
  await import("@/lib/adaptive/representation")

const base = { model: {} as never, instruction: "x", skill: "concavidade", objective: "função quadrática", gradeLabel: "9º ano", language: "pt", messages: [] }
const ANALOGIA = {
  analogy: "Uma tigela de boca para cima segura água; de boca para baixo, derrama.",
  mapping: [
    { from: "tigela de boca para cima", to: "parábola com a > 0" },
    { from: "tigela de boca para baixo", to: "parábola com a < 0" },
  ],
  concept: "concavidade da parábola",
  takeaway: "O sinal de a decide a concavidade.",
  check: "Em f(x) = -3x² + 2, a parábola abre para cima ou para baixo?",
}

beforeEach(() => {
  queue.length = 0
  calls.length = 0
})

describe("o modelo recebe SÓ os campos da representação escolhida", () => {
  it("analogia: analogy, mapping, concept, takeaway, check — todos obrigatórios", () => {
    const js = toJSONSchema(SCHEMAS.analogia) as { properties: Record<string, unknown>; required: string[] }
    expect(Object.keys(js.properties).sort()).toEqual(["analogy", "check", "concept", "mapping", "takeaway"])
    expect(js.required.sort()).toEqual(["analogy", "check", "concept", "mapping", "takeaway"])
  })
  it("tabela não oferece campo de texto livre", () => {
    const js = toJSONSchema(SCHEMAS.tabela) as { properties: Record<string, unknown> }
    expect(Object.keys(js.properties).sort()).toEqual(["check", "concept", "contrastWith", "rows"])
  })
  it("todas as representações exigem check", () => {
    for (const s of Object.values(SCHEMAS)) {
      expect((toJSONSchema(s) as { required: string[] }).required).toContain("check")
    }
  })
})

describe("check vazio não joga fora uma representação completa", () => {
  it("isComplete ignora check; o render põe a pergunta de aplicação do servidor", () => {
    const o = representationSchema.parse({ ...ANALOGIA, check: "" })
    expect(isComplete("analogia", o)).toBe(true)
    const out = renderRepresentation("analogia", o, "pt")
    expect(out).toContain("**Sua vez:** " + fallbackCheck("concavidade da parábola", "pt"))
    expect(out).toMatch(/\?$/)
  })
  it("analogia SEM mapeamento continua incompleta (princípio 11)", () => {
    expect(isComplete("analogia", representationSchema.parse({ ...ANALOGIA, mapping: [] }))).toBe(false)
  })
})

describe("generateRepresentation", () => {
  it("devolve a forma normalizada e o render mostra o mapeamento", async () => {
    queue.push(() => ANALOGIA)
    const o = await generateRepresentation({ ...base, id: "analogia" })
    expect(o).not.toBeNull()
    const out = renderRepresentation("analogia", o!, "pt")
    expect(out).toMatch(/\*\*Mapeamento:\*\*\n- tigela de boca para cima → parábola com a > 0/)
    expect(calls[0].schema).toBe(SCHEMAS.analogia)
    // saída ESTRITA: sem ela o modelo só "vê" o esquema como sugestão
    expect(calls[0].providerOptions?.openai?.strictJsonSchema).toBe(true)
  })
  it("fora do esquema na 1ª → tenta de novo uma vez", async () => {
    queue.push(() => { throw new Error("No object generated") }, () => ANALOGIA)
    expect(await generateRepresentation({ ...base, id: "analogia" })).not.toBeNull()
    expect(calls.length).toBe(2)
  })
  it("duas falhas → null (a rota cai no texto livre com a diretiva)", async () => {
    queue.push(() => ({ ...ANALOGIA, mapping: [] }), () => ({ ...ANALOGIA, mapping: [] }))
    expect(await generateRepresentation({ ...base, id: "analogia" })).toBeNull()
    expect(calls.length).toBe(2)
  })
})
