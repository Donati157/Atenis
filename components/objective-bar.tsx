"use client"

// components/objective-bar.tsx
//
// Faixa compacta com o OBJETIVO da sessão e a PRONTIDÃO para ele.
//
// É o que substitui o "Dia X de Y" como forma de o aluno saber onde está.
// A unidade do Método Atenis é o objetivo, não o cronograma.
//
// Deliberadamente NÃO mostra: mastery por skill, pesos, confiança,
// evidence keys, mapa de pré-requisitos. Isso é raciocínio interno do
// Atenis — alimenta a IA, o professor e o adaptativo, não a tela do aluno.

import { useEffect, useState } from "react"
import { Target } from "lucide-react"
import { cn } from "@/lib/utils"

interface Readiness {
  objective: string | null
  percent: number | null
  status: "no_objective" | "no_evidence" | "building" | "ready"
  label: string
  displayName: string | null
  evidenceCount: number
}

interface Props {
  threadId: string | null
  /** Muda a cada turno pra forçar releitura da prontidão. */
  refreshKey?: number
  className?: string
}

export function ObjectiveBar({ threadId, refreshKey = 0, className }: Props) {
  const [data, setData] = useState<Readiness | null>(null)

  useEffect(() => {
    if (!threadId) {
      setData(null)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(
          `/api/adaptive/readiness?threadId=${encodeURIComponent(threadId)}`,
        )
        if (!res.ok) return
        const json = (await res.json()) as Readiness
        if (!cancelled) setData(json)
      } catch {
        // prontidão é informativa; falhar aqui não pode atrapalhar o estudo
      }
    })()
    return () => {
      cancelled = true
    }
  }, [threadId, refreshKey])

  if (!data || !data.objective) return null

  const pct = data.percent
  const ready = data.status === "ready"

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border border-border/60 bg-card/50 px-3 py-2",
        ready && "border-green-500/40 bg-green-500/5",
        className,
      )}
    >
      <Target
        className={cn("h-4 w-4 shrink-0", ready ? "text-green-500" : "text-accent")}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {data.displayName}
        </p>
        <p className="truncate text-xs text-muted-foreground">{data.label}</p>
      </div>
      {pct !== null && (
        <div className="flex shrink-0 items-center gap-2">
          {/* Barra simples — sem gráfico, sem dashboard. */}
          <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:block">
            <div
              className={cn(
                "h-full rounded-full transition-all",
                ready ? "bg-green-500" : "bg-accent",
              )}
              style={{ width: `${pct}%` }}
            />
          </div>
          <span
            className={cn(
              "text-sm font-semibold tabular-nums",
              ready ? "text-green-500" : "text-accent",
            )}
          >
            {pct}%
          </span>
        </div>
      )}
    </div>
  )
}
