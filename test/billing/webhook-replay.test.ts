// REENVIO DO MESMO EVENTO, com falha transitória no meio.
//
// Os outros testes de webhook leem o código. Este EXECUTA a rota três vezes
// com o mesmo evento, contra um banco falso com estado, e verifica o que
// acontece de verdade:
//
//   1ª entrega: a escrita falha (falha transitória) → 500, nada gravado,
//      e a marca de idempotência NÃO pode ficar para trás;
//   2ª entrega (reenvio do Stripe): tem de REPROCESSAR e gravar;
//   3ª entrega (reenvio após sucesso): tem de ser DESCARTADA, sem gravar
//      de novo.
//
// Era exatamente aqui que estava o bug: a marca era gravada antes de
// processar e nunca removida, então o reenvio da etapa 2 era tratado como
// duplicado. O aluno pagava e ficava sem acesso, em silêncio, para sempre.

import { describe, it, expect, vi, beforeEach } from "vitest"

/** Estado do "banco". Reiniciado a cada teste. */
let eventIds: string[] = []
let subscriptions: Array<Record<string, unknown>> = []
/** Quantas vezes a próxima escrita de assinatura deve falhar. */
let upsertFailures = 0

vi.mock("@/lib/billing/stripe", async (orig) => {
  const actual = await orig<typeof import("@/lib/billing/stripe")>()
  return {
    ...actual,
    getStripe: () => ({
      webhooks: {
        constructEvent: (body: string) => JSON.parse(body),
      },
    }),
  }
})

vi.mock("@/lib/supabase/service", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "billing_events") {
        return {
          insert: async (row: { event_id: string }) => {
            if (eventIds.includes(row.event_id)) {
              return { error: { code: "23505", message: "duplicate" } }
            }
            eventIds.push(row.event_id)
            return { error: null }
          },
          delete: () => ({
            eq: (_col: string, value: string) => {
              eventIds = eventIds.filter((id) => id !== value)
              return Promise.resolve({ error: null })
            },
          }),
        }
      }
      // subscriptions
      return {
        upsert: async (row: Record<string, unknown>) => {
          if (upsertFailures > 0) {
            upsertFailures--
            return { error: { code: "57014", message: "statement timeout" } }
          }
          subscriptions = subscriptions.filter((s) => s.user_id !== row.user_id)
          subscriptions.push(row)
          return { error: null }
        },
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: null }) }),
        }),
      }
    },
  }),
}))

const EVENTO = {
  id: "evt_reenvio_1",
  type: "customer.subscription.deleted",
  data: {
    object: {
      id: "sub_123",
      customer: "cus_123",
      status: "canceled",
      metadata: { atenis_user_id: "user-abc" },
      items: { data: [{ price: { id: "price_1" }, current_period_end: 1800000000 }] },
      cancel_at_period_end: false,
    },
  },
}

async function entregar() {
  const { POST } = await import("@/app/api/billing/webhook/route")
  return POST(
    new Request("https://www.atenis.com.br/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=qualquer" },
      body: JSON.stringify(EVENTO),
    }),
  )
}

beforeEach(() => {
  eventIds = []
  subscriptions = []
  upsertFailures = 0
  process.env.STRIPE_SECRET_KEY = "sk_test_fake_para_teste"
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_fake_para_teste"
  delete process.env.STRIPE_PRICE_ID // o webhook não depende do preço
  vi.resetModules()
})

describe("reenvio do mesmo evento após falha transitória", () => {
  it("1ª entrega: escrita falha → 500 e NADA gravado", async () => {
    upsertFailures = 1
    const res = await entregar()
    expect(res.status).toBe(500)
    expect(subscriptions).toHaveLength(0)
  })

  it("a marca de idempotência NÃO fica para trás quando o handler falha", async () => {
    upsertFailures = 1
    await entregar()
    // Se sobrasse, o reenvio seria tratado como duplicado e o evento morreria.
    expect(eventIds).not.toContain("evt_reenvio_1")
  })

  it("2ª entrega (reenvio do Stripe): REPROCESSA e grava", async () => {
    upsertFailures = 1
    const primeira = await entregar()
    expect(primeira.status).toBe(500)

    const segunda = await entregar()
    expect(segunda.status).toBe(200)
    expect(await segunda.json()).toMatchObject({ received: true })
    expect(subscriptions).toHaveLength(1)
    expect(subscriptions[0]).toMatchObject({ user_id: "user-abc", status: "canceled" })
  })

  it("3ª entrega (após sucesso): DESCARTADA, sem gravar de novo", async () => {
    upsertFailures = 1
    await entregar()
    await entregar()
    expect(subscriptions).toHaveLength(1)

    const terceira = await entregar()
    expect(terceira.status).toBe(200)
    expect(await terceira.json()).toMatchObject({ duplicate: true })
    expect(subscriptions).toHaveLength(1)
  })

  it("falha persistente continua pedindo reenvio, nunca 200 falso", async () => {
    upsertFailures = 3
    for (let i = 0; i < 3; i++) {
      const r = await entregar()
      expect(r.status, `entrega ${i + 1}`).toBe(500)
    }
    expect(subscriptions).toHaveLength(0)
    // E depois que o banco volta, o reenvio seguinte funciona.
    const final = await entregar()
    expect(final.status).toBe(200)
    expect(subscriptions).toHaveLength(1)
  })
})

describe("cancelamento e falha de pagamento atualizam o acesso", () => {
  it("subscription.deleted grava status canceled", async () => {
    await entregar()
    expect(subscriptions[0]).toMatchObject({ status: "canceled" })
  })
})
