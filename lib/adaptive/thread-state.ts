// lib/adaptive/thread-state.ts
//
// ESTADO PEDAGÓGICO DA THREAD, sem coluna nova.
//
// POR QUE EXISTE
// Dois estados precisam sobreviver entre turnos:
//
//   1. OBJETIVO. `resolveObjective` garante que o objetivo, uma vez
//      específico, fica FIXO na thread — mas essa garantia depende de ler o
//      objetivo guardado. Medido no banco de produção: a coluna
//      `chat_threads.objective` NÃO existe (a migration 033 nunca foi
//      aplicada) e o cliente não manda `objective` no body. Com as duas
//      pontas vazias, o objetivo era REDERIVADO da última mensagem a cada
//      turno — e o escopo era sequestrado pela pergunta do aluno. Era
//      exatamente o colapso pedagógico que a regra existia pra impedir.
//
//   2. QUESTÃO DIAGNÓSTICA PENDENTE. Sem saber qual habilidade a pergunta
//      anterior media, a resposta do aluno não pode virar evidência da
//      habilidade certa — e a caixa Leitner nunca sobe.
//
// Fica numa linha de `chat_messages` com role 'system', como a análise de
// material: a tabela já aceita esse role, `parts` é jsonb livre, e
// `/api/threads/[id]` filtra `role=system` antes de mandar pra UI. Escrita
// pelo service client, pra que o cliente não possa forjar objetivo nem
// veredito.
//
// Quando a 033 for aplicada, a coluna passa a ser a fonte preferida e isto
// continua funcionando como fallback — não há conflito.

import { createHash } from "node:crypto"
import { z } from "zod"
import { getServiceClient } from "@/lib/supabase/service"

const MARKER = "atenis:thread-state:v1"

export const pendingQuestionSchema = z.object({
  question: z.string().max(400).default(""),
  /** Habilidade que a questão mede. Chave da evidência. */
  skill: z.string().max(80).default(""),
})

export const threadStateSchema = z.object({
  objective: z.string().max(200).nullable().default(null),
  pending: pendingQuestionSchema.nullable().default(null),
})

export type PendingQuestion = z.infer<typeof pendingQuestionSchema>
export type ThreadState = z.infer<typeof threadStateSchema>

export const EMPTY_STATE: ThreadState = { objective: null, pending: null }

/**
 * Limpa um rótulo vindo do modelo antes de virar chave no banco.
 *
 * Medido: a habilidade chegou como "identificar met\u0016fora" e
 * "identificar metafora" na MESMA thread — dois tópicos distintos no
 * `topic_mastery`, cada um com uma tentativa, e a evidência nunca somava.
 * Caractere de controle no meio de uma chave é a diferença entre medir o
 * aluno e não medir nada.
 */
export function sanitizeLabel(s: string, max = 80): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, max)
}

/**
 * Nomeia o tópico da evidência DENTRO do objetivo.
 *
 * Por que: `topicMatchesObjective` casa por substring, então
 * "identificar metáfora" nunca casava com "figuras de linguagem" — a
 * evidência era gravada e ficava órfã, invisível pra fase e pra prontidão.
 * Prefixando com o objetivo, toda evidência colhida sob um objetivo pertence
 * a ele, e a granularidade por habilidade continua.
 */
export function evidenceTopic(objective: string, skill: string): string {
  const o = sanitizeLabel(objective, 100)
  const s = sanitizeLabel(skill, 80)
  if (!s || s === o) return o
  return `${o} > ${s}`.slice(0, 120)
}

interface Row {
  id: string
  parts: Array<Record<string, unknown>> | null
}

/**
 * ID DETERMINÍSTICO da linha de estado.
 *
 * Por que: `load` seguido de `save` é leitura-depois-escrita. Duas
 * requisições concorrentes na mesma thread (duas abas, duplo clique, retry
 * do cliente) liam `rowId = null` as duas e as duas INSERIAM — medido: 2
 * linhas de estado para a mesma thread. A partir daí o estado lido depende
 * de qual linha vier primeiro na ordenação, que é o pior tipo de bug: não
 * quebra, só mente de vez em quando.
 *
 * Derivando o id de (marcador, thread, usuário), a segunda escrita colide na
 * chave primária e vira UPDATE da mesma linha. Sem migration, sem índice
 * novo, sem lock.
 */
export function stateRowId(threadId: string, userId: string): string {
  const h = createHash("sha256").update(`${MARKER}|${threadId}|${userId}`).digest("hex")
  // Formata como UUID. A versão/variante não precisam ser semanticamente
  // corretas — só precisam ser um UUID válido e estável.
  return [
    h.slice(0, 8), h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    ((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}

function extract(row: Row): ThreadState | null {
  const parts = row.parts
  if (!Array.isArray(parts)) return null
  const hit = parts.find(
    (p) =>
      p?.type === "text" &&
      typeof p.text === "string" &&
      (p.text as string).startsWith(MARKER),
  )
  if (!hit) return null
  try {
    const json = (hit.text as string).slice(MARKER.length + 1)
    const parsed = threadStateSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Lê o estado e o id da linha que o guarda (pra atualizar no lugar). */
export async function loadThreadState(
  threadId: string,
  userId: string,
): Promise<{ state: ThreadState; rowId: string | null }> {
  try {
    const sb = getServiceClient()
    if (!sb) return { state: EMPTY_STATE, rowId: null }
    const { data } = await sb
      .from("chat_messages")
      .select("id, parts")
      .eq("thread_id", threadId)
      // ESCOPO POR USUÁRIO — este cliente é service role, RLS não se aplica,
      // e `threadId` vem do BODY da request. Sem este filtro, o aluno A
      // mandava o threadId do aluno B e LIA o estado de B: objetivo e
      // pergunta pendente. Medido com duas contas reais — vazou.
      .eq("user_id", userId)
      .eq("role", "system")
      .order("created_at", { ascending: false })
      .limit(8)
    if (!data) return { state: EMPTY_STATE, rowId: null }
    for (const row of data as Row[]) {
      const state = extract(row)
      if (state) return { state, rowId: row.id }
    }
    return { state: EMPTY_STATE, rowId: null }
  } catch {
    return { state: EMPTY_STATE, rowId: null }
  }
}

/**
 * Grava o estado. Atualiza a linha existente em vez de empilhar uma nova,
 * pra que a thread não acumule uma linha de estado por turno.
 */
export async function saveThreadState(
  threadId: string,
  userId: string,
  state: ThreadState,
  rowId: string | null,
): Promise<boolean> {
  try {
    const sb = getServiceClient()
    if (!sb) return false
    const parts = [{ type: "text", text: `${MARKER}:${JSON.stringify(state)}` }]
    // `upsert` com id determinístico em vez de insert: idempotente sob
    // concorrência. O `rowId` lido continua sendo respeitado quando existe
    // (linhas gravadas antes desta mudança não têm o id determinístico).
    const id = rowId ?? stateRowId(threadId, userId)
    const { error } = await sb
      .from("chat_messages")
      .upsert(
        { id, thread_id: threadId, user_id: userId, role: "system", parts },
        { onConflict: "id" },
      )
    return !error
  } catch {
    return false
  }
}

/**
 * DONO da thread, consultado com service client.
 *
 * `null` = a thread não existe ainda (primeiro turno), que é legítimo.
 * Um id diferente do solicitante = tentativa de escrever na thread de
 * outro aluno.
 *
 * Precisa de service client justamente porque, sob RLS, o cliente do usuário
 * não distingue "thread de outro" de "thread nova": os dois devolvem null.
 * Só esta leitura usa privilégio; quem decide é o chamador.
 */
export async function threadOwner(threadId: string): Promise<string | null> {
  try {
    const sb = getServiceClient()
    if (!sb) return null
    const { data } = await sb
      .from("chat_threads")
      .select("user_id")
      .eq("id", threadId)
      .maybeSingle()
    return (data as { user_id: string } | null)?.user_id ?? null
  } catch {
    return null
  }
}
