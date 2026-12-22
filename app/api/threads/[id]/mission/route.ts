// Missão ativa da conversa (skill v1.8, regras 30/31).
//
// O cartão interativo da interface lê a missão DAQUI, depois de cada
// resposta — nunca do texto do modelo. Assim o id e o item exibidos são
// sempre os da missão pendente no servidor (passagem 2 da regra 31: nada de
// resíduo da missão anterior). Devolve só campos de exibição: gabarito
// (mesmo cifrado), resposta anterior e metadados internos nunca saem.
import { NextResponse } from "next/server"
import { requireUser } from "@/lib/supabase/require-user"
import { loadThreadState } from "@/lib/adaptive/thread-state"
import { missionFromPending } from "@/lib/skill/mission"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUser()
  if (auth instanceof Response) return auth
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ mission: null }, { status: 400 })
  const lang = new URL(req.url).searchParams.get("lang")
  // Escopo por usuário: loadThreadState filtra por user_id (cliente service
  // role) — o threadId de outro aluno devolve estado vazio.
  const { state } = await loadThreadState(id, auth.user.id)
  return NextResponse.json(
    { mission: missionFromPending(state.pending, lang) },
    { headers: { "Cache-Control": "no-store" } },
  )
}
