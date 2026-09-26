// app/dashboard/plano/page.tsx
//
// Estado REAL da assinatura do aluno.
//
// Lê do banco (RLS `sub_select_own` garante que é o próprio registro) — não
// da querystring. `?checkout=done` só muda uma mensagem de aviso; ele NUNCA
// concede acesso. Quem concede é o webhook verificado.

import { redirect } from "next/navigation"
import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { createClient } from "@/lib/supabase/server"
import { PlanClient } from "@/components/billing/plan-client"
import { missingBillingConfig } from "@/lib/billing/stripe"

export const dynamic = "force-dynamic"

export default async function PlanoPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string }>
}) {
  const params = await searchParams
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login?next=/dashboard/plano")

  // Fonte de verdade: o banco. Se a 034 ainda não rodou, a query falha e
  // tratamos como "free" em vez de quebrar a página.
  let status = "free"
  let currentPeriodEnd: string | null = null
  let cancelAtPeriodEnd = false
  let hasCustomer = false
  try {
    const { data } = await supabase
      .from("subscriptions")
      .select("status, current_period_end, cancel_at_period_end, provider_customer_id")
      .eq("user_id", user.id)
      .maybeSingle()
    if (data) {
      status = (data.status as string) ?? "free"
      currentPeriodEnd = (data.current_period_end as string | null) ?? null
      cancelAtPeriodEnd = !!data.cancel_at_period_end
      hasCustomer = !!data.provider_customer_id
    }
  } catch {
    // tabela ausente → segue como free
  }

  const notConfigured = missingBillingConfig().length > 0

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border/50 bg-background/80 backdrop-blur sticky top-0 z-40">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            Voltar
          </Link>
          <span className="text-xs text-muted-foreground">Seu plano</span>
        </div>
      </header>

      <div className="mx-auto max-w-3xl px-4 py-8">
        <PlanClient
          status={status}
          currentPeriodEnd={currentPeriodEnd}
          cancelAtPeriodEnd={cancelAtPeriodEnd}
          hasCustomer={hasCustomer}
          notConfigured={notConfigured}
          justReturnedFromCheckout={params.checkout === "done"}
          checkoutCanceled={params.checkout === "canceled"}
        />
      </div>
    </div>
  )
}
