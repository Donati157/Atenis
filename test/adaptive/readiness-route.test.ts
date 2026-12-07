// test/adaptive/readiness-route.test.ts
//
// A prontidão é o que o aluno vê no lugar do "Dia X de Y". Ela precisa:
//   - exigir sessão;
//   - ser honesta quando não há evidência (nada de número inventado);
//   - refletir a evidência real quando existe;
//   - ficar escopada ao OBJETIVO, não à disciplina inteira.

import { describe, it, expect, vi, beforeEach } from "vitest"

let currentUser: { id: string } | null = { id: "aluno-A" }
let threadObjective: string | null = "Plano Cartesiano"
// Fallback quando a 033 ainda não rodou: title já é a 1ª fala do aluno.
let threadTitle: string | null = null
let masteryRows: unknown[] = []

function chainable(rows: unknown[]) {
  const result = { data: rows, error: null }
  const chain: Record<string, unknown> = {
    then: (resolve: (v: typeof result) => unknown) => resolve(result),
  }
  for (const m of ["select", "eq", "not", "order", "limit"]) chain[m] = () => chain
  return chain
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
    from: (t: string) => {
      if (t === "chat_threads") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: threadObjective
                  ? { objective: threadObjective, title: threadObjective }
                  : { objective: null, title: threadTitle },
              }),
            }),
          }),
        }
      }
      if (t === "topic_mastery") return chainable(masteryRows)
      return chainable([])
    },
  }),
}))

const { GET } = await import("../../app/api/adaptive/readiness/route")
const call = (url: string) => GET(new Request(url))
const BASE = "http://localhost/api/adaptive/readiness"

function mastery(topic: string, box: number) {
  return {
    subject: "Matemática",
    topic,
    box,
    times_seen: 4,
    times_correct: box,
    last_seen: "2026-09-01T00:00:00Z",
    next_review: "2026-12-01T00:00:00Z",
  }
}

beforeEach(() => {
  currentUser = { id: "aluno-A" }
  threadObjective = "Plano Cartesiano"
  threadTitle = null
  masteryRows = []
})

describe("GET /api/adaptive/readiness", () => {
  it("sem sessão retorna 401", async () => {
    currentUser = null
    expect((await call(`${BASE}?threadId=t1`)).status).toBe(401)
  })

  it("sem objetivo, convida a definir um em vez de mostrar 0%", async () => {
    threadObjective = null
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.status).toBe("no_objective")
    expect(body.percent).toBeNull()
    expect(body.label).toMatch(/defina o que você quer dominar/i)
  })

  it("com objetivo mas sem evidência, é honesto — não inventa número", async () => {
    masteryRows = []
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.status).toBe("no_evidence")
    expect(body.percent).toBeNull()
    expect(body.label).toMatch(/não há evidências suficientes/i)
  })

  it("reflete a evidência real do objetivo", async () => {
    masteryRows = [mastery("plano cartesiano", 2)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.percent).toBe(40)
    expect(body.status).toBe("building")
    expect(body.label).toContain("40%")
  })

  it("NÃO conta tópico de fora do objetivo — escopo não generaliza", async () => {
    masteryRows = [
      mastery("trigonometria", 5),
      mastery("equacao do segundo grau", 5),
    ]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.percent).toBeNull()
    expect(body.topicCount).toBe(0)
  })

  it("mistura: só o tópico do objetivo entra na conta", async () => {
    masteryRows = [mastery("plano cartesiano", 1), mastery("trigonometria", 5)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.percent).toBe(20)
    expect(body.topicCount).toBe(1)
  })

  it("domínio alto marca prontidão", async () => {
    masteryRows = [mastery("plano cartesiano", 5)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.status).toBe("ready")
    expect(body.label).toMatch(/demonstrou domínio/i)
  })

  it("aceita objetivo direto por query, sem thread", async () => {
    masteryRows = [mastery("plano cartesiano", 3)]
    const body = await (await call(`${BASE}?objective=Plano%20Cartesiano`)).json()
    expect(body.percent).toBe(60)
  })

  it("cai no title da thread quando objective ainda não existe (pré-033)", async () => {
    threadObjective = null
    threadTitle = "Tenho uma prova sobre Plano Cartesiano"
    masteryRows = [mastery("plano cartesiano", 2)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.percent).toBe(40)
    expect(body.displayName).toBe("plano cartesiano")
  })

  it("tópico canônico ('objetivo > habilidade'): o rótulo é o objetivo SEM a moldura de conversa", async () => {
    threadObjective = "Tenho prova de matemática amanhã sobre plano cartesiano"
    masteryRows = [mastery("Tenho prova de matemática amanhã sobre plano cartesiano > Localizar pontos", 3)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.displayName).toBe("Matemática: plano cartesiano")
  })

  it("usa o nome do tópico do modelo como rótulo, não a frase crua do aluno", async () => {
    threadObjective = "tenho uma prova sobre Plano Cartesiano na sexta"
    masteryRows = [mastery("plano cartesiano", 3)]
    const body = await (await call(`${BASE}?threadId=t1`)).json()
    expect(body.displayName).toBe("plano cartesiano")
  })
})
