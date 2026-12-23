// lib/skill/integrity.ts
//
// INTEGRIDADE DO HISTÓRICO E DA RETENTATIVA (constituição, skill v1.8).
//
// Por que existe. O histórico da conversa chega do NAVEGADOR (useChat manda
// o array inteiro a cada turno). Sem conferência, o cliente controlava o que
// o modelo lia como "fala anterior do tutor" e podia até mandar mensagens com
// `role: "system"` — que o conversor do AI SDK entrega ao modelo como
// instrução de sistema, por cima da constituição. Posição no prompt não é
// garantia; o servidor confere:
//
//   1. `filterClientRoles` — só `user` e `assistant` passam; mensagem do
//      tutor só leva texto (o tutor nunca anexa arquivo, então um "material"
//      escondido numa fala do tutor não entra na sessão).
//   2. `verifyAssistantHistory` — cada trecho de fala do tutor só vai ao
//      modelo se estiver no que o SERVIDOR gravou para esta conversa
//      (chat_messages, role=assistant, do próprio usuário). Trecho forjado
//      ou editado no navegador é descartado. Falha de leitura ⇒ fail-closed:
//      o modelo perde contexto, nunca recebe texto não conferido.
//   3. `pendingWasPresented` — RETENTATIVA. Se o streaming caiu depois de o
//      servidor gravar a questão nova, o aluno nunca a viu; ao reenviar a
//      resposta, ela seria julgada contra uma pergunta que ele não leu
//      (penalizar o aluno por falha do sistema). A resposta só é avaliada se
//      a pergunta pendente aparece na última fala do tutor que o aluno tem.
//
// Módulo PURO.

import type { UIMessage } from "ai"
import { missionQuestionLine } from "@/lib/skill/mission"

export interface DroppedHistory {
  index: number
  role: string
  reason: "role_not_allowed" | "assistant_not_persisted" | "assistant_non_text_part"
}

const norm = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim()

/** 1. Só user/assistant; fala do tutor só com texto. */
export function filterClientRoles(messages: UIMessage[]): { messages: UIMessage[]; dropped: DroppedHistory[] } {
  const out: UIMessage[] = []
  const dropped: DroppedHistory[] = []
  ;(Array.isArray(messages) ? messages : []).forEach((m, index) => {
    const role = String((m as { role?: unknown })?.role ?? "")
    if (role !== "user" && role !== "assistant") {
      dropped.push({ index, role, reason: "role_not_allowed" })
      return
    }
    const parts = Array.isArray(m.parts) ? m.parts : []
    if (role === "assistant") {
      const textOnly = parts.filter((p) => p?.type === "text")
      if (textOnly.length !== parts.length) dropped.push({ index, role, reason: "assistant_non_text_part" })
      out.push({ ...m, parts: textOnly })
      return
    }
    out.push({ ...m, parts })
  })
  return { messages: out, dropped }
}

/** Texto de uma mensagem do AI SDK (só partes de texto). */
export function messageText(m: UIMessage | undefined | null): string {
  return (m?.parts ?? [])
    .filter((p): p is { type: "text"; text: string } => p?.type === "text")
    .map((p) => p.text)
    .join("\n")
}

/** Textos das falas do tutor gravadas no banco (linhas `parts` de chat_messages). */
export function persistedAssistantTexts(rows: Array<{ parts: unknown }> | null): string[] | null {
  if (rows == null) return null
  const out: string[] = []
  for (const r of rows) {
    const parts = Array.isArray(r?.parts) ? (r.parts as Array<{ type?: string; text?: string }>) : []
    const t = parts
      .filter((p) => p?.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join("\n")
    if (t.trim()) out.push(t)
  }
  return out
}

/**
 * 2. Fala do tutor só segue ao modelo se cada trecho estiver no que o
 * servidor gravou. `persisted === null` (leitura falhou) ⇒ nenhuma passa.
 */
export function verifyAssistantHistory(
  messages: UIMessage[],
  persisted: string[] | null,
): { messages: UIMessage[]; dropped: DroppedHistory[] } {
  const corpus = (persisted ?? []).map(norm)
  const dropped: DroppedHistory[] = []
  const out: UIMessage[] = []
  messages.forEach((m, index) => {
    if (m.role !== "assistant") {
      out.push(m)
      return
    }
    const kept = m.parts.filter((p) => {
      if (p.type !== "text") return false
      const t = norm((p as { text: string }).text)
      if (!t) return false
      return corpus.some((c) => c.includes(t))
    })
    if (kept.length === 0) {
      dropped.push({ index, role: "assistant", reason: "assistant_not_persisted" })
      return
    }
    if (kept.length !== m.parts.length) dropped.push({ index, role: "assistant", reason: "assistant_not_persisted" })
    out.push({ ...m, parts: kept })
  })
  return { messages: out, dropped }
}

/**
 * 3. A pergunta pendente foi MOSTRADA ao aluno? Confere a linha da pergunta
 * na última fala do tutor que o navegador tem. Sem linha verificável (estado
 * antigo, pergunta vazia) ⇒ não bloqueia.
 */
export function pendingWasPresented(pendingQuestion: string | null | undefined, lastAssistantText: string): boolean {
  const q = (pendingQuestion ?? "").trim()
  if (!q) return true
  const line = norm(missionQuestionLine(q))
  if (line.length < 4) return true
  return norm(lastAssistantText).includes(line)
}

const UNPRESENTED: Record<"pt" | "en" | "es", string> = {
  pt: "A conexão caiu antes de a próxima questão aparecer pra você — por isso não registrei nada com esta mensagem. Aqui está a questão atual:",
  en: "The connection dropped before the next question reached you — so I didn't record anything from this message. Here is the current question:",
  es: "La conexión se cortó antes de que vieras la siguiente pregunta — por eso no registré nada con este mensaje. Esta es la pregunta actual:",
}

export function unpresentedQuestionNote(language: string | null): string {
  return UNPRESENTED[language === "en" || language === "es" ? language : "pt"]
}

/**
 * 4. Chave de idempotência da evidência (envios duplicados e simultâneos).
 *
 * A chave antiga usava `userTexts.length` — contagem de falas que o
 * NAVEGADOR manda. Dois envios simultâneos da mesma resposta com históricos
 * de tamanhos diferentes liam a mesma missão pendente e gravavam duas
 * evidências (a caixa Leitner andava duas vezes). Agora a chave sai só do
 * que o servidor controla: o id da missão que ele emitiu e a última fala do
 * tutor que ele gravou. Envios concorrentes da mesma missão leem a mesma
 * última fala ⇒ mesma chave ⇒ o índice único (032) descarta o replay. Uma
 * nova tentativa legítima na mesma missão (questão reapresentada com o mesmo
 * id) vem depois de uma fala nova do tutor ⇒ chave nova ⇒ conta.
 *
 * Sem missão (pendente antigo, sem id) cai na chave anterior.
 */
export function evidenceKeyFor(input: {
  threadId: string | null
  missionId: string | null
  lastTutorRowId: string | null
  clientTurn: number
  itemIndex: number
  topic: string
}): string {
  const thread = input.threadId ?? "no-thread"
  if (input.missionId && input.lastTutorRowId)
    return `chat:${thread}:m${input.missionId}:t${input.lastTutorRowId}:${input.itemIndex}:${input.topic}`.slice(0, 240)
  return `chat:${thread}:${input.clientTurn}:${input.itemIndex}:${input.topic}`.slice(0, 240)
}
