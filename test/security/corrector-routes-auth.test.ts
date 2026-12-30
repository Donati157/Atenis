// HOTFIX — corretores ENEM/AP/GCD exigem sessão (dez/2026).
//
// Em produção (3d49f29) as cinco rotas chamavam o modelo sem sessão: qualquer
// pessoa na internet gastava a OPENAI_API_KEY do Atenis. Este teste executa
// cada rota de verdade (POST importado) com o Supabase e o modelo simulados e
// prova, por comportamento e não por leitura de código:
//   1. sem sessão → 401 e NENHUMA chamada ao modelo;
//   2. falha de autenticação (erro do Supabase, exceção, sessão com erro) →
//      401, nunca acesso;
//   3. aluno, professor e admin autenticados continuam com acesso (200 e o
//      modelo é chamado), como antes.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { apRubrics } from "@/lib/ap-rubric"

type AuthMode =
  | { kind: "user"; role: string }
  | { kind: "none" }
  | { kind: "error-with-user" }
  | { kind: "getUser-throws" }
  | { kind: "createClient-throws" }

let auth: AuthMode = { kind: "none" }
const modelCalls: unknown[] = []

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (auth.kind === "createClient-throws") throw new Error("supabase indisponível")
    return {
      auth: {
        getUser: async () => {
          if (auth.kind === "getUser-throws") throw new Error("rede caiu")
          if (auth.kind === "none") return { data: { user: null }, error: null }
          if (auth.kind === "error-with-user")
            // Erro do Supabase mesmo trazendo um usuário (token expirado/
            // inválido): erro NUNCA vira acesso.
            return { data: { user: { id: "u-expirado" } }, error: { message: "JWT expired", status: 401 } }
          return { data: { user: { id: `u-${auth.role}`, user_metadata: { role: auth.role } } }, error: null }
        },
      },
    }
  },
}))

vi.mock("@ai-sdk/openai", () => ({ openai: () => ({ modelId: "mock" }) }))
vi.mock("ai", async (orig) => ({
  ...(await orig<typeof import("ai")>()),
  generateObject: async (args: unknown) => {
    modelCalls.push(args)
    return { object: {} }
  },
}))

const RUBRIC = apRubrics[0].id
const ROUTES: Array<{ name: string; load: () => Promise<{ POST: (r: Request) => Promise<Response> }>; body: object }> = [
  { name: "enem/analyze", load: () => import("@/app/api/enem/analyze/route"), body: { essay: "Texto da redação.", theme: "Tema" } },
  { name: "ap/analyze", load: () => import("@/app/api/ap/analyze/route"), body: { essay: "Essay text.", rubricId: RUBRIC } },
  { name: "ap/correct-part", load: () => import("@/app/api/ap/correct-part/route"), body: { text: "Paragraph.", part: "thesis", rubricId: RUBRIC } },
  { name: "gcd/analyze", load: () => import("@/app/api/gcd/analyze/route"), body: { essay: "Essay text." } },
  { name: "gcd/correct-part", load: () => import("@/app/api/gcd/correct-part/route"), body: { text: "Paragraph.", part: "intro" } },
]

const post = (body: object) =>
  new Request("http://localhost/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

beforeEach(() => {
  modelCalls.length = 0
  vi.spyOn(console, "error").mockImplementation(() => {})
})

describe.each(ROUTES)("$name", ({ load, body }) => {
  const denied: AuthMode[] = [
    { kind: "none" },
    { kind: "error-with-user" },
    { kind: "getUser-throws" },
    { kind: "createClient-throws" },
  ]
  for (const mode of denied) {
    it(`recusa (${mode.kind}) com 401 antes de qualquer chamada ao modelo`, async () => {
      auth = mode
      const { POST } = await load()
      const res = await POST(post(body))
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: "unauthorized" })
      expect(modelCalls).toHaveLength(0)
    })
  }

  it("recusa sem sessão mesmo com corpo inválido (o portão vem antes da validação)", async () => {
    auth = { kind: "none" }
    const { POST } = await load()
    const res = await POST(new Request("http://localhost/api/x", { method: "POST", body: "{" }))
    expect(res.status).toBe(401)
    expect(modelCalls).toHaveLength(0)
  })

  for (const role of ["student", "professor", "admin"]) {
    it(`${role} autenticado continua com acesso (200, modelo chamado uma vez)`, async () => {
      auth = { kind: "user", role }
      const { POST } = await load()
      const res = await POST(post(body))
      expect(res.status).toBe(200)
      expect(modelCalls).toHaveLength(1)
    })
  }
})
