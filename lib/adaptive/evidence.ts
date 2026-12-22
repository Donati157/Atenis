// lib/adaptive/evidence.ts
//
// Ponto ÚNICO de escrita de evidência avaliada. SERVER-ONLY.
//
// Uma evidência é um fato observado sobre o aluno: "errou uma questão de
// equivalência de frações em 24/09". Ela é registrada em learning_events
// e move a caixa Leitner do aluno em topic_mastery.
//
// REGRAS QUE ESTE MÓDULO GARANTE
//
// 1. O cliente nunca declara acerto. Quem chama aqui já avaliou no
//    servidor — o evaluator determinístico (lib/vnext/evaluator/
//    deterministic.ts) ou a tool record_mastery do chat, que roda dentro
//    do route handler.
//
// 2. Nem toda interação vira evidência. Conversar sobre um assunto não é
//    demonstrar domínio dele. Só entra aqui o que tem veredito.
//    `unclear` do evaluator NÃO chega aqui de propósito.
//
// 3. Replay não conta duas vezes. `evidenceKey` é único (índice parcial da
//    032). Reenviar a mesma resposta registra uma vez só e, principalmente,
//    move a caixa Leitner uma vez só.
//
// 4. Falha aqui nunca derruba a resposta ao aluno. Erro é reportado no
//    retorno, não lançado.

import { getServiceClient } from "@/lib/supabase/service"
import { applyAttempt, masteryPercent } from "@/lib/spaced-repetition"

export type EvidenceSource = "chat" | "study-session" | "practice-exam"

export interface RecordEvidenceInput {
  /** Derivado da sessão no servidor. Nunca do body da request. */
  userId: string
  subject: string
  topic: string
  /** Veredito do servidor. `unclear` não deve chegar aqui. */
  correct: boolean
  /** 0..1 — quão confiável é este veredito. Determinístico = 1. */
  confidence: number
  source: EvidenceSource
  /**
   * Chave de idempotência. Precisa identificar univocamente a tentativa:
   * ex. `study:${sessionId}:${questionId}` ou `chat:${threadId}:${n}`.
   */
  evidenceKey: string
  sessionId?: string | null
  threadId?: string | null
  questionId?: string | null
  /** Motivo legível do veredito, pra auditoria. Não é chain-of-thought. */
  detail?: string
}

export interface RecordEvidenceResult {
  ok: boolean
  /** false = replay; a evidência já existia e nada foi recontado. */
  recorded: boolean
  box: number | null
  masteryPercent: number | null
  nextReview: string | null
  error?: string
}

const NOT_CONFIGURED: RecordEvidenceResult = {
  ok: false,
  recorded: false,
  box: null,
  masteryPercent: null,
  nextReview: null,
  error: "service_role_not_configured",
}

function normalize(s: string, max: number): string {
  return s.trim().slice(0, max)
}

/**
 * Registra uma evidência avaliada e atualiza o modelo do aluno.
 * A atualização de mastery só acontece se a evidência for nova.
 */
export async function recordEvidence(
  input: RecordEvidenceInput,
): Promise<RecordEvidenceResult> {
  const sb = getServiceClient()
  if (!sb) return NOT_CONFIGURED

  const subject = normalize(input.subject, 80)
  const topic = normalize(input.topic, 120)
  if (!subject || !topic) {
    return { ...NOT_CONFIGURED, error: "subject_and_topic_required" }
  }

  // 1) Evidência. O índice único parcial em metadata->>'evidence_key'
  //    (032) transforma replay em violação de unicidade.
  const { error: insertError } = await sb.from("learning_events").insert({
    user_id: input.userId,
    kind: "exercise_answer",
    subject,
    topic,
    correct: input.correct,
    score: input.correct ? 1 : 0,
    metadata: {
      evidence_key: input.evidenceKey,
      source: input.source,
      confidence: input.confidence,
      session_id: input.sessionId ?? null,
      thread_id: input.threadId ?? null,
      question_id: input.questionId ?? null,
      detail: input.detail ?? null,
    },
  })

  if (insertError) {
    // 23505 = unique_violation → replay. Devolve o estado atual sem
    // recontar. Qualquer outro erro é falha real.
    if (insertError.code === "23505") {
      const current = await readMastery(sb, input.userId, subject, topic)
      return {
        ok: true,
        recorded: false,
        box: current?.box ?? null,
        masteryPercent: current ? masteryPercent(current.box) : null,
        nextReview: current?.next_review ?? null,
      }
    }
    return { ...NOT_CONFIGURED, ok: false, error: insertError.message }
  }

  // 2) Modelo do aluno. Só chega aqui se a evidência era nova.
  const existing = await readMastery(sb, input.userId, subject, topic)
  const next = applyAttempt(
    existing
      ? {
          box: existing.box,
          timesSeen: existing.times_seen,
          timesCorrect: existing.times_correct,
        }
      : null,
    input.correct,
  )

  const { error: upsertError } = await sb.from("topic_mastery").upsert(
    {
      user_id: input.userId,
      subject,
      topic,
      box: next.box,
      times_seen: next.timesSeen,
      times_correct: next.timesCorrect,
      last_seen: next.lastSeen.toISOString(),
      next_review: next.nextReview.toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,subject,topic" },
  )

  if (upsertError) {
    return {
      ok: false,
      recorded: true,
      box: null,
      masteryPercent: null,
      nextReview: null,
      error: upsertError.message,
    }
  }

  return {
    ok: true,
    recorded: true,
    box: next.box,
    masteryPercent: masteryPercent(next.box),
    nextReview: next.nextReview.toISOString(),
  }
}

interface MasteryRowRaw {
  box: number
  times_seen: number
  times_correct: number
  next_review: string
}

async function readMastery(
  sb: NonNullable<ReturnType<typeof getServiceClient>>,
  userId: string,
  subject: string,
  topic: string,
): Promise<MasteryRowRaw | null> {
  const { data } = await sb
    .from("topic_mastery")
    .select("box, times_seen, times_correct, next_review")
    .eq("user_id", userId)
    .eq("subject", subject)
    .eq("topic", topic)
    .maybeSingle()
  return (data as MasteryRowRaw | null) ?? null
}

/**
 * REVISA uma evidência já gravada e RECONSTRÓI o domínio do tópico.
 *
 * Princípio 7 (autocorreção): quando o tutor errou a correção, o veredito tem
 * de ser corrigido, a prontidão recalculada e o que o aluno já demonstrou
 * preservado. "Desfazer" uma caixa Leitner não é possível — a caixa depende
 * da ORDEM de todos os acertos e erros. Então o domínio é RECONSTRUÍDO:
 * marca a evidência corrigida e reaplica o histórico inteiro do tópico, em
 * ordem cronológica, a partir do zero. O resultado é exatamente o que teria
 * sido se o tutor tivesse acertado da primeira vez.
 *
 * Nunca penaliza o aluno: só é chamada quando a reavaliação MELHOROU o
 * veredito (quem decide isso é o chamador).
 */
export async function reviseEvidence(input: {
  userId: string
  evidenceKey: string
  subject: string
  topic: string
  correct: boolean
  detail?: string
}): Promise<{ ok: boolean; box: number | null; error?: string }> {
  const sb = getServiceClient()
  if (!sb) return { ok: false, box: null, error: "service_role_not_configured" }

  // A MESMA linha é corrigida (nunca uma segunda evidência para a mesma
  // tentativa), e a correção fica registrada nos metadados: o que era antes,
  // quando e por quê — auditável, sem apagar nada.
  const { data: rows, error: readError } = await sb
    .from("learning_events")
    .select("id, correct, metadata")
    .eq("user_id", input.userId)
    .eq("kind", "exercise_answer")
    .filter("metadata->>evidence_key", "eq", input.evidenceKey)
    .limit(2)
  if (readError) return { ok: false, box: null, error: readError.message }
  const row = (rows ?? [])[0] as { id: string; correct: boolean | null; metadata: Record<string, unknown> | null } | undefined
  if (!row) return { ok: false, box: null, error: "evidence_not_found" }

  const metadata = row.metadata ?? {}
  const history = Array.isArray(metadata.revisions) ? (metadata.revisions as unknown[]) : []
  const { error: updError } = await sb
    .from("learning_events")
    .update({
      correct: input.correct,
      score: input.correct ? 1 : 0,
      metadata: {
        ...metadata,
        revisions: [
          ...history,
          { from: row.correct, to: input.correct, at: new Date().toISOString(), reason: input.detail ?? "revisao" },
        ].slice(-5),
      },
    })
    .eq("id", row.id)
    .eq("user_id", input.userId)
  if (updError) return { ok: false, box: null, error: updError.message }

  return rebuildMastery(sb, input.userId, input.subject, input.topic)
}

async function rebuildMastery(
  sb: NonNullable<ReturnType<typeof getServiceClient>>,
  userId: string,
  subject: string,
  topic: string,
): Promise<{ ok: boolean; box: number | null; error?: string }> {
  const { data, error } = await sb
    .from("learning_events")
    .select("correct, created_at")
    .eq("user_id", userId)
    .eq("kind", "exercise_answer")
    .eq("subject", subject)
    .eq("topic", topic)
    .order("created_at", { ascending: true })
    .limit(500)
  if (error) return { ok: false, box: null, error: error.message }

  let state: ReturnType<typeof applyAttempt> | null = null
  for (const ev of (data ?? []) as Array<{ correct: boolean | null; created_at: string }>) {
    if (ev.correct === null) continue
    state = applyAttempt(
      state ? { box: state.box, timesSeen: state.timesSeen, timesCorrect: state.timesCorrect } : null,
      ev.correct,
      new Date(ev.created_at),
    )
  }
  if (!state) return { ok: true, box: null }

  const { error: upsertError } = await sb.from("topic_mastery").upsert(
    {
      user_id: userId,
      subject,
      topic,
      box: state.box,
      times_seen: state.timesSeen,
      times_correct: state.timesCorrect,
      last_seen: state.lastSeen.toISOString(),
      next_review: state.nextReview.toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,subject,topic" },
  )
  if (upsertError) return { ok: false, box: null, error: upsertError.message }
  return { ok: true, box: state.box }
}
