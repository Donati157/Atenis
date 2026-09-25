// lib/supabase/service.ts
//
// Client Supabase com service role. SERVER-ONLY.
//
// Existe porque o modelo do aluno (topic_mastery) passou a ser
// server-authoritative na migration 032: `authenticated` perdeu INSERT/
// UPDATE/DELETE nessa tabela, e um trigger zera `correct`/`score` em
// learning_events quando a escrita vem de um cliente. Só service role
// escreve evidência avaliada.
//
// NUNCA importar isto de um client component. A chave não tem prefixo
// NEXT_PUBLIC_, então o bundler quebraria o build se alguém tentasse —
// mas o comentário fica pra deixar a intenção explícita.

import { createClient, type SupabaseClient } from "@supabase/supabase-js"

let cached: SupabaseClient | null = null

/**
 * Devolve o client de service role, ou null se o ambiente não estiver
 * configurado. Retorna null em vez de lançar pra que o caller decida —
 * registrar evidência nunca deve derrubar a resposta ao aluno.
 */
export function getServiceClient(): SupabaseClient | null {
  if (cached) return cached
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  cached = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return cached
}
