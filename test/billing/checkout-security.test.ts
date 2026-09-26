// test/billing/checkout-security.test.ts
//
// Invariantes de segurança do checkout. Nenhum destes testes toca a API
// real do Stripe nem cobra cartão — o provider é mockado.
//
// O que precisa valer:
//   - endpoint financeiro exige sessão;
//   - o PREÇO vem do servidor, nunca do body (senão qualquer um assina por 0);
//   - o user_id vem da sessão, nunca do body;
//   - falta de configuração devolve erro controlado, não 500 obscuro.

import { describe, it, expect, vi, beforeEach } from "vitest"

let currentUser: { id: string; email: string } | null = {
  id: "aluno-A",
  email: "a@example.invalid",
}
let existingCustomer: string | null = null
const created: { sessions: unknown[]; customers: unknown[] } = {
  sessions: [],
  customers: [],
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: currentUser }, error: null }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: existingCustomer
              ? { provider_customer_id: existingCustomer }
              : null,
          }),
        }),
      }),
    }),
  }),
}))

vi.mock("@/lib/billing/subscription", () => ({
  upsertSubscription: async () => ({ ok: true }),
  findUserByCustomerId: async () => null,
}))

vi.mock("@/lib/billing/stripe", async (orig) => {
  const actual = await orig<typeof import("@/lib/billing/stripe")>()
  return {
    ...actual,
    getStripe: () => ({
      customers: {
        create: async (args: unknown) => {
          created.customers.push(args)
          return { id: "cus_mock" }
        },
      },
      checkout: {
        sessions: {
          create: async (args: unknown) => {
            created.sessions.push(args)
            return { url: "https://checkout.stripe.test/session" }
          },
        },
      },
    }),
  }
})

const { POST } = await import("../../app/api/billing/checkout/route")

function reqWithBody(body: unknown) {
  return new Request("http://localhost/api/billing/checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  currentUser = { id: "aluno-A", email: "a@example.invalid" }
  existingCustomer = null
  created.sessions.length = 0
  created.customers.length = 0
  process.env.STRIPE_SECRET_KEY = "sk_test_mock"
  process.env.STRIPE_PRICE_ID = "price_from_server"
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.atenis.com.br"
})

describe("POST /api/billing/checkout", () => {
  it("sem sessão retorna 401 e não cria nada no provider", async () => {
    currentUser = null
    const res = await POST()
    expect(res.status).toBe(401)
    expect(created.sessions).toHaveLength(0)
    expect(created.customers).toHaveLength(0)
  })

  it("usa o Price ID do SERVIDOR, não o que o cliente mandar", async () => {
    // O handler nem lê o body — mas se um dia ler, este teste quebra.
    void reqWithBody({ price: "price_gratuito_forjado", amount: 0 })
    const res = await POST()
    expect(res.status).toBe(200)
    const session = created.sessions[0] as {
      line_items: Array<{ price: string }>
    }
    expect(session.line_items[0].price).toBe("price_from_server")
    expect(JSON.stringify(session)).not.toContain("price_gratuito_forjado")
  })

  it("o user_id vem da sessão, não do body", async () => {
    void reqWithBody({ user_id: "outro-aluno", role: "premium" })
    await POST()
    const session = created.sessions[0] as {
      client_reference_id: string
      metadata: Record<string, string>
    }
    expect(session.client_reference_id).toBe("aluno-A")
    expect(session.metadata.atenis_user_id).toBe("aluno-A")
    expect(JSON.stringify(session)).not.toContain("outro-aluno")
  })

  it("não aceita status/entitlement vindo do cliente", async () => {
    void reqWithBody({ subscription_status: "active", entitled: true })
    await POST()
    const raw = JSON.stringify(created.sessions[0])
    expect(raw).not.toContain("subscription_status")
    expect(raw).not.toContain("entitled")
  })

  it("retorna para o domínio oficial", async () => {
    await POST()
    const s = created.sessions[0] as { success_url: string; cancel_url: string }
    expect(s.success_url).toMatch(/^https:\/\/www\.atenis\.com\.br\//)
    expect(s.cancel_url).toMatch(/^https:\/\/www\.atenis\.com\.br\//)
  })

  it("reusa o customer existente em vez de criar duplicado", async () => {
    existingCustomer = "cus_existente"
    await POST()
    expect(created.customers).toHaveLength(0)
    const s = created.sessions[0] as { customer: string }
    expect(s.customer).toBe("cus_existente")
  })

  it("sem configuração devolve 503 controlado, não 500", async () => {
    delete process.env.STRIPE_PRICE_ID
    const res = await POST()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.error).toBe("billing_not_configured")
    expect(body.missing).toContain("STRIPE_PRICE_ID")
    expect(created.sessions).toHaveLength(0)
  })

  it("o erro de configuração não vaza o valor da secret", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_valor_secreto_aqui"
    delete process.env.STRIPE_PRICE_ID
    const res = await POST()
    const raw = JSON.stringify(await res.json())
    expect(raw).not.toContain("sk_test_valor_secreto_aqui")
  })
})
