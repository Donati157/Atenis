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

const { SCHEMAS, isComplete, renderRepresentation, generateRepresentation, representationSchema, fallbackCheck, requiredTerms } =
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
  example: "f(x) = 2x² − 1 → a = 2 > 0 → abre para cima.",
  check: "Em f(x) = -3x² + 2, a parábola abre para cima ou para baixo?",
}

beforeEach(() => {
  queue.length = 0
  calls.length = 0
})

describe("o modelo recebe SÓ os campos da representação escolhida", () => {
  it("analogia: analogy, mapping, concept, takeaway, check — todos obrigatórios", () => {
    const js = toJSONSchema(SCHEMAS.analogia) as { properties: Record<string, unknown>; required: string[] }
    expect(Object.keys(js.properties).sort()).toEqual(["analogy", "check", "concept", "example", "mapping", "takeaway"])
    expect(js.required.sort()).toEqual(["analogy", "check", "concept", "example", "mapping", "takeaway"])
  })
  it("tabela não oferece campo de texto livre", () => {
    const js = toJSONSchema(SCHEMAS.tabela) as { properties: Record<string, unknown> }
    expect(Object.keys(js.properties).sort()).toEqual(["check", "concept", "contrastWith", "example", "rows"])
  })
  it("todas as representações exigem check", () => {
    for (const s of Object.values(SCHEMAS)) {
      expect((toJSONSchema(s) as { required: string[] }).required).toContain("check")
    }
  })
  it("regra 8: toda representação exige um exemplo resolvido", () => {
    for (const s of Object.values(SCHEMAS)) {
      expect((toJSONSchema(s) as { required: string[] }).required).toContain("example")
    }
  })
  it("regra 12: a tabela pede dois conceitos reais e células verdadeiras (o erro só na linha 'Erro comum')", () => {
    const js = JSON.stringify(toJSONSchema(SCHEMAS.tabela))
    expect(js).toMatch(/nunca uma ideia errada/)
    expect(js).toMatch(/toda célula é VERDADEIRA/)
  })
})

describe("check vazio não joga fora uma representação completa", () => {
  it("isComplete ignora check; o render põe a pergunta de aplicação do servidor", () => {
    const o = representationSchema.parse({ ...ANALOGIA, check: "" })
    expect(isComplete("analogia", o)).toBe(true)
    const out = renderRepresentation("analogia", o, "pt")
    expect(out).toContain("**Sua vez, sem voltar à explicação:** " + fallbackCheck("concavidade da parábola", "pt"))
    expect(out).toMatch(/\?$/)
  })
  it("regra 15: a atividade pede recuperação sem voltar à explicação (pt/en/es)", () => {
    const o = representationSchema.parse(ANALOGIA)
    expect(renderRepresentation("analogia", o, "pt")).toMatch(/\*\*Sua vez, sem voltar à explicação:\*\*/)
    expect(renderRepresentation("analogia", o, "en")).toMatch(/without scrolling back up/)
    expect(renderRepresentation("analogia", o, "es")).toMatch(/sin volver a la explicación/)
  })
  it("regra 8: o exemplo resolvido aparece; sem exemplo, nenhuma linha vazia é inventada", () => {
    const tab = representationSchema.parse({
      concept: "equação", contrastWith: "expressão",
      rows: [{ aspect: "Tem =", a: "sim", b: "não" }, { aspect: "Resolve", a: "acha x", b: "só simplifica" }, { aspect: "Erro comum", a: "tratar como expressão", b: "querer achar x" }],
      example: "3x + 2 = 11 → 3x = 9 → x = 3", check: "Resolva 2x − 1 = 7.",
    })
    expect(renderRepresentation("tabela", tab, "pt")).toContain("**Exemplo:** 3x + 2 = 11 → 3x = 9 → x = 3")
    expect(renderRepresentation("tabela", { ...tab, example: "" }, "pt")).not.toContain("**Exemplo:**")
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

describe("regra 23 na representação: termo do material que o aluno usou não é traduzido", () => {
  const TAB = (a: string, b: string) => ({
    concept: a,
    contrastWith: b,
    rows: [
      { aspect: "Compara", a: "acaba primeiro", b: "sobra" },
      { aspect: "Significa", a: "limita o produto", b: "não limita" },
      { aspect: "Erro comum", a: "achar que é o que sobra", b: "achar que limita" },
    ],
    example: "2 H2 + O2 → 2 H2O",
    check: "Com 4 mol de H2 e 1 mol de O2, qual acaba primeiro?",
  })
  const vocab = ["limiting reactant", "excess reactant", "theoretical yield"]
  const asked = [{ role: "user" as const, content: "não entendi a diferença entre limiting reactant e excess reactant" }]

  it("traduzido duas vezes → null (cai no texto livre, que tem a diretiva)", async () => {
    queue.push(() => TAB("Reagente limitante", "Reagente em excesso"), () => TAB("Reagente limitante", "Reagente em excesso"))
    expect(await generateRepresentation({ ...base, id: "tabela", vocabulary: vocab, messages: asked })).toBeNull()
    expect(calls.length).toBe(2)
  })
  it("termo mantido (com tradução entre parênteses) → publicado", async () => {
    queue.push(() => TAB("Limiting reactant (reagente limitante)", "Excess reactant (reagente em excesso)"))
    expect(await generateRepresentation({ ...base, id: "tabela", vocabulary: vocab, messages: asked })).not.toBeNull()
  })
  it("controle: termo do material que o aluno NÃO usou não é exigido", async () => {
    queue.push(() => TAB("Limiting reactant", "Excess reactant"))
    // "theoretical yield" está no vocabulário, mas não na fala do aluno.
    expect(await generateRepresentation({ ...base, id: "tabela", vocabulary: vocab, messages: asked })).not.toBeNull()
  })
  it("vocabulário em formato livre ('limiting reactant (reagente limitante)') também exige o termo", async () => {
    queue.push(() => TAB("Reagente limitante", "Reagente em excesso"), () => TAB("Reagente limitante", "Reagente em excesso"))
    expect(await generateRepresentation({ ...base, id: "tabela", vocabulary: ["limiting reactant (reagente limitante)"], messages: asked })).toBeNull()
  })
  it("sem vocabulário útil, o TEXTO do material decide: termo que o aluno usou e está no material é exigido", async () => {
    const material = "The limiting reactant is consumed first. The excess reactant remains after the reaction."
    queue.push(() => TAB("Reagente limitante", "Reagente em excesso"), () => TAB("Reagente limitante", "Reagente em excesso"))
    expect(await generateRepresentation({ ...base, id: "tabela", vocabulary: [], materialText: material, messages: asked })).toBeNull()
    expect(requiredTerms([], asked, material)).toEqual(["limiting reactant", "excess reactant"])
    // controle: expressões comuns da fala ("a diferença entre", "não entendi") nunca viram exigência
    expect(requiredTerms([], [{ role: "user", content: "não entendi a diferença entre eles" }], "não entendi a diferença entre eles")).toEqual([])
  })
  it("controle: sem material, nada é exigido", async () => {
    queue.push(() => TAB("Reagente limitante", "Reagente em excesso"))
    expect(await generateRepresentation({ ...base, id: "tabela", messages: asked })).not.toBeNull()
  })
})
