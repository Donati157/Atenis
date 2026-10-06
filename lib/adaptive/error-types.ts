// lib/adaptive/error-types.ts
//
// Taxonomia de erro. É o que transforma "errou" em "errou POR QUÊ" — e sem
// isso a correção vira reensino do capítulo inteiro.
//
// Guardado em `learning_events.metadata` (jsonb, já existe). Sem migration.
//
// Módulo PURO.

import { z } from "zod"

export const ERROR_TYPES = [
  /** Não entendeu o conceito. Exige mini-lesson. */
  "CONCEPTUAL",
  /** Entendeu, errou a conta/álgebra. Não reensine o conceito. */
  "CALCULATION",
  /** Não leu direito o enunciado / interpretou mal o texto. */
  "READING",
  /** Travou no termo técnico, não na ideia. */
  "VOCABULARY",
  /** Caiu numa alternativa-pegadinha / se distraiu. */
  "DISTRACTION",
  /** Começou certo e parou antes do fim. */
  "INCOMPLETE",
] as const

export type ErrorType = (typeof ERROR_TYPES)[number]

export const errorTypeSchema = z.enum(ERROR_TYPES)

/**
 * O que a correção deve fazer para cada tipo.
 *
 * Isto existe pra impedir a reação única "errou → explica tudo de novo".
 * Erro de conta não pede aula de conceito.
 */
export const REMEDIATION: Record<ErrorType, string> = {
  CONCEPTUAL:
    "O conceito não está firme. Dê a mini-lição completa (conceito → modelo mental → exemplo) e um exercício do MESMO conceito.",
  CALCULATION:
    "O conceito está certo — NÃO reensine o conceito. Aponte o passo exato onde a conta saiu errada e peça refazer só esse passo.",
  READING:
    "O erro foi de leitura do enunciado, não de conteúdo. Releia o enunciado COM ele, marcando o que estava sendo pedido, e repita a questão.",
  VOCABULARY:
    "Faltou o termo, não a ideia. Dê a definição curta do termo e reapresente a MESMA questão com o termo explicado.",
  DISTRACTION:
    "Ele sabe — escorregou. Mostre o que diferenciava a alternativa certa da escolhida e passe outra questão parecida para firmar a atenção.",
  INCOMPLETE:
    "O raciocínio começou certo. Reconheça a parte correta e peça SÓ a continuação, do ponto onde parou.",
}

/**
 * Erro RECORRENTE: mesmo tipo em tentativas suficientes.
 *
 * Erro repetido não é azar — é lacuna estrutural, e muda a conduta.
 */
export function recurringErrorType(
  recent: Array<{ errorType?: ErrorType | null }>,
  minOccurrences = 3,
): ErrorType | null {
  const counts = new Map<ErrorType, number>()
  for (const e of recent) {
    if (!e.errorType) continue
    counts.set(e.errorType, (counts.get(e.errorType) ?? 0) + 1)
  }
  let best: ErrorType | null = null
  let bestN = 0
  for (const [t, n] of counts) {
    if (n > bestN) {
      best = t
      bestN = n
    }
  }
  return bestN >= minOccurrences ? best : null
}

/** Dificuldade do exercício. 1 reconhecer → 5 questão nova no estilo da prova. */
export const DIFFICULTY_LADDER = [
  "reconhecimento",
  "aplicação direta",
  "explicação",
  "integração",
  "questão nova no estilo da prova",
] as const

export type DifficultyLevel = 1 | 2 | 3 | 4 | 5

/**
 * Próxima dificuldade a partir do estado da habilidade.
 *
 * Sobe com acerto, desce com erro, e nunca volta ao nível 1 por um erro
 * isolado — refazer reconhecimento com quem já aplica é perder tempo dele.
 */
export function nextDifficulty(args: {
  current?: DifficultyLevel | null
  lastCorrect: boolean | null
  consecutiveCorrect: number
}): DifficultyLevel {
  const cur = args.current ?? 1
  if (args.lastCorrect === null) return cur
  if (args.lastCorrect) {
    return Math.min(5, cur + (args.consecutiveCorrect >= 2 ? 2 : 1)) as DifficultyLevel
  }
  return Math.max(1, cur - 1) as DifficultyLevel
}

export function difficultyLabel(level: DifficultyLevel): string {
  return DIFFICULTY_LADDER[level - 1] ?? DIFFICULTY_LADDER[0]
}
