import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { masteryPercent } from "@/lib/spaced-repetition"

// GET /api/mastery
//   ?due=1  → só tópicos vencidos pra revisão (next_review <= now)
//   (sem due) → todos os tópicos do aluno, ordenados por next_review
export async function GET(req: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ topics: [] }, { status: 401 })

  const url = new URL(req.url)
  const onlyDue = url.searchParams.get("due") === "1"

  let query = supabase
    .from("topic_mastery")
    .select("id, subject, topic, box, times_seen, times_correct, last_seen, next_review")
    .eq("user_id", user.id)
    .order("next_review", { ascending: true })
    .limit(100)

  if (onlyDue) {
    query = query.lte("next_review", new Date().toISOString())
  }

  const { data, error } = await query
  if (error) return NextResponse.json({ topics: [] }, { status: 500 })

  const topics = (data ?? []).map((t) => ({
    ...t,
    mastery: masteryPercent(t.box as number),
  }))
  return NextResponse.json({ topics })
}

// POST removido na fase de produto adaptativo.
//
// A versão anterior aceitava `correct` direto do body do cliente e recalculava
// a caixa Leitner com isso — qualquer aluno podia POSTar {correct:true} em
// loop e declarar domínio total. O endpoint não tinha nenhum chamador (só o
// GET acima é usado, em chat-dashboard.tsx:146).
//
// Evidência avaliada entra exclusivamente por lib/adaptive/evidence.ts, que
// roda no servidor, deriva o userId da sessão e usa service role. A migration
// 032 revogou INSERT/UPDATE/DELETE de topic_mastery para `authenticated`, então
// este caminho está fechado também no banco — não só na aplicação.
