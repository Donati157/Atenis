import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { objectiveLabel } from "@/lib/adaptive/objective"
import {
  readinessForObjective,
  type EvidenceRow,
  type MasteryRow,
} from "@/lib/adaptive/recommendation"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// GET /api/adaptive/readiness?threadId=<uuid>
//   ou  ?objective=<texto>
//
// Devolve a PRONTIDÃO do aluno PARA O OBJETIVO — a unidade do Método
// Atenis. Não devolve progresso de cronograma ("dia 3 de 7").
//
// Sem evidência avaliada, `percent` é null e o label diz isso. Nunca
// fabrica número.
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
  const threadId = url.searchParams.get("threadId")
  let objective = url.searchParams.get("objective")?.trim() || null

  // Se veio threadId, o objetivo é o da thread. RLS garante que o aluno só
  // lê as próprias threads (ct_select_own, migration 024).
  //
  // Seleciona `*` de propósito: a coluna `objective` só existe depois da
  // migration 033, e pedi-la explicitamente faria a query falhar antes dela.
  // Enquanto isso o fallback é `title`, que já é a primeira fala do aluno —
  // exatamente a declaração do objetivo. Então o ciclo funciona hoje, e a
  // 033 só o torna explícito.
  if (!objective && threadId) {
    const { data: thread } = await supabase
      .from("chat_threads")
      .select("*")
      .eq("id", threadId)
      .maybeSingle()
    const row = (thread ?? {}) as { objective?: string | null; title?: string | null }
    objective = row.objective?.trim() || row.title?.trim() || null
  }

  if (!objective) {
    return NextResponse.json({
      objective: null,
      percent: null,
      status: "no_objective",
      label: "Defina o que você quer dominar para começar.",
      matchedTopics: [],
      evidenceCount: 0,
    })
  }

  const { data: masteryData } = await supabase
    .from("topic_mastery")
    .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
    .eq("user_id", user.id)
    .limit(200)

  const { data: eventsData } = await supabase
    .from("learning_events")
    .select("kind, subject, topic, correct, created_at")
    .eq("user_id", user.id)
    .not("correct", "is", null)
    .order("created_at", { ascending: false })
    .limit(100)

  const readiness = readinessForObjective(
    (masteryData ?? []) as MasteryRow[],
    objective,
    (eventsData ?? []) as EvidenceRow[],
  )

  return NextResponse.json({
    objective: readiness.objective,
    percent: readiness.percent,
    status: readiness.status,
    label: readiness.label,
    // Nome curto pra exibir: se há tópico no modelo, ele é mais limpo que
    // a frase que o aluno digitou ("tenho uma prova sobre...").
    // Tópico canônico é "objetivo > habilidade" (frase crua do aluno na
    // frente): aí o rótulo vem do objetivo, sem a moldura de conversa.
    displayName:
      readiness.matchedTopics[0]?.topic && !readiness.matchedTopics[0].topic.includes(" > ")
        ? readiness.matchedTopics[0].topic
        : objectiveLabel(readiness.objective),
    evidenceCount: readiness.evidenceCount,
    // Só a contagem — o aluno não precisa ver o mapa interno de skills.
    topicCount: readiness.matchedTopics.length,
  })
}
