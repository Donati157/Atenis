// test/security/chat-auth.test.ts
//
// P0 — /api/chat estava aberto na internet: POST sem sessão retornava
// HTTP 200 e fazia streaming, queimando a OPENAI_API_KEY.
//
// Estes testes provam três coisas, sem subir servidor:
//   1. sem sessão → 401
//   2. sem sessão → streamText NUNCA é chamado (nenhuma chamada paga)
//   3. com sessão → o fluxo normal segue e streamText é chamado
//
// O ponto (2) é o que importa de verdade: não basta responder 401 depois
// de já ter pago pela chamada ao provider.

import { describe, it, expect, vi, beforeEach } from "vitest"

const streamTextMock = vi.fn()
const getUserMock = vi.fn()

// Mock do provider de IA. toUIMessageStreamResponse devolve uma Response
// qualquer — o que testamos é SE foi chamado, não o conteúdo.
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>()
  return {
    ...actual,
    streamText: (...args: unknown[]) => {
      streamTextMock(...args)
      return {
        toUIMessageStreamResponse: () =>
          new Response("stream", { status: 200, headers: {} }),
      }
    },
    convertToModelMessages: async () => [],
    consumeStream: actual.consumeStream,
  }
})

vi.mock("@ai-sdk/openai", () => ({
  openai: (modelId: string) => ({ modelId }),
}))

// Mock do client Supabase server-side. O query builder é encadeável e
// "thenable", então qualquer combinação de .select().eq().order().limit()
// resolve para uma lista vazia — o suficiente pro fluxo do route seguir.
function queryBuilder(): Record<string, unknown> {
  const result = { data: [], error: null }
  const chain: Record<string, unknown> = {
    then: (resolve: (v: typeof result) => unknown) => resolve(result),
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
  }
  for (const m of ["select", "eq", "order", "limit", "lte", "gte", "in"]) {
    chain[m] = () => chain
  }
  return chain
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: getUserMock },
    from: () => ({
      ...queryBuilder(),
      upsert: async () => ({ error: null }),
      insert: async () => ({ error: null }),
      delete: () => queryBuilder(),
    }),
  }),
}))

const { POST } = await import("../../app/api/chat/route")

function chatRequest(body: unknown): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

const VALID_BODY = {
  messages: [
    { role: "user", parts: [{ type: "text", text: "oi" }] },
  ],
}

beforeEach(() => {
  streamTextMock.mockClear()
  getUserMock.mockReset()
})

describe("POST /api/chat — auth gate", () => {
  it("retorna 401 quando não há sessão", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: null })
    const res = await POST(chatRequest(VALID_BODY))
    expect(res.status).toBe(401)
  })

  it("NÃO chama o provider de IA quando não há sessão", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: null })
    await POST(chatRequest(VALID_BODY))
    // O gate precisa acontecer ANTES de qualquer chamada paga.
    expect(streamTextMock).not.toHaveBeenCalled()
  })

  it("retorna 401 e não chama o provider quando getUser falha", async () => {
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: { message: "invalid jwt" },
    })
    const res = await POST(chatRequest(VALID_BODY))
    expect(res.status).toBe(401)
    expect(streamTextMock).not.toHaveBeenCalled()
  })

  it("com sessão válida, segue o fluxo e chama o provider", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "11111111-1111-1111-1111-111111111111" } },
      error: null,
    })
    const res = await POST(chatRequest(VALID_BODY))
    expect(res.status).toBe(200)
    expect(streamTextMock).toHaveBeenCalledTimes(1)
  })

  it("não vaza corpo de erro com dados quando rejeita", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: null })
    const res = await POST(chatRequest(VALID_BODY))
    const body = await res.json()
    expect(body).toEqual({ error: "unauthorized" })
  })
})
