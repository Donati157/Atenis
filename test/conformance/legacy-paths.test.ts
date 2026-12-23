// CAMINHO PEDAGÓGICO FORA DA CONSTITUIÇÃO — Sessão Guiada (Runtime vNext).
// Desligada por padrão: a rota responde 404 antes de autenticar/chamar
// modelo, e nada aponta para ela. Religar é uma decisão explícita (env).
import { describe, it, expect, afterEach } from "vitest"
import { vnextSessionEnabled } from "@/lib/skill/legacy-paths"

afterEach(() => {
  delete process.env.ATENIS_VNEXT_SESSION_ENABLED
})

describe("Sessão Guiada (vNext) fora da constituição", () => {
  it("desligada por padrão; só 'true' explícito liga", () => {
    expect(vnextSessionEnabled({})).toBe(false)
    expect(vnextSessionEnabled({ ATENIS_VNEXT_SESSION_ENABLED: "1" })).toBe(false)
    expect(vnextSessionEnabled({ ATENIS_VNEXT_SESSION_ENABLED: "true" })).toBe(true)
  })

  it("POST /api/vnext/session sem a flag: 404, sem tocar em auth nem modelo", async () => {
    // Valores fictícios só para o módulo carregar; a rota nem chega a usá-los.
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://localhost:54321"
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "chave-ficticia-de-teste"
    const { POST } = await import("../../app/api/vnext/session/route")
    const res = await POST(
      new Request("http://localhost/api/vnext/session", { method: "POST", body: JSON.stringify({ topic: "x" }) }),
    )
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "not-enabled" })
  })
})
