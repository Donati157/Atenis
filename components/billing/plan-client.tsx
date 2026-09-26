"use client"

// components/billing/plan-client.tsx
//
// UI do plano. Mostra o estado que veio do BANCO — nunca deduz assinatura
// a partir da querystring.
//
// Não há preço escrito aqui de propósito: o valor e o nome comercial vivem
// no Price do Stripe (STRIPE_PRICE_ID), que é a fonte de verdade comercial.
// Inventar "R$ 29,90" na UI criaria divergência com o que é cobrado.

import { useState } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { AlertCircle, CheckCircle2, ExternalLink, Loader2 } from "lucide-react"

interface Props {
  status: string
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  hasCustomer: boolean
  notConfigured: boolean
  justReturnedFromCheckout: boolean
  checkoutCanceled: boolean
}

const LABEL: Record<string, string> = {
  free: "Gratuito",
  trialing: "Período de teste",
  active: "Ativo",
  past_due: "Pagamento em atraso",
  canceled: "Cancelado",
  incomplete: "Pagamento incompleto",
  incomplete_expired: "Pagamento expirado",
  unpaid: "Não pago",
  paused: "Pausado",
}

function fmt(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" })
}

export function PlanClient({
  status,
  currentPeriodEnd,
  cancelAtPeriodEnd,
  hasCustomer,
  notConfigured,
  justReturnedFromCheckout,
  checkoutCanceled,
}: Props) {
  const [loading, setLoading] = useState<"checkout" | "portal" | null>(null)
  const [error, setError] = useState<string | null>(null)

  const isActive = status === "active" || status === "trialing"
  const periodEnd = fmt(currentPeriodEnd)

  async function go(kind: "checkout" | "portal") {
    setLoading(kind)
    setError(null)
    try {
      const res = await fetch(`/api/billing/${kind}`, { method: "POST" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(
          json.error === "billing_not_configured"
            ? "A assinatura ainda não está configurada. Fale com a equipe."
            : json.error === "no_customer"
              ? "Você ainda não tem uma assinatura para gerenciar."
              : json.message || "Não consegui abrir agora. Tente de novo.",
        )
        return
      }
      if (json.url) window.location.href = json.url
    } catch {
      setError("Falha de rede. Tente de novo.")
    } finally {
      setLoading(null)
    }
  }

  return (
    <div className="space-y-4">
      {/* Aviso pós-checkout. Deixa explícito que o acesso é confirmado pelo
          servidor, e não por ter voltado do checkout. */}
      {justReturnedFromCheckout && !isActive && (
        <div className="rounded-lg border border-accent/40 bg-accent/5 px-4 py-3 text-sm">
          Pagamento recebido. A confirmação chega em alguns segundos — atualize
          esta página.
        </div>
      )}
      {checkoutCanceled && (
        <div className="rounded-lg border border-border/60 bg-card/50 px-4 py-3 text-sm text-muted-foreground">
          Checkout cancelado. Nada foi cobrado.
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Seu plano</CardTitle>
            <Badge variant={isActive ? "default" : "secondary"}>
              {LABEL[status] ?? "Desconhecido"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {isActive ? (
            <div className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
              <div>
                <p className="text-foreground/90">
                  Sua assinatura está ativa.
                  {cancelAtPeriodEnd &&
                    " Ela será encerrada no fim do período atual."}
                </p>
                {periodEnd && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {cancelAtPeriodEnd ? "Acesso até" : "Renova em"} {periodEnd}
                  </p>
                )}
              </div>
            </div>
          ) : status === "past_due" || status === "unpaid" ? (
            <div className="flex items-start gap-2 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <p className="text-foreground/90">
                Houve um problema com o último pagamento. Atualize seus dados
                para manter o acesso.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Você está no plano gratuito.
            </p>
          )}

          {notConfigured ? (
            <p className="text-xs text-muted-foreground">
              A assinatura ainda não está disponível.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!isActive && (
                <Button onClick={() => go("checkout")} disabled={loading !== null}>
                  {loading === "checkout" ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Abrindo…
                    </>
                  ) : (
                    "Assinar"
                  )}
                </Button>
              )}
              {hasCustomer && (
                <Button
                  variant="outline"
                  onClick={() => go("portal")}
                  disabled={loading !== null}
                >
                  {loading === "portal" ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Abrindo…
                    </>
                  ) : (
                    <>
                      Gerenciar assinatura
                      <ExternalLink className="h-3.5 w-3.5" />
                    </>
                  )}
                </Button>
              )}
            </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </CardContent>
      </Card>
    </div>
  )
}
