import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import {
  getBillingConfig,
  getStripe,
  missingBillingConfig,
} from "@/lib/billing/stripe"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// POST /api/billing/portal
//
// Abre o Billing Portal do Stripe, onde o aluno gerencia ou cancela a
// assinatura. Preferimos isso a construir gestão de cartão própria — assim
// nenhum dado de cartão passa pelo Atenis.
//
// O customer vem do estado local do usuário AUTENTICADO, nunca do body.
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
    return NextResponse.json(
      { error: "billing_not_configured", missing: missingBillingConfig() },
      { status: 503 },
    )
  }

  const { data: sub } = await supabase
    .from("subscriptions")
    .select("provider_customer_id")
    .eq("user_id", user.id)
    .maybeSingle()

  const customerId = (sub?.provider_customer_id as string | null) ?? null
  if (!customerId) {
    return NextResponse.json({ error: "no_customer" }, { status: 409 })
  }

  try {
    const stripe = getStripe(config)
    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${config.siteUrl}/dashboard/plano`,
    })
    return NextResponse.json({ url: session.url })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    // O Billing Portal exige uma configuração feita no dashboard do Stripe.
    // Sem ela a API responde erro — devolvemos isso de forma legível em vez
    // de 500 mudo.
    return NextResponse.json({ error: "portal_failed", message }, { status: 502 })
  }
}
