import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import {
  getBillingConfig,
  getStripe,
  missingBillingConfig,
} from "@/lib/billing/stripe"
import { upsertSubscription } from "@/lib/billing/subscription"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// POST /api/billing/checkout
//
// Cria uma Checkout Session hospedada pelo Stripe e devolve a URL.
//
// O CLIENTE NÃO DECIDE NADA. O body é ignorado de propósito:
//   - user_id vem da sessão no servidor, nunca do body;
//   - o Price ID vem de STRIPE_PRICE_ID (env do servidor), nunca do body;
//   - status/entitlement nunca são aceitos do cliente.
// Se aceitássemos `price` do browser, qualquer um assinaria por R$ 0.
export async function POST() {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const config = getBillingConfig()
  if (!config) {
    // Erro controlado e explícito — não 500 obscuro.
    return NextResponse.json(
      { error: "billing_not_configured", missing: missingBillingConfig() },
      { status: 503 },
    )
  }

  try {
    const stripe = getStripe(config)

    // Reaproveita o customer se o aluno já tem um, pra não criar duplicado
    // a cada tentativa de checkout.
    const { data: existing } = await supabase
      .from("subscriptions")
      .select("provider_customer_id")
      .eq("user_id", user.id)
      .maybeSingle()

    let customerId = (existing?.provider_customer_id as string | null) ?? null
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email ?? undefined,
        // Liga o customer ao aluno. O webhook usa isto pra achar o user_id
        // mesmo antes de existir linha em subscriptions.
        metadata: { atenis_user_id: user.id },
      })
      customerId = customer.id
      await upsertSubscription({
        user_id: user.id,
        provider_customer_id: customerId,
        status: "free",
      })
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: config.priceId, quantity: 1 }],
      // Volta pro domínio oficial. A página de sucesso NÃO concede acesso —
      // ela só consulta o estado real (ver app/dashboard/plano/page.tsx).
      success_url: `${config.siteUrl}/dashboard/plano?checkout=done`,
      cancel_url: `${config.siteUrl}/dashboard/plano?checkout=canceled`,
      client_reference_id: user.id,
      metadata: { atenis_user_id: user.id },
      subscription_data: { metadata: { atenis_user_id: user.id } },
    })

    if (!session.url) {
      return NextResponse.json({ error: "checkout_url_missing" }, { status: 502 })
    }
    return NextResponse.json({ url: session.url })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: "checkout_failed", message }, { status: 502 })
  }
}
