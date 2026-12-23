import { vnextSessionEnabled } from "@/lib/skill/legacy-paths"
import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import {
  recommendNextStep,
  summarizeStudent,
  type EvidenceRow,
  type MasteryRow,
} from "@/lib/adaptive/recommendation"
import { findDataset } from "@/lib/vnext/datasets/registry"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// GET /api/adaptive/next-step
//   (sem query)        → recomendação para o próprio aluno
//   ?studentId=<uuid>  → recomendação de um aluno, só para staff
//
// Devolve a PRÓXIMA AÇÃO e a justificativa estruturada
// (evidência observada → estado → ação). Não é chain-of-thought: sai de
// lib/adaptive/recommendation.ts, que é puro e determinístico.
export async function GET(req: Request) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  const url = new URL(req.url)
  const requested = url.searchParams.get("studentId")
  let targetId = user.id

  if (requested && requested !== user.id) {
    // Ler o modelo de OUTRO aluno exige staff. A checagem é server-side e
    // lê a role do banco, não do request.
    const { data: me } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", user.id)
      .maybeSingle()
    const role = me?.role
    if (role !== "professor" && role !== "admin") {
      return NextResponse.json({ error: "forbidden" }, { status: 403 })
    }
    targetId = requested
  }

  // RLS faz o resto: tm_select_own / tm_select_staff decidem o que volta.
  const { data: masteryData } = await supabase
    .from("topic_mastery")
    .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
    .eq("user_id", targetId)
    .limit(200)

  const { data: eventsData } = await supabase
    .from("learning_events")
    .select("kind, subject, topic, correct, created_at")
    .eq("user_id", targetId)
    .not("correct", "is", null)
    .order("created_at", { ascending: false })
    .limit(100)

  const mastery = (masteryData ?? []) as MasteryRow[]
  const evidence = (eventsData ?? []) as EvidenceRow[]

  const recommendation = recommendNextStep(mastery, evidence)
  const summary = summarizeStudent(mastery, evidence)

  // Se o tópico recomendado tem dataset, a Sessão Guiada consegue abrir
  // direto nele — é isso que faz a recomendação virar ação de verdade.
  // Só aponta para a Sessão Guiada se ela estiver ligada (fora da
  // constituição — ver lib/skill/legacy-paths.ts).
  const dataset = recommendation.topic && vnextSessionEnabled() ? findDataset(recommendation.topic) : null

  return NextResponse.json({
    recommendation,
    summary,
    actionable: dataset
      ? { href: `/dashboard/estudar?topic=${dataset.topic}&subject=${dataset.subject}`, label: dataset.label }
      : null,
  })
}
