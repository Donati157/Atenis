// test/adaptive/next-step-route.test.ts
//
// O modelo do aluno é dado sensível: diz onde ele tem dificuldade.
// Um aluno não pode ler o de outro; staff pode. A checagem tem que ser
// server-side e ler a role do banco — nunca do request.

import { describe, it, expect, vi, beforeEach } from "vitest"

let currentUser: { id: string } | null = { id: "aluno-A" }
let profileRole: string | null = "student"

function queryFor(table: string) {
  const empty = { data: [], error: null }
  if (table === "profiles") {
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: profileRole ? { role: profileRole } : null }),
        }),
      }),
    }
  }
  // topic_mastery / learning_events — encadeável e "thenable"
  const chain: Record<string, unknown> = {
    then: (resolve: (v: typeof empty) => unknown) => resolve(empty),
  }
  for (const m of ["select", "eq", "not", "order", "limit"]) {
    chain[m] = () => chain
  }
  return chain
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
    from: (t: string) => queryFor(t),
  }),
}))

const { GET } = await import("../../app/api/adaptive/next-step/route")

function call(url: string) {
  return GET(new Request(url))
}

beforeEach(() => {
  currentUser = { id: "aluno-A" }
  profileRole = "student"
})

describe("GET /api/adaptive/next-step", () => {
  it("sem sessão retorna 401", async () => {
    currentUser = null
    const res = await call("http://localhost/api/adaptive/next-step")
    expect(res.status).toBe(401)
  })

  it("aluno lê o próprio modelo", async () => {
    const res = await call("http://localhost/api/adaptive/next-step")
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.recommendation).toBeDefined()
    expect(body.summary).toBeDefined()
  })

  it("aluno NÃO lê o modelo de outro aluno", async () => {
    const res = await call(
      "http://localhost/api/adaptive/next-step?studentId=aluno-B",
    )
    expect(res.status).toBe(403)
  })

  it("professor lê o modelo de um aluno", async () => {
    profileRole = "professor"
    const res = await call(
      "http://localhost/api/adaptive/next-step?studentId=aluno-B",
    )
    expect(res.status).toBe(200)
  })

  it("admin lê o modelo de um aluno", async () => {
    profileRole = "admin"
    const res = await call(
      "http://localhost/api/adaptive/next-step?studentId=aluno-B",
    )
    expect(res.status).toBe(200)
  })

  it("liderança NÃO passa por aqui (is_staff no SQL não inclui leadership)", async () => {
    profileRole = "leadership"
    const res = await call(
      "http://localhost/api/adaptive/next-step?studentId=aluno-B",
    )
    expect(res.status).toBe(403)
  })

  it("pedir o próprio id não exige staff", async () => {
    profileRole = "student"
    const res = await call(
      "http://localhost/api/adaptive/next-step?studentId=aluno-A",
    )
    expect(res.status).toBe(200)
  })

  it("sem evidência, responde no_data em vez de inventar número", async () => {
    const res = await call("http://localhost/api/adaptive/next-step")
    const body = await res.json()
    expect(body.recommendation.kind).toBe("no_data")
    expect(body.recommendation.masteryPercent).toBeNull()
    expect(body.actionable).toBeNull()
  })
})
