// test/billing/webhook-security.test.ts
//
// O webhook é a ÚNICA fonte de verdade financeira. Se ele aceitar evento
// não verificado, qualquer um POSTa "assinatura ativa" e ganha acesso.
//
// Nenhum destes testes chama a API real do Stripe.

import { describe, it, expect, vi, beforeEach } from "vitest"

let constructShouldThrow = false
let eventToReturn: Record<string, unknown> = {}
const upserts: unknown[] = []
let insertedEventIds: string[] = []
let duplicateInsert = false

vi.mock("@/lib/billing/stripe", async (orig) => {
  const actual = await orig<typeof import("@/lib/billing/stripe")>()
  return {
    ...actual,
    getStripe: () => ({
      webhooks: {
        constructEvent: (_body: string, _sig: string, _secret: string) => {
          if (constructShouldThrow) {
            throw new Error("No signatures found matching the expected signature")
          }
          return eventToReturn
        },
      },
    }),
  }
})

vi.mock("@/lib/supabase/service", () => ({
  getServiceClient: () => ({
    from: () => ({
      insert: async (row: { event_id: string }) => {
        if (duplicateInsert || insertedEventIds.includes(row.event_id)) {
          return { error: { code: "23505", message: "duplicate" } }
        }
        insertedEventIds.push(row.event_id)
        return { error: null }
      },
    }),
  }),
}))

vi.mock("@/lib/billing/subscription", () => ({
  upsertSubscription: async (r: unknown) => {
    upserts.push(r)
    return { ok: true }
  },
  findUserByCustomerId: async () => "aluno-A",
}))

const { POST } = await import("../../app/api/billing/webhook/route")

function req(body: string, sig: string | null) {
  return new Request("http://localhost/api/billing/webhook", {
    method: "POST",
    headers: sig ? { "stripe-signature": sig } : {},
    body,
  })
}

beforeEach(() => {
  constructShouldThrow = false
  eventToReturn = {}
  upserts.length = 0
  insertedEventIds = []
  duplicateInsert = false
  process.env.STRIPE_SECRET_KEY = "sk_test_mock"
  process.env.STRIPE_PRICE_ID = "price_mock"
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_mock"
})

describe("POST /api/billing/webhook — verificação criptográfica", () => {
  it("sem header de assinatura → 400, nada processado", async () => {
    const res = await POST(req("{}", null))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("missing_signature")
    expect(upserts).toHaveLength(0)
  })

  it("assinatura inválida → 400, nada processado", async () => {
    constructShouldThrow = true
    const res = await POST(req(JSON.stringify({ type: "x" }), "t=1,v1=forjada"))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("invalid_signature")
    expect(upserts).toHaveLength(0)
  })

  it("evento forjado NÃO consegue ativar assinatura", async () => {
    constructShouldThrow = true
    const forged = JSON.stringify({
      id: "evt_forjado",
      type: "customer.subscription.updated",
      data: { object: { id: "sub_x", status: "active", customer: "cus_x" } },
    })
    const res = await POST(req(forged, "assinatura-invalida"))
    expect(res.status).toBe(400)
    expect(upserts).toHaveLength(0)
  })

  it("sem STRIPE_WEBHOOK_SECRET recusa tudo em vez de processar sem verificar", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    const res = await POST(req("{}", "qualquer"))
    // O código do erro virou `webhook_not_configured` quando o webhook foi
    // desacoplado de STRIPE_PRICE_ID (que ele nunca usou). O que importa não
    // mudou: 503 e NENHUMA escrita.
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe("webhook_not_configured")
    expect(upserts).toHaveLength(0)
  })

  it("funciona SEM STRIPE_PRICE_ID — webhook não depende do preço", async () => {
    // Antes, faltando o preço a rota respondia 503 a todo evento antes de
    // olhar a assinatura. Com o billing ligado, trocar o preço faria o
    // Atenis parar de processar cancelamento e falha de pagamento em
    // silêncio, enquanto o Stripe seguia cobrando.
    delete process.env.STRIPE_PRICE_ID
    const res = await POST(req("{}", undefined))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("missing_signature")
  })

  it("assinatura válida é processada", async () => {
    eventToReturn = {
      id: "evt_1",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_1",
          status: "active",
          customer: "cus_1",
          cancel_at_period_end: false,
          items: { data: [{ price: { id: "price_1" }, current_period_end: 1800000000 }] },
          metadata: { atenis_user_id: "aluno-A" },
        },
      },
    }
    const res = await POST(req("{}", "sig-valida"))
    expect(res.status).toBe(200)
    expect(upserts).toHaveLength(1)
    const u = upserts[0] as Record<string, unknown>
    expect(u.user_id).toBe("aluno-A")
    expect(u.status).toBe("active")
    expect(u.price_id).toBe("price_1")
  })

  it("subscription.deleted sempre vira canceled", async () => {
    eventToReturn = {
      id: "evt_2",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_1",
          // Mesmo que o Stripe mande 'active' aqui, deleted é cancelamento.
          status: "active",
          customer: "cus_1",
          items: { data: [] },
          metadata: { atenis_user_id: "aluno-A" },
        },
      },
    }
    await POST(req("{}", "sig"))
    expect((upserts[0] as Record<string, unknown>).status).toBe("canceled")
  })

  it("pagamento falho marca past_due", async () => {
    eventToReturn = {
      id: "evt_3",
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_1" } },
    }
    await POST(req("{}", "sig"))
    expect((upserts[0] as Record<string, unknown>).status).toBe("past_due")
  })

  it("replay do mesmo evento é idempotente — não reprocessa", async () => {
    eventToReturn = {
      id: "evt_repetido",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_1", status: "active", customer: "cus_1",
          items: { data: [] }, metadata: { atenis_user_id: "aluno-A" },
        },
      },
    }
    const first = await POST(req("{}", "sig"))
    expect(first.status).toBe(200)
    expect(upserts).toHaveLength(1)

    const second = await POST(req("{}", "sig"))
    expect(second.status).toBe(200)
    expect((await second.json()).duplicate).toBe(true)
    expect(upserts).toHaveLength(1)
  })

  it("evento de tipo irrelevante não mexe na assinatura", async () => {
    eventToReturn = { id: "evt_4", type: "customer.created", data: { object: {} } }
    const res = await POST(req("{}", "sig"))
    expect(res.status).toBe(200)
    expect(upserts).toHaveLength(0)
  })
})
