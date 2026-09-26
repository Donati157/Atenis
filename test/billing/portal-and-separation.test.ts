// test/billing/portal-and-separation.test.ts
//
// 1. Portal exige sessão.
// 2. Assinatura e ROLE são conceitos separados: pagar não vira admin, e
//    nenhum caminho de billing escreve em profiles.role.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"

let currentUser: { id: string } | null = { id: "aluno-A" }
let customerId: string | null = "cus_1"
const portalCreated: unknown[] = []

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: customerId ? { provider_customer_id: customerId } : null,
          }),
        }),
      }),
    }),
  }),
}))

vi.mock("@/lib/billing/stripe", async (orig) => {
  const actual = await orig<typeof import("@/lib/billing/stripe")>()
  return {
    ...actual,
    getStripe: () => ({
      billingPortal: {
        sessions: {
          create: async (args: unknown) => {
            portalCreated.push(args)
            return { url: "https://billing.stripe.test/portal" }
          },
        },
      },
    }),
  }
})

const { POST } = await import("../../app/api/billing/portal/route")

const ROOT = join(import.meta.dirname, "..", "..")
const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

beforeEach(() => {
  currentUser = { id: "aluno-A" }
  customerId = "cus_1"
  portalCreated.length = 0
  process.env.STRIPE_SECRET_KEY = "sk_test_mock"
  process.env.STRIPE_PRICE_ID = "price_mock"
  process.env.NEXT_PUBLIC_SITE_URL = "https://www.atenis.com.br"
})

describe("POST /api/billing/portal", () => {
  it("sem sessão retorna 401", async () => {
    currentUser = null
    const res = await POST()
    expect(res.status).toBe(401)
    expect(portalCreated).toHaveLength(0)
  })

  it("sem customer retorna 409, não 500", async () => {
    customerId = null
    const res = await POST()
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe("no_customer")
  })

  it("usa o customer do usuário autenticado e volta pro domínio oficial", async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    const args = portalCreated[0] as { customer: string; return_url: string }
    expect(args.customer).toBe("cus_1")
    expect(args.return_url).toMatch(/^https:\/\/www\.atenis\.com\.br\//)
  })

  it("sem configuração devolve 503 controlado", async () => {
    delete process.env.STRIPE_SECRET_KEY
    const res = await POST()
    expect(res.status).toBe(503)
    expect((await res.json()).error).toBe("billing_not_configured")
  })
})

describe("assinatura NÃO é role", () => {
  const billingFiles = [
    "app/api/billing/checkout/route.ts",
    "app/api/billing/portal/route.ts",
    "app/api/billing/webhook/route.ts",
    "lib/billing/subscription.ts",
    "lib/billing/stripe.ts",
  ]

  it("nenhum caminho de billing escreve em profiles", () => {
    for (const f of billingFiles) {
      const src = read(f)
      expect(src).not.toMatch(/from\(["']profiles["']\)[\s\S]{0,80}(update|upsert|insert)/)
    }
  })

  it("nenhum caminho de billing atribui role", () => {
    for (const f of billingFiles) {
      const src = read(f)
      expect(src).not.toMatch(/role\s*:\s*["'](admin|professor|leadership|premium)["']/)
    }
  })

  it("a migration separa assinatura de role e bloqueia escrita do cliente", () => {
    const sql = read("scripts/034_subscriptions.sql")
    // tabela própria, não coluna em profiles
    expect(sql).toMatch(/create table if not exists public\.subscriptions/)
    expect(sql).not.toMatch(/alter table public\.profiles/)
    // cliente não escreve
    expect(sql).toMatch(/revoke insert, update, delete on public\.subscriptions from authenticated/)
    expect(sql).toMatch(/revoke insert, update, delete on public\.subscriptions from anon/)
    // sem policy de escrita
    expect(sql).not.toMatch(/for insert with check/)
    expect(sql).not.toMatch(/for update using/)
    // guarda em profundidade
    expect(sql).toMatch(/guard_subscription_writes/)
  })

  it("não armazena dado de cartão", () => {
    const sql = read("scripts/034_subscriptions.sql")
    for (const forbidden of ["card_number", "cvv", "cvc", "exp_month", "exp_year", "pan"]) {
      expect(sql).not.toContain(forbidden)
    }
  })
})

describe("redirect de sucesso não concede acesso", () => {
  it("a página de plano lê o status do banco, não da querystring", () => {
    const src = read("app/dashboard/plano/page.tsx")
    // lê do banco
    expect(src).toMatch(/from\("subscriptions"\)/)
    // o param de checkout NÃO vira status
    expect(src).not.toMatch(/status\s*=\s*["']active["']/)
    expect(src).toMatch(/justReturnedFromCheckout/)
  })

  it("a UI só mostra ativo com status real do backend", () => {
    const src = read("components/billing/plan-client.tsx")
    expect(src).toMatch(/const isActive = status === "active" \|\| status === "trialing"/)
    // não deriva de querystring
    expect(src).not.toMatch(/justReturnedFromCheckout\s*\?\s*true/)
  })
})
