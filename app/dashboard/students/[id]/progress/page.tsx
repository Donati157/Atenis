import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { InsightsDashboard } from "@/components/insights/insights-dashboard"
import { StudentDetailHeader } from "@/components/students/student-detail-header"
import type { LearningEventRow } from "@/lib/learning-events"
import { AdaptivePanel, type EvidenceItem } from "@/components/insights/adaptive-panel"
import {
  recommendNextStep,
  summarizeStudent,
  type MasteryRow,
} from "@/lib/adaptive/recommendation"

export default async function StudentProgressPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login")

  const { data: myProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle()

  const role = myProfile?.role
  if (role !== "professor" && role !== "admin") {
    redirect("/dashboard")
  }

  const { data: student } = await supabase
    .from("profiles")
    .select("id, full_name, email, grade_level, role")
    .eq("id", id)
    .maybeSingle()

  if (!student) {
    redirect("/dashboard/students")
  }

  const { data: events, error } = await supabase.rpc("list_events_for_user", {
    target_user_id: id,
    limit_rows: 500,
  })

  // Memória acadêmica do aluno. Sem isso o InsightsDashboard cai no default
  // `mastery=[]` e os 4 MetricCards mostram 0 mesmo com dados no banco.
  // Policy tm_select_staff (025) permite staff ler o domínio de qualquer aluno.
  const { data: masteryData } = await supabase
    .from("topic_mastery")
    .select("id, subject, topic, box, times_seen, times_correct, last_seen, next_review")
    .eq("user_id", id)
    .order("next_review", { ascending: true })
    .limit(200)

  // Mantém a linha completa (com `id`) porque o InsightsDashboard exige.
  // As funções de lib/adaptive usam só um subconjunto dos campos.
  const mastery = masteryData ?? []
  const masteryForCalc = mastery as unknown as MasteryRow[]

  // Evidências avaliadas (as que têm veredito). Conversa solta não entra.
  const { data: evidenceData } = await supabase
    .from("learning_events")
    .select("subject, topic, correct, created_at, metadata")
    .eq("user_id", id)
    .not("correct", "is", null)
    .order("created_at", { ascending: false })
    .limit(20)

  const recentEvidence = (evidenceData ?? []) as EvidenceItem[]
  const evidenceForCalc = recentEvidence.map((e) => ({
    kind: "exercise_answer",
    subject: e.subject,
    topic: e.topic,
    correct: e.correct,
    created_at: e.created_at,
  }))

  const recommendation = recommendNextStep(masteryForCalc, evidenceForCalc)
  const summary = summarizeStudent(masteryForCalc, evidenceForCalc)

  if (error) {
    console.error("[students/progress] list_events_for_user failed:", error.message)
  }

  const list: LearningEventRow[] = (events as LearningEventRow[] | null) ?? []

  return (
    <div className="min-h-screen bg-background">
      <StudentDetailHeader
        studentId={id}
        fullName={student.full_name}
        email={student.email}
        gradeLevel={student.grade_level}
        staffRoleLabel={role === "admin" ? "Admin" : "Professor"}
        activeTab="progress"
      />
      <div className="container mx-auto px-4 pb-8">
        <div className="max-w-5xl mx-auto">
          {list.length === 0 ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-border/50 bg-card/40 p-8 text-center text-sm text-muted-foreground">
                Este aluno ainda não tem atividades registradas.
                <br />
                Assim que ele usar o chat, corrigir uma redação ou fazer um exercício, os dados
                aparecem aqui.
              </div>
              {error && (
                <details className="rounded-lg border border-yellow-500/30 bg-yellow-500/5 p-3 text-xs text-yellow-200/80">
                  <summary className="cursor-pointer font-medium">
                    Aviso técnico (só staff vê)
                  </summary>
                  <p className="mt-2">
                    A consulta ao banco falhou: <code>{error.message}</code>. Se for sobre a
                    função <code>list_events_for_user</code> não existir, rode a migration{" "}
                    <code>013_fix_events_rpc.sql</code> no Supabase. Enquanto isso, esta página
                    mostra como se não houvesse atividades.
                  </p>
                </details>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {/* Ciclo adaptativo: o que foi observado, o estado do modelo
                  e a próxima ação — com a justificativa. Vem antes dos
                  gráficos porque é o que o professor precisa decidir. */}
              <AdaptivePanel
                recommendation={recommendation}
                summary={summary}
                recentEvidence={recentEvidence}
                audience="staff"
              />
              <InsightsDashboard events={list} mastery={mastery} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
