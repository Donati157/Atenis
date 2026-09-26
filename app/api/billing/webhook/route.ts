import { NextResponse } from "next/server"
import type Stripe from "stripe"
import { getBillingConfig, getStripe } from "@/lib/billing/stripe"
import { getServiceClient } from "@/lib/supabase/service"
import {
  findUserByCustomerId,
  upsertSubscription,
} from "@/lib/billing/subscription"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// POST /api/billing/webhook
//
// ESTA É A ÚNICA FONTE DE VERDADE FINANCEIRA.
//
// O redirect de sucesso do checkout NÃO concede acesso: `?checkout=done` é
// só navegação, e qualquer pessoa pode digitar isso na barra de endereço.
// O acesso vem daqui, depois de verificar criptograficamente que o evento
// veio mesmo do Stripe.
//
// Sem STRIPE_WEBHOOK_SECRET o endpoint RECUSA tudo. Processar evento não
// verificado deixaria qualquer um POSTar "assinatura ativa".
export async function POST(req: Request) {
  const config = getBillingConfig()
  if (!config) {
    return NextResponse.json({ error: "billing_not_configured" }, { status: 503 })
  }
  if (!config.webhookSecret) {
    return NextResponse.json(
      { error: "webhook_secret_missing" },
      { status: 503 },
    )
  }

  const signature = req.headers.get("stripe-signature")
  if (!signature) {
    return NextResponse.json({ error: "missing_signature" }, { status: 400 })
  }

  // Corpo CRU — `constructEvent` valida o HMAC sobre os bytes exatos.
  // Qualquer reserialização (req.json()) invalidaria a assinatura.
  const rawBody = await req.text()

  let event: Stripe.Event
  try {
    const stripe = getStripe(config)
    event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      config.webhookSecret,
    )
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return NextResponse.json(
      { error: "invalid_signature", message },
      { status: 400 },
    )
  }

  // Idempotência: o Stripe reenvia eventos. Registramos o id processado e
  // ignoramos repetição, pra não reprocessar o mesmo fato duas vezes.
  const sb = getServiceClient()
  if (sb) {
    const { error: seenError } = await sb
      .from("billing_events")
      .insert({ event_id: event.id, type: event.type })
    // 23505 = já processado.
    if (seenError?.code === "23505") {
      return NextResponse.json({ received: true, duplicate: true })
    }
  }

  try {
    await handleEvent(event)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    // 500 faz o Stripe reenviar — é o comportamento desejado numa falha
    // transitória nossa.
    return NextResponse.json({ error: "handler_failed", message }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}

async function handleEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session
      const userId =
        (session.metadata?.atenis_user_id as string | undefined) ??
        (session.client_reference_id as string | undefined) ??
        null
      const customerId = asId(session.customer)
      const subscriptionId = asId(session.subscription)
      if (!userId || !customerId) return
      await upsertSubscription({
        user_id: userId,
        provider_customer_id: customerId,
        provider_subscription_id: subscriptionId,
        // O status real vem no customer.subscription.* que acompanha;
        // aqui só garantimos o vínculo customer↔user.
        status: "active",
      })
      return
    }

    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const sub = event.data.object as Stripe.Subscription
      const customerId = asId(sub.customer)
      if (!customerId) return

      const userId =
        (sub.metadata?.atenis_user_id as string | undefined) ??
        (await findUserByCustomerId(customerId))
      if (!userId) return

      const item = sub.items?.data?.[0]
      const periodEnd =
        (item as unknown as { current_period_end?: number } | undefined)
          ?.current_period_end ??
        (sub as unknown as { current_period_end?: number }).current_period_end ??
        null

      await upsertSubscription({
        user_id: userId,
        provider_customer_id: customerId,
        provider_subscription_id: sub.id,
        // `deleted` sempre vira canceled, independente do status que venha.
        status:
          event.type === "customer.subscription.deleted"
            ? "canceled"
            : (sub.status as never),
        price_id: item?.price?.id ?? null,
        current_period_end: periodEnd
          ? new Date(periodEnd * 1000).toISOString()
          : null,
        cancel_at_period_end: !!sub.cancel_at_period_end,
      })
      return
    }

    case "invoice.payment_failed": {
      const invoice = event.data.object as Stripe.Invoice
      const customerId = asId(invoice.customer)
      if (!customerId) return
      const userId = await findUserByCustomerId(customerId)
      if (!userId) return
      await upsertSubscription({ user_id: userId, status: "past_due" })
      return
    }

    default:
      // Outros eventos são ignorados de propósito.
      return
  }
}

/** Stripe devolve string OU objeto expandido. Normaliza pro id. */
function asId(value: unknown): string | null {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id
    return typeof id === "string" ? id : null
  }
  return null
}
