import { NextResponse } from "next/server"
import type Stripe from "stripe"
import { getStripe, getWebhookConfig } from "@/lib/billing/stripe"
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
  // Só o necessário pra VERIFICAR e APLICAR o evento. Antes isto chamava
  // `getBillingConfig()`, que exige `STRIPE_PRICE_ID` — um valor que o
  // webhook nunca usa. Resultado: sem o preço, a rota respondia 503 a todo
  // evento antes de olhar a assinatura, e com o billing ligado remover o
  // preço faria o Atenis parar de processar cancelamento e falha de
  // pagamento em silêncio, enquanto o Stripe seguia cobrando.
  const config = getWebhookConfig()
  if (!config) {
    return NextResponse.json({ error: "webhook_not_configured" }, { status: 503 })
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

  // Idempotência: o Stripe reenvia eventos. Registramos o id e ignoramos
  // repetição, pra não reprocessar o mesmo fato duas vezes.
  //
  // A ORDEM IMPORTA, e a versão anterior a tinha errada. Ela gravava o id,
  // processava, e devolvia 500 se o handler falhasse — pedindo reenvio. Só
  // que no reenvio o insert batia na chave única, a rota respondia
  // "duplicate: true" com 200, e o evento NUNCA era processado. Uma falha
  // transitória de banco numa `checkout.session.completed` deixava o aluno
  // pagando sem acesso, em silêncio, para sempre.
  //
  // Agora a marca é DESFEITA quando o handler falha, para que o reenvio do
  // Stripe encontre o caminho livre. A marca continua no lugar no caminho de
  // sucesso, que é onde a idempotência precisa valer.
  const sb = getServiceClient()
  let marked = false
  if (sb) {
    const { error: seenError } = await sb
      .from("billing_events")
      .insert({ event_id: event.id, type: event.type })
    // 23505 = já processado com sucesso antes.
    if (seenError?.code === "23505") {
      return NextResponse.json({ received: true, duplicate: true })
    }
    marked = !seenError
  }

  try {
    await handleEvent(event)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (sb && marked) {
      // Best-effort: se nem isto der, o Stripe ainda registra a falha e o
      // evento fica visível no dashboard dele para reenvio manual.
      await sb
        .from("billing_events")
        .delete()
        .eq("event_id", event.id)
        .then(() => undefined, () => undefined)
    }
    // 500 faz o Stripe reenviar — agora o reenvio de fato reprocessa.
    return NextResponse.json({ error: "handler_failed", message }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}

/**
 * Grava a assinatura e EXPLODE se a gravação falhar.
 *
 * `upsertSubscription` devolve `{ ok: false }` em vez de lançar, e o webhook
 * ignorava esse retorno. Com isso, uma falha transitória de banco numa
 * `customer.subscription.deleted` (por exemplo) era engolida: a rota
 * respondia 200, o Stripe marcava o evento como entregue e nunca reenviava —
 * e o aluno continuava com acesso de uma assinatura cancelada, para sempre.
 *
 * Falha de escrita tem de virar 500: é o único jeito de pedir reenvio. Com a
 * marca de idempotência desfeita no catch, o reenvio de fato reprocessa.
 */
async function mustUpsert(
  record: Parameters<typeof upsertSubscription>[0],
): Promise<void> {
  const r = await upsertSubscription(record)
  if (!r.ok) {
    throw new Error(`upsert_subscription_failed: ${r.error ?? "desconhecido"}`)
  }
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
      await mustUpsert({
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

      await mustUpsert({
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
      await mustUpsert({ user_id: userId, status: "past_due" })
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
