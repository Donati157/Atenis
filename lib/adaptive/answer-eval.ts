// lib/adaptive/answer-eval.ts
//
// VEREDITO SOBRE A RESPOSTA DO ALUNO, decidido com schema.
//
// POR QUE EXISTE — O DEADLOCK DO DIAGNÓSTICO
//
// Medido no fluxo real (5 turnos, conta de aluno independente, banco de
// produção): o tutor fazia pergunta diagnóstica, o aluno respondia, e o
// tutor fazia OUTRA pergunta. Para sempre. Nunca ensinava.
//
// A causa era estrutural, não de prompt:
//
//   • a fase `diagnostic` responde com uma questão montada pelo servidor e
//     RETORNA antes do `streamText`;
//   • evidência só era escrita pela tool `record_mastery`, que só existe no
//     `streamText`;
//   • e `derivePhase` só sai de `diagnostic` com evidenceCount >= 2.
//
// Ou seja: para ganhar evidência era preciso sair do diagnóstico, e para
// sair do diagnóstico era preciso ter evidência. Deadlock. O aluno ficava
// preso num loop de perguntas, que é o pior lugar possível pra ficar preso.
//
// A saída não pode ser pedir ao modelo que "avalie e decida avançar" — isso
// devolve o controle do método pro LLM. Aqui o modelo preenche um VEREDITO
// (schema sem campo de texto livre), o SERVIDOR grava a evidência e o
// SERVIDOR recalcula a fase. O avanço passa a ser consequência de evidência
// registrada, não de o modelo decidir obedecer.

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel } from "ai"
import { ERROR_TYPES } from "@/lib/adaptive/error-types"

/**
 * O QUE O MODELO PODE DEVOLVER.
 *
 * Deliberadamente AUSENTES: explanation, feedback, correctAnswer, lesson,
 * nextQuestion. Este turno não é o lugar de ensinar nem de corrigir — é o
 * lugar de MEDIR. O texto que o aluno lê continua sendo montado pelo
 * servidor ou gerado na fase de ensino, que é onde ensinar é permitido.
 */
export const answerVerdictSchema = z.object({
  /**
   * `answered` só quando o aluno de fato tentou responder a questão.
   * `not_an_answer` cobre mudar de assunto, pedir outra coisa, ou devolver
   * uma pergunta — nesses casos NÃO existe tentativa pra medir, e inventar
   * uma evidência aqui envenenaria o modelo do aluno.
   */
  kind: z.enum(["answered", "not_an_answer"]).default("not_an_answer"),
  /** Veredito. Só vale quando kind === 'answered'. */
  verdict: z.enum(["correct", "partial", "incorrect"]).default("incorrect"),
  /** Tipo do erro, pra remediação dirigida. Vazio quando acertou. */
  // `nullable` pelo mesmo motivo do anchorIndex: o modelo manda null quando
  // nao houve erro, e null nao satisfaz optional().
  errorType: z.enum(ERROR_TYPES).nullable().optional(),
})

export type AnswerVerdict = z.infer<typeof answerVerdictSchema>

export interface EvaluateAnswerArgs {
  model: LanguageModel
  /** A questão que estava de pé. Vem do estado da thread, não do modelo. */
  question: string
  /** A fala do aluno a ser avaliada. */
  answer: string
  /** Trechos literais do material, quando houver, pra julgar com base nele. */
  excerpts?: string[]
}

/**
 * Avalia a resposta. Nunca lança: falha vira `null` e o turno segue sem
 * registrar evidência (degradação — jamais uma evidência inventada).
 */
export async function evaluateAnswer(
  args: EvaluateAnswerArgs,
): Promise<AnswerVerdict | null> {
  const material =
    args.excerpts && args.excerpts.length > 0
      ? `\n\nTrechos literais do material (julgue com base neles):\n${args.excerpts
          .map((e) => `- "${e}"`)
          .join("\n")}`
      : ""

  const attempt = async () => {
    const { object } = await generateObject({
      model: args.model,
      schema: answerVerdictSchema,
      system: `Você julga se a resposta de um aluno à questão abaixo está correta. Você NÃO ensina, NÃO explica e NÃO corrige — apenas classifica.

QUESTÃO QUE ESTAVA DE PÉ:
${args.question}

RESPOSTA DO ALUNO:
${args.answer}${material}

Regras:
- kind = "answered" apenas se o aluno tentou responder A ESTA questão. Se ele mudou de assunto, pediu outra coisa, disse apenas que entendeu ou devolveu uma pergunta, kind = "not_an_answer".
- verdict = "correct" quando o essencial está certo; "partial" quando acerta em parte ou acerta sem justificar; "incorrect" quando erra o essencial.
- errorType só quando houver erro.`,
      prompt: "Classifique a resposta do aluno conforme as regras.",
    })
    return object
  }

  try {
    return await attempt()
  } catch {
    try {
      return await attempt()
    } catch {
      return null
    }
  }
}

/** Confiança do veredito por tipo. Juízo de LLM nunca vale 1. */
export function confidenceOf(v: AnswerVerdict): number {
  if (v.verdict === "partial") return 0.6
  return 0.8
}
