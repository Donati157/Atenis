// lib/adaptive/recommendation.ts
//
// Núcleo do ciclo adaptativo: transforma o modelo do aluno (topic_mastery +
// learning_events) numa PRÓXIMA AÇÃO com justificativa explícita.
//
// Módulo PURO — sem DB, sem IO, sem Date.now() implícito. Recebe `now` por
// parâmetro pra ser determinístico em teste. Toda a ordenação tem desempate
// explícito, então a mesma entrada sempre produz a mesma saída.
//
// A explicação NÃO é chain-of-thought do modelo. É derivada de dados
// estruturados: evidência observada → estado resultante → ação tomada.
// O aluno e o professor leem a mesma justificativa.

import { masteryPercent } from "@/lib/spaced-repetition"

export interface MasteryRow {
  subject: string
  topic: string
  box: number
  times_seen: number
  times_correct: number
  last_seen: string
  next_review: string
}

export interface EvidenceRow {
  kind: string
  subject: string | null
  topic: string | null
  correct: boolean | null
  created_at: string
}

/** Por que este tópico foi escolhido. Strings prontas pra UI. */
export interface RecommendationReason {
  /** O que foi observado nas evidências. */
  observed: string
  /** Estado do modelo do aluno depois dessas evidências. */
  state: string
  /** O que o produto vai fazer por causa disso. */
  action: string
}

export type RecommendationKind =
  | "no_data"
  | "weak_and_due"
  | "weak"
  | "review_due"
  | "advance"

export interface Recommendation {
  kind: RecommendationKind
  subject: string | null
  topic: string | null
  masteryPercent: number | null
  box: number | null
  reason: RecommendationReason
  /** Quantas evidências avaliadas sustentam essa recomendação. */
  evidenceCount: number
}

const WEAK_BOX_MAX = 2

function isDueAt(row: MasteryRow, now: Date): boolean {
  const t = new Date(row.next_review).getTime()
  return Number.isFinite(t) && t <= now.getTime()
}

/**
 * Ordenação determinística: caixa menor primeiro (mais frágil), depois
 * revisão mais antiga, depois matéria e tópico em ordem alfabética.
 * Os dois últimos critérios existem só pra garantir que empate nunca
 * dependa da ordem que o banco devolveu.
 */
function byPriority(a: MasteryRow, b: MasteryRow): number {
  if (a.box !== b.box) return a.box - b.box
  const ta = new Date(a.next_review).getTime()
  const tb = new Date(b.next_review).getTime()
  if (ta !== tb) return ta - tb
  if (a.subject !== b.subject) return a.subject < b.subject ? -1 : 1
  if (a.topic !== b.topic) return a.topic < b.topic ? -1 : 1
  return 0
}

function accuracyPhrase(row: MasteryRow): string {
  const wrong = Math.max(0, row.times_seen - row.times_correct)
  if (row.times_seen === 0) return "ainda sem tentativas registradas"
  if (wrong === 0) return `${row.times_correct} de ${row.times_seen} corretas`
  if (row.times_correct === 0) return `${wrong} de ${row.times_seen} incorretas`
  return `${row.times_correct} de ${row.times_seen} corretas`
}

/**
 * Escolhe o próximo tópico a trabalhar e explica o porquê.
 *
 * Prioridade (determinística):
 *   1. frágil E vencido pra revisão  → weak_and_due
 *   2. frágil (caixa <= 2)           → weak
 *   3. vencido pra revisão           → review_due
 *   4. nada pendente                 → advance (caixa mais baixa)
 *   0. sem dados                     → no_data
 */
export function recommendNextStep(
  mastery: MasteryRow[],
  evidence: EvidenceRow[] = [],
  now: Date = new Date(),
): Recommendation {
  const evaluated = evidence.filter((e) => e.correct !== null)

  if (mastery.length === 0) {
    return {
      kind: "no_data",
      subject: null,
      topic: null,
      masteryPercent: null,
      box: null,
      evidenceCount: evaluated.length,
      reason: {
        observed: "Ainda não há evidências suficientes sobre este aluno.",
        state: "O modelo de domínio está vazio.",
        action:
          "O próximo passo vai começar por um diagnóstico para descobrir o ponto de partida.",
      },
    }
  }

  const sorted = [...mastery].sort(byPriority)
  const weak = sorted.filter((r) => r.box <= WEAK_BOX_MAX)
  const due = sorted.filter((r) => isDueAt(r, now))
  const weakAndDue = weak.filter((r) => isDueAt(r, now))

  let target: MasteryRow
  let kind: RecommendationKind
  if (weakAndDue.length > 0) {
    target = weakAndDue[0]
    kind = "weak_and_due"
  } else if (weak.length > 0) {
    target = weak[0]
    kind = "weak"
  } else if (due.length > 0) {
    target = due[0]
    kind = "review_due"
  } else {
    target = sorted[0]
    kind = "advance"
  }

  const pct = masteryPercent(target.box)
  const topicEvidence = evaluated.filter(
    (e) => e.topic === target.topic && e.subject === target.subject,
  )

  const observedBase = `${accuracyPhrase(target)} em "${target.topic}" (${target.subject})`

  const reason: RecommendationReason = {
    observed:
      topicEvidence.length > 0
        ? `${observedBase}, com ${topicEvidence.length} ${topicEvidence.length === 1 ? "evidência registrada" : "evidências registradas"}.`
        : `${observedBase}.`,
    state: `Domínio atual: ${pct}% (caixa ${target.box} de 5).`,
    action:
      kind === "weak_and_due"
        ? `Por isso o próximo passo prioriza "${target.topic}": está frágil e já passou da data de revisão.`
        : kind === "weak"
          ? `Por isso o próximo passo prioriza "${target.topic}" antes de avançar para conteúdo novo.`
          : kind === "review_due"
            ? `Por isso o próximo passo retoma "${target.topic}" para consolidar antes que o domínio caia.`
            : `Nenhum tópico está frágil ou vencido. O próximo passo segue por "${target.topic}", o menos consolidado.`,
  }

  return {
    kind,
    subject: target.subject,
    topic: target.topic,
    masteryPercent: pct,
    box: target.box,
    evidenceCount: topicEvidence.length,
    reason,
  }
}

/**
 * Pontos fracos para alimentar a geração de plano de estudos.
 * Server-side: substitui o campo de texto livre que o aluno digitava.
 * Ordenado pelo mesmo critério determinístico da recomendação.
 */
export function deriveWeakAreas(mastery: MasteryRow[], limit = 5): string[] {
  return [...mastery]
    .filter((r) => r.box <= WEAK_BOX_MAX)
    .sort(byPriority)
    .slice(0, limit)
    .map((r) => `${r.topic} (${r.subject})`)
}

/** Resumo para a visão do professor. Sem números inventados. */
export interface StudentSnapshot {
  strengths: MasteryRow[]
  struggles: MasteryRow[]
  dueCount: number
  totalTopics: number
  evaluatedEvidence: number
}

export function summarizeStudent(
  mastery: MasteryRow[],
  evidence: EvidenceRow[] = [],
  now: Date = new Date(),
): StudentSnapshot {
  const sorted = [...mastery].sort(byPriority)
  return {
    // Fortes = caixa 4-5. Ordena do mais consolidado pro menos.
    strengths: sorted.filter((r) => r.box >= 4).reverse(),
    struggles: sorted.filter((r) => r.box <= WEAK_BOX_MAX),
    dueCount: sorted.filter((r) => isDueAt(r, now)).length,
    totalTopics: mastery.length,
    evaluatedEvidence: evidence.filter((e) => e.correct !== null).length,
  }
}
