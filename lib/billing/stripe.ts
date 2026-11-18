// lib/billing/stripe.ts
//
// Configuração e cliente Stripe. SERVER-ONLY.
//
// NUNCA importar de um client component: STRIPE_SECRET_KEY não tem prefixo
// NEXT_PUBLIC_, então o bundler quebraria — mas a intenção fica explícita.
//
// Nada aqui inventa preço, plano ou moeda. Se a configuração não existir,
// os endpoints devolvem um erro claro (`billing_not_configured`) em vez de
// 500 opaco ou de um valor chutado.

import Stripe from "stripe"

export type SubscriptionStatus =
  | "free"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid"
  | "paused"

/** Status em que o aluno tem acesso ao que for pago. */
export const ENTITLED_STATUSES: readonly SubscriptionStatus[] = [
  "trialing",
  "active",
]

export function isEntitled(status: string | null | undefined): boolean {
  return ENTITLED_STATUSES.includes((status ?? "free") as SubscriptionStatus)
}

export interface BillingConfig {
  secretKey: string
  priceId: string
  webhookSecret: string | null
  siteUrl: string
}

/** O que falta configurar. Vazio = pronto. */
export function missingBillingConfig(): string[] {
  const missing: string[] = []
  if (!process.env.STRIPE_SECRET_KEY?.trim()) missing.push("STRIPE_SECRET_KEY")
  if (!process.env.STRIPE_PRICE_ID?.trim()) missing.push("STRIPE_PRICE_ID")
  return missing
}

/**
 * Config completa, ou null se faltar algo. O caller decide o que responder —
 * nunca lança, pra não virar 500.
 */
/**
 * Config MÍNIMA para RECEBER webhook.
 *
 * O webhook não cria checkout, então não precisa de `STRIPE_PRICE_ID` — e
 * exigi-lo acoplava as duas coisas de um jeito perigoso: sem o preço, a rota
 * respondia 503 a TODO evento, antes mesmo de verificar a assinatura. Com o
 * billing ligado, remover ou trocar o preço faria o Atenis parar de
 * processar cancelamentos e falhas de pagamento EM SILÊNCIO, enquanto o
 * Stripe seguia cobrando. Estado de assinatura divergente é pior do que
 * billing desligado.
 *
 * Verificar assinatura e aplicar o evento só depende da chave secreta e do
 * segredo do webhook.
 */
export function getWebhookConfig(): { secretKey: string; webhookSecret: string } | null {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim()
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secretKey || !webhookSecret) return null
  return { secretKey, webhookSecret }
}

export function getBillingConfig(): BillingConfig | null {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim()
  const priceId = process.env.STRIPE_PRICE_ID?.trim()
  if (!secretKey || !priceId) return null
  return {
    secretKey,
    priceId,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET?.trim() || null,
    // URLs de retorno do checkout apontam pro domínio oficial.
    siteUrl:
      process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://www.atenis.com.br",
  }
}

let cached: Stripe | null = null

export function getStripe(config: { secretKey: string }): Stripe {
  if (cached) return cached
  cached = new Stripe(config.secretKey, {
    // Sem apiVersion fixa: usa a da conta, evitando quebrar quando a
    // versão pinada aqui e a da conta divergem.
    typescript: true,
  })
  return cached
}

/** Só pra testes — limpa o cliente memoizado entre casos. */
export function __resetStripeClientForTests(): void {
  cached = null
}
