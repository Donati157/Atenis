// lib/adaptive/knowledge-state.ts
//
// Estado de conhecimento POR HABILIDADE dentro de um objetivo.
//
// Por que derivado e não persistido: `topic_mastery` já guarda a caixa
// Leitner por tópico, e caixa é exatamente "quanta evidência consistente o
// aluno acumulou". Criar uma coluna de estado seria uma segunda fonte de
// verdade que pode divergir da primeira. Aqui o estado é uma LEITURA da
// caixa — impossível divergir, e sem migration.
//
// REGRA CENTRAL: estado só muda com EVIDÊNCIA DO ALUNO. O tutor ter
// explicado não move nada. Quem move é `lib/adaptive/evidence.ts`, que é o
// único ponto de escrita e exige veredito do servidor.
//
// Módulo PURO.

import type { MasteryRow } from "@/lib/adaptive/recommendation"

export type KnowledgeState =
  /** Nunca avaliado. Não existe evidência nenhuma. */
  | "UNTESTED"
  /** Evidência mostra que não domina. */
  | "GAP"
  /** Acerta às vezes; ainda não é confiável. */
  | "PARTIAL"
  /** Evidência consistente de domínio. */
  | "MASTERED"

export interface SkillState {
  skill: string
  subject: string | null
  state: KnowledgeState
  /** Tentativas avaliadas — não mensagens trocadas. */
  attempts: number
  correct: number
  box: number
}

/** Caixa Leitner → estado. 5 caixas, 4 estados. */
export function stateFromBox(box: number, attempts: number): KnowledgeState {
  if (attempts <= 0) return "UNTESTED"
  if (box >= 4) return "MASTERED"
  if (box === 3) return "PARTIAL"
  return "GAP"
}

export function skillStates(mastery: MasteryRow[]): SkillState[] {
  return mastery.map((m) => ({
    skill: m.topic,
    subject: m.subject ?? null,
    state: stateFromBox(m.box, m.times_seen),
    attempts: m.times_seen,
    correct: m.times_correct,
    box: m.box,
  }))
}

export interface KnowledgeSummary {
  states: SkillState[]
  mastered: SkillState[]
  partial: SkillState[]
  gaps: SkillState[]
  /** Total de tentativas avaliadas no objetivo. */
  evidenceCount: number
  /**
   * Prontidão 0–100, ou `null` quando não há evidência nenhuma.
   *
   * `null` em vez de 0 de propósito: "não sei" e "sei que está zerado" são
   * coisas diferentes, e mostrar 0% pra quem nunca foi avaliado é mentira.
   */
  readiness: number | null
}

/**
 * A MAIOR LACUNA — o que ensinar agora.
 *
 * Ordem: GAP antes de PARTIAL (mais frágil primeiro); entre iguais, o que
 * tem mais tentativas (erro recorrente dói mais que erro único).
 */
export function largestGap(states: SkillState[]): SkillState | null {
  const candidates = states.filter((s) => s.state === "GAP" || s.state === "PARTIAL")
  if (candidates.length === 0) return null
  return [...candidates].sort((a, b) => {
    if (a.state !== b.state) return a.state === "GAP" ? -1 : 1
    if (b.attempts !== a.attempts) return b.attempts - a.attempts
    return a.box - b.box
  })[0]
}

/**
 * Penalidade de COBERTURA.
 *
 * Dominar 2 de 8 habilidades que a prova cobra não é 100% de prontidão — é
 * 100% de um quarto da prova. Sem isso o aluno via um número alto e falso
 * logo no começo, que é a pior coisa que um medidor de prontidão pode fazer.
 *
 * Quando não há escopo modelado (`requiredSkills` vazio) não há como falar em
 * cobertura, e nada é penalizado — inventar um denominador seria pior.
 */
function coverageFactor(tested: SkillState[], requiredSkills: string[]): number {
  if (requiredSkills.length === 0) return 1
  const norm = (x: string) =>
    x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim()
  const covered = requiredSkills.filter((req) =>
    tested.some((t) => {
      const a = norm(t.skill)
      const b = norm(req)
      return a.includes(b) || b.includes(a)
    }),
  )
  return covered.length / requiredSkills.length
}

/**
 * Penalidade de CONSISTÊNCIA.
 *
 * Acertar 1 de 1 não é o mesmo que acertar 5 de 5. A caixa Leitner já sobe
 * devagar, mas uma única tentativa certa num tópico ainda produzia um número
 * otimista demais — aqui a confiança cresce com o volume de evidência.
 */
function consistencyFactor(tested: SkillState[]): number {
  if (tested.length === 0) return 1
  const attempts = tested.reduce((a, s) => a + s.attempts, 0)
  const perSkill = attempts / tested.length
  // 1 tentativa → 0,8; 2 → 0,9; 3+ → 1.
  return Math.min(1, 0.7 + 0.1 * Math.min(3, perSkill))
}

export function summarize(
  mastery: MasteryRow[],
  requiredSkills: string[] = [],
  /**
   * Multiplicador por TÓPICO (0–1) aplicado à contribuição de cada
   * habilidade. Vem do motor de turno: domínio demonstrado só em
   * reconhecimento vale menos que em questão no estilo da prova, e
   * habilidade com erro recorrente fica limitada. Ver
   * `readinessAdjustments` em turn-engine.ts.
   */
  adjust: Record<string, number> = {},
): KnowledgeSummary {
  const states = skillStates(mastery)
  const evidenceCount = states.reduce((a, s) => a + s.attempts, 0)
  const tested = states.filter((s) => s.state !== "UNTESTED")

  return {
    states,
    mastered: states.filter((s) => s.state === "MASTERED"),
    partial: states.filter((s) => s.state === "PARTIAL"),
    gaps: states.filter((s) => s.state === "GAP"),
    evidenceCount,
    // Sem evidência → null, nunca 0. "Não sei" e "sei que está zerado" são
    // coisas diferentes, e mostrar 0% pra quem nunca foi avaliado é mentira.
    readiness:
      tested.length === 0
        ? null
        : Math.round(
            (tested.reduce(
              (a, s) => a + (s.box / 5) * 100 * (adjust[s.skill.toLowerCase().trim()] ?? 1),
              0,
            ) /
              tested.length) *
              coverageFactor(tested, requiredSkills) *
              consistencyFactor(tested),
          ),
  }
}

/**
 * Resumo COMPACTO do estado pro prompt.
 *
 * Deliberadamente curto: entra em todo request da fase de ensino, então
 * cada caractere aqui é custo por turno.
 */
export function knowledgeStatePrompt(summary: KnowledgeSummary): string {
  if (summary.states.length === 0) return ""
  const line = (s: SkillState) => `${s.skill} (${s.correct}/${s.attempts})`
  const parts: string[] = []
  if (summary.gaps.length) parts.push(`LACUNAS: ${summary.gaps.map(line).join("; ")}`)
  if (summary.partial.length) parts.push(`PARCIAL: ${summary.partial.map(line).join("; ")}`)
  if (summary.mastered.length)
    parts.push(`DOMINADO (não reensine): ${summary.mastered.map((s) => s.skill).join("; ")}`)
  return `## ESTADO DO ALUNO NESTE OBJETIVO
${parts.join("\n")}`
}
