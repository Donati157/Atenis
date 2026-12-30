// lib/supabase/require-user.ts
//
// PORTÃO DE SESSÃO para rotas que gastam IA.
//
// Encontrado na auditoria de dez/2026: os cinco corretores (ENEM, AP, GCD e
// as correções por parte) aceitavam requisição SEM sessão — o middleware só
// protege /dashboard, /protected e /admin. Qualquer pessoa na internet podia
// mandar redações (inclusive imagens) e gastar a OPENAI_API_KEY do Atenis.
// /api/chat e /api/study-plan/generate já tinham este portão; os corretores
// ficaram de fora.
//
// Uso: `const gate = await requireUser(); if (gate instanceof Response) return gate`

import type { User } from "@supabase/supabase-js"
import { createClient } from "@/lib/supabase/server"

export async function requireUser(): Promise<{ user: User } | Response> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()
    if (error || !user) {
      return Response.json({ error: "unauthorized" }, { status: 401 })
    }
    return { user }
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 })
  }
}
