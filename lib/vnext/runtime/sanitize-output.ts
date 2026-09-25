// lib/vnext/runtime/sanitize-output.ts
//
// Prepara o RuntimeOutput para ir ao navegador.
//
// POR QUE EXISTE
// `RuntimeOutput.selectedQuestion` é a Question COMPLETA do banco, com
// `expectedAnswer`, `commonErrors` e `authorNote` dentro
// (runtime/index.ts:488). A rota /api/vnext/session serializava o output
// inteiro, então o gabarito chegava ao DevTools do aluno. Com o evaluator
// determinístico no servidor isso passou a ser exploração direta: ler a
// resposta e devolvê-la.
//
// `state` também sai: o servidor é dono dele (learning_topic_state), e ele
// carrega histórico de tentativas, misconceptions e pendingQuestionId.
// No lugar vai `progress`, um resumo apresentável.
//
// Módulo separado da rota de propósito — sem dependência de Supabase, então
// dá pra testar sem env var.

import type { RuntimeOutput } from "@/lib/vnext/runtime/types"
import type { Difficulty } from "@/lib/vnext/questions/types"

export interface SanitizedQuestion {
  id: string
  question: string
  topic: string
  skill: string
  difficulty: Difficulty
  /** Só em múltipla escolha: alternativas SEM indicar a correta. */
  options?: Array<{ id: string; text: string }>
}

export interface SessionProgress {
  methodPhase: string
  mastery: string
  attempts: number
  answeredSuccessfully: number
}

export function sanitizeOutput(output: RuntimeOutput) {
  const { selectedQuestion, state, ...rest } = output

  let question: SanitizedQuestion | null = null
  if (selectedQuestion) {
    const expected = selectedQuestion.expectedAnswer
    question = {
      id: selectedQuestion.id,
      question: selectedQuestion.question,
      topic: selectedQuestion.topic,
      skill: selectedQuestion.skill,
      difficulty: selectedQuestion.difficulty,
      // O aluno precisa ver as alternativas pra poder responder, mas não
      // qual é o gabarito.
      options:
        expected && expected.kind === "multiple-choice"
          ? expected.options.map((o) => ({ id: o.id, text: o.text }))
          : undefined,
    }
  }

  return {
    ...rest,
    selectedQuestion: question,
    progress: {
      methodPhase: state.currentMethodPhase,
      mastery: state.mastery,
      attempts: state.attempts.length,
      answeredSuccessfully: state.answeredSuccessfully.length,
    } satisfies SessionProgress,
  }
}
