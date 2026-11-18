// test/chat/independent-student.test.ts
//
// ALUNO INDEPENDENTE — cadastro fora de escola parceira.
//
// No cadastro aberto a série é OPCIONAL (components/sign-up-form.tsx marca o
// campo como "(opcional)"). O prompt tratava série nula como "provavelmente
// conta de admin/teste" e mandava interrogar a série antes de qualquer coisa
// — ou seja, o público do lançamento aberto recebia o pior primeiro contato
// possível.
//
// Estes testes rodam o route handler REAL e inspecionam o que chega ao
// modelo, não o texto de uma constante.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { simulateReadableStream } from "ai"

interface Capture { system?: string; prompt?: unknown[] }
const captured: Capture[] = []
const objectCalls: Capture[] = []
let profileRow: Record<string, unknown> | null = {
  grade_level: null,
  full_name: "Aluna Independente",
  role: "student",
}
let currentUser: { id: string } | null = { id: "aluno-indep" }
let masteryRows: Array<Record<string, unknown>> = []

vi.mock("@ai-sdk/openai", () => ({
  openai: () => ({
    specificationVersion: "v2" as const,
    provider: "mock",
    modelId: "mock",
    supportedUrls: {},
    doGenerate: async (o: Record<string, unknown>) => {
      const arr = o.prompt as Array<{ role: string; content: unknown }>
      objectCalls.push({
        system: arr.filter((m) => m.role === "system")
          .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
          .join("\n\n"),
        prompt: arr,
      })
      return {
        content: [{ type: "text", text: JSON.stringify({
          question: "Como você representaria o ponto (3,-2)?",
          skill: "plano cartesiano",
        }) }],
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        warnings: [],
      }
    },
    doStream: async (o: Record<string, unknown>) => {
      const arr = o.prompt as Array<{ role: string; content: unknown }>
      captured.push({
        system: arr.filter((m) => m.role === "system")
          .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
          .join("\n\n"),
        prompt: arr,
      })
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: "ok" },
            { type: "text-end", id: "1" },
            { type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
          ],
        }),
      }
    },
  }),
}))

vi.mock("@/lib/supabase/server", () => {
  const make = (name: string) => {
    const data = async () => {
      if (name === "profiles") return { data: profileRow, error: null }
      if (name === "topic_mastery") return { data: masteryRows, error: null }
      return { data: [], error: null }
    }
    const chain: Record<string, unknown> = {}
    const thenable = () => Object.assign(chain, { then: (r: (v: unknown) => void) => data().then(r) })
    for (const m of ["select", "eq", "order", "limit", "lte", "neq"]) chain[m] = () => thenable()
    chain.maybeSingle = data
    chain.insert = async () => ({ error: null })
    chain.upsert = async () => ({ error: null })
    chain.then = (r: (v: unknown) => void) => data().then(r)
    return chain
  }
  return {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
      from: (n: string) => make(n),
    }),
  }
})
vi.mock("@/lib/adaptive/evidence", () => ({
  recordEvidence: async () => ({ ok: true, box: 1, recorded: true }),
}))
vi.mock("@/lib/adaptive/material", async (orig) => {
  const actual = await orig<typeof import("@/lib/adaptive/material")>()
  return { ...actual, loadMaterialAnalysis: async () => null, saveMaterialAnalysis: async () => true }
})

const { POST } = await import("../../app/api/chat/route")

const userMsg = (id: string, text: string) => ({ id, role: "user", parts: [{ type: "text", text }] })

async function call(messages: unknown[]) {
  const res = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages, threadId: "t-indep" }),
    }),
  )
  await res.text()
  return res
}

const anySys = () => (objectCalls[0]?.system ?? "") + (captured[0]?.system ?? "")

// Força uma fase de TEXTO (ensino+prática), onde o prompt composto — e
// portanto o contexto de série — é o que vai ao modelo. A fase de diagnóstico
// monta o próprio system e recebe só o rótulo da série.
const comLacuna = () => {
  masteryRows = [
    {
      subject: "Matemática",
      topic: "plano cartesiano",
      box: 1,
      times_seen: 3,
      times_correct: 1,
      last_seen: new Date().toISOString(),
      next_review: null,
    },
  ]
}

beforeEach(() => {
  captured.length = 0
  objectCalls.length = 0
  masteryRows = []
  currentUser = { id: "aluno-indep" }
  profileRow = { grade_level: null, full_name: "Aluna Independente", role: "student" }
})

describe("aluno independente sem série", () => {
  it("NÃO é tratado como conta de admin/teste", async () => {
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    const sys = anySys()
    expect(sys).not.toMatch(/conta de admin\/teste/i)
    expect(sys).not.toMatch(/provavelmente conta de (admin|teste)/i)
  })

  it("é reconhecido como aluno sem vínculo escolar", async () => {
    comLacuna()
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(anySys()).toMatch(/aluno sem vínculo escolar/i)
    expect(anySys()).toMatch(/NUNCA uma\s*\n?conta de teste|NUNCA uma conta de teste/i)
  })

  it("não trava esperando a série — começa o trabalho", async () => {
    comLacuna()
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(anySys()).toMatch(/NÃO trave esperando a série/i)
    expect(anySys()).toMatch(/Ensino Médio como default/i)
  })

  it("pergunta a série no máximo uma vez, e de forma leve", async () => {
    comLacuna()
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(anySys()).toMatch(/nunca mais de uma vez/i)
    expect(anySys()).toMatch(/Nunca um\s*\n?interrogatório|Nunca um interrogatório/i)
  })

  it("com objetivo específico, ainda entra em diagnóstico estruturado", async () => {
    const res = await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(res.headers.get("x-atenis-phase")).toBe("diagnostic-structured")
  })

  it("sem série, a questão diagnóstica é calibrada no default de Ensino Médio", async () => {
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(objectCalls[0]?.system ?? "").toMatch(/aluno do Ensino Médio/i)
    // E nunca chama o aluno de conta de teste, nem aqui.
    expect(objectCalls[0]?.system ?? "").not.toMatch(/teste/i)
  })
})

describe("conta de staff sem série continua no ramo antigo", () => {
  for (const role of ["professor", "admin", "leadership"]) {
    it(`${role} sem série é tratado como staff, não como aluno`, async () => {
      comLacuna()
      profileRow = { grade_level: null, full_name: "Staff", role }
      await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
      const sys = anySys()
      expect(sys).toMatch(/conta de staff/i)
      expect(sys).not.toMatch(/aluno sem vínculo escolar/i)
    })
  }
})

describe("aluno independente COM série", () => {
  it("recebe a calibragem normal da série, sem menção a vínculo", async () => {
    comLacuna()
    profileRow = { grade_level: "11th_grade", full_name: "Aluna", role: "student" }
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    const sys = anySys()
    expect(sys).toMatch(/11º ano/)
    expect(sys).not.toMatch(/aluno sem vínculo escolar/i)
    expect(sys).not.toMatch(/conta de admin\/teste/i)
  })
})

describe("nada no caminho do aluno exige escola", () => {
  it("perfil sem role nenhum também é tratado como aluno", async () => {
    // Perfil recém-criado, antes de apply_signup_intent completar.
    comLacuna()
    profileRow = { grade_level: null, full_name: null, role: null }
    await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(anySys()).toMatch(/aluno sem vínculo escolar/i)
  })

  it("perfil ausente não derruba o chat", async () => {
    comLacuna()
    profileRow = null
    const res = await call([userMsg("m1", "me ajuda a estudar plano cartesiano")])
    expect(res.status).toBe(200)
    expect(anySys().length).toBeGreaterThan(0)
  })
})
