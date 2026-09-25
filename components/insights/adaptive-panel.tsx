// components/insights/adaptive-panel.tsx
//
// Mostra o ciclo adaptativo com dados reais: o que foi observado, o estado
// do modelo do aluno, e a próxima ação — com a justificativa.
//
// Usado na página de progresso do aluno (visão do professor) e reutilizável
// na visão do próprio aluno.
//
// Regra dura: sem evidência, diz "ainda não há evidências suficientes".
// Não inventa porcentagem, não preenche gráfico com zero pra parecer cheio.

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Progress } from "@/components/ui/progress"
import { AlertCircle, ArrowRight, CheckCircle2, Target } from "lucide-react"
import { masteryPercent } from "@/lib/spaced-repetition"
import type {
  MasteryRow,
  Recommendation,
  StudentSnapshot,
} from "@/lib/adaptive/recommendation"

export interface EvidenceItem {
  subject: string | null
  topic: string | null
  correct: boolean | null
  created_at: string
  metadata?: Record<string, unknown> | null
}

interface Props {
  recommendation: Recommendation
  summary: StudentSnapshot
  recentEvidence: EvidenceItem[]
  /** Muda o texto pra 2ª pessoa quando é o próprio aluno vendo. */
  audience?: "staff" | "student"
}

function fmtDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })
}

function sourceLabel(metadata?: Record<string, unknown> | null): string {
  const src = metadata?.source
  if (src === "study-session") return "Sessão guiada"
  if (src === "chat") return "Conversa"
  if (src === "practice-exam") return "Simulado"
  return "Atividade"
}

function TopicRow({ row }: { row: MasteryRow }) {
  const pct = masteryPercent(row.box)
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="truncate">
          {row.topic}
          <span className="text-muted-foreground"> · {row.subject}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {pct}% · {row.times_correct}/{row.times_seen}
        </span>
      </div>
      <Progress value={pct} className="h-1.5" />
    </div>
  )
}

export function AdaptivePanel({
  recommendation,
  summary,
  recentEvidence,
  audience = "staff",
}: Props) {
  const isStudent = audience === "student"
  const noData = recommendation.kind === "no_data" && summary.totalTopics === 0

  if (noData) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Modelo de aprendizagem</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Ainda não há evidências suficientes
            {isStudent ? " sobre o seu aprendizado" : " sobre este aluno"}. O
            modelo é construído a partir de respostas avaliadas na Sessão
            Guiada e de exercícios no chat — conversa sozinha não gera
            evidência.
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      {/* PRÓXIMA AÇÃO + POR QUÊ */}
      <Card className="border-accent/40 bg-accent/5">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Target className="h-4 w-4 text-accent" />
            {isStudent ? "Seu próximo passo" : "Prioridade recomendada"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {recommendation.topic ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="default">{recommendation.topic}</Badge>
              <span className="text-sm text-muted-foreground">
                {recommendation.subject}
              </span>
              {recommendation.masteryPercent !== null && (
                <span className="text-xs text-muted-foreground">
                  domínio {recommendation.masteryPercent}%
                </span>
              )}
            </div>
          ) : null}

          {/* A justificativa: evidência → estado → ação. Não é o
              raciocínio do modelo; sai de dados estruturados. */}
          <dl className="space-y-2 text-sm">
            <div className="flex gap-2">
              <dt className="shrink-0 text-muted-foreground">Observado:</dt>
              <dd className="text-foreground/90">{recommendation.reason.observed}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="shrink-0 text-muted-foreground">Estado:</dt>
              <dd className="text-foreground/90">{recommendation.reason.state}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="shrink-0 text-muted-foreground">Ação:</dt>
              <dd className="font-medium text-foreground">
                {recommendation.reason.action}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        {/* DIFICULDADES */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertCircle className="h-4 w-4 text-amber-500" />
              Dificuldades atuais
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {summary.struggles.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nenhum tópico frágil no momento.
              </p>
            ) : (
              summary.struggles.slice(0, 5).map((r) => (
                <TopicRow key={`${r.subject}-${r.topic}`} row={r} />
              ))
            )}
          </CardContent>
        </Card>

        {/* PONTOS FORTES */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-green-500" />
              Pontos fortes
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {summary.strengths.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Ainda não há tópico consolidado.
              </p>
            ) : (
              summary.strengths.slice(0, 5).map((r) => (
                <TopicRow key={`${r.subject}-${r.topic}`} row={r} />
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* EVIDÊNCIAS RECENTES */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Evidências recentes</CardTitle>
          <p className="text-xs text-muted-foreground">
            {summary.evaluatedEvidence} respostas avaliadas · {summary.totalTopics}{" "}
            {summary.totalTopics === 1 ? "tópico acompanhado" : "tópicos acompanhados"}
            {summary.dueCount > 0 ? ` · ${summary.dueCount} para revisar` : ""}
          </p>
        </CardHeader>
        <CardContent>
          {recentEvidence.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ainda não há evidências suficientes.
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {recentEvidence.slice(0, 8).map((e, i) => (
                <li
                  key={i}
                  className="flex items-center justify-between gap-3 py-2 text-sm"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {e.correct ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-green-500" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                    )}
                    <span className="truncate">
                      {e.topic ?? "—"}
                      <span className="text-muted-foreground"> · {e.subject ?? "—"}</span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    <span>{sourceLabel(e.metadata)}</span>
                    <ArrowRight className="h-3 w-3" />
                    <span>{fmtDate(e.created_at)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
