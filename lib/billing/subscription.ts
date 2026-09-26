// lib/billing/subscription.ts
//
// Leitura e escrita do estado local da assinatura. SERVER-ONLY.
//
// A escrita usa service role porque a 034 revogou INSERT/UPDATE/DELETE de
// `authenticated` e instalou trigger de guarda — só o servidor grava, e
// só a partir de webhook com assinatura verificada.

import { getServiceClient } from "@/lib/supabase/service"
import type { SubscriptionStatus } from "@/lib/billing/stripe"

export interface SubscriptionRecord {
  user_id: string
  provider: string
  provider_customer_id: string | null
  provider_subscription_id: string | null
  status: SubscriptionStatus
  price_id: string | null
  current_period_end: string | null
  cancel_at_period_end: boolean
}

/** Estado default de quem nunca assinou. Não é erro — é "free". */
export function freeSubscription(userId: string): SubscriptionRecord {
  return {
    user_id: userId,
    provider: "stripe",
    provider_customer_id: null,
    provider_subscription_id: null,
    status: "free",
    price_id: null,
    current_period_end: null,
    cancel_at_period_end: false,
  }
}

/**
 * Grava/atualiza o estado. Só deve ser chamada a partir do webhook
 * verificado ou de um caminho server-side confiável.
 */
export async function upsertSubscription(
  record: Partial<SubscriptionRecord> & { user_id: string },
): Promise<{ ok: boolean; error?: string }> {
  const sb = getServiceClient()
  if (!sb) return { ok: false, error: "service_role_not_configured" }

  const { error } = await sb.from("subscriptions").upsert(
    { ...record, updated_at: new Date().toISOString() },
    { onConflict: "user_id" },
  )
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}

/** Resolve o user_id do Atenis a partir do customer do provider. */
export async function findUserByCustomerId(
  customerId: string,
): Promise<string | null> {
  const sb = getServiceClient()
  if (!sb) return null
  const { data } = await sb
    .from("subscriptions")
    .select("user_id")
    .eq("provider_customer_id", customerId)
    .maybeSingle()
  return (data?.user_id as string | undefined) ?? null
}
