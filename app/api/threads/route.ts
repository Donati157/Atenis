import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { extractThreadState } from "@/lib/adaptive/thread-state"
import { objectiveLabel } from "@/lib/adaptive/objective"

/**
 * Lista as conversas do aluno, cada uma com o OBJETIVO de estudo associado.
 *
 * O objetivo não mora em `chat_threads` (a coluna da migration 033 não existe
 * em produção): ele fica na linha de estado da thread. Aqui ela é lida com o
 * cliente do PRÓPRIO usuário — sob RLS, só devolve linhas dele —, então não
 * há service role nem `threadId` arbitrário envolvido.
 */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ threads: [] }, { status: 401 })

  const { data, error } = await supabase
    .from("chat_threads")
    .select("id, title, subject, exam_prep, study_mode, updated_at")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false })
    .limit(50)

  if (error) return NextResponse.json({ threads: [] }, { status: 500 })
  const threads = data ?? []
  if (threads.length === 0) return NextResponse.json({ threads: [] })

  // Uma query só para todas as threads listadas. Falhar aqui não pode
  // derrubar a lista — a conversa aparece sem o objetivo.
  const objectives = new Map<string, string>()
  try {
    const { data: rows } = await supabase
      .from("chat_messages")
      .select("thread_id, parts")
      .eq("user_id", user.id)
      .eq("role", "system")
      .in(
        "thread_id",
        threads.map((t) => t.id),
      )
    for (const row of (rows ?? []) as Array<{ thread_id: string; parts: unknown }>) {
      const state = extractThreadState(row.parts)
      if (state?.objective) objectives.set(row.thread_id, state.objective)
    }
  } catch {
    // sem objetivo é melhor do que sem lista
  }

  return NextResponse.json({
    threads: threads.map((t) => ({ ...t, objective: objectiveLabel(objectives.get(t.id)) })),
  })
}
