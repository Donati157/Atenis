// lib/vnext/evaluator/deterministic.ts
//
// Evaluator server-side que compara a resposta do aluno com o
// `expectedAnswer` da própria questão. Determinístico, sem IA, sem rede.
//
// POR QUE ISSO EXISTE
// O contrato antigo do Runtime aceitava `studentEvent.answer.correct`
// vindo do cliente (evaluate-answer.ts:219, caminho `trustedEvaluation`).
// Isso significa que o browser declarava o próprio acerto. Como o modelo
// do aluno agora dirige recomendação, plano e a visão do professor, essa
// declaração não pode vir do cliente.
//
// Aqui o cliente manda SÓ o texto da resposta. Quem decide é o servidor,
// comparando com o gabarito que nunca sai do processo.
//
// SOBRE O CONTRATO
// `EvaluationInput.questionRef` entrega de propósito apenas
// `{kind, canonicalForm}` do gabarito — o desenho evita vazar a resposta
// pra um evaluator LLM (evaluator/types.ts:117-124). Um evaluator
// determinístico rodando no servidor tem acesso legítimo ao banco, então
// ele busca a questão por id e usa o `expectedAnswer` completo. O
// contrato público não muda.
//
// O QUE ELE NÃO FAZ
// `rubric-based` não é avaliável mecanicamente — devolve `unclear` em vez
// de fingir um veredito. `unclear` não vira evidência (ver
// lib/adaptive/evidence.ts), então redação não contamina o modelo.

import type { QuestionBank } from "@/lib/vnext/questions/bank"
import type { ExpectedAnswer, Question } from "@/lib/vnext/questions/types"
import type {
  EvaluationInput,
  EvaluationResult,
  StudentAnswerEvaluator,
} from "@/lib/vnext/evaluator/types"

export const DETERMINISTIC_EVALUATOR_ID = "deterministic-v1"

/**
 * Normaliza texto livre pra comparação: minúsculas, sem acento, sem
 * pontuação de borda, espaços colapsados.
 */
export function normalizeText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[.,;:!?]+$/g, "")
    .replace(/\s+/g, " ")
}

/**
 * Extrai um número da resposta do aluno. Aceita as formas que um aluno
 * brasileiro escreve de verdade: "x = 3", "3,14", "R$ 2.50", "-1/2".
 * Devolve null quando não há número inequívoco.
 */
export function extractNumber(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, " ").trim()

  // Fração simples: "3/4", "-1/2"
  const frac = cleaned.match(/(-?\d+)\s*\/\s*(\d+)/)
  if (frac) {
    const den = Number(frac[2])
    if (den !== 0) return Number(frac[1]) / den
  }

  // Pega o último número do texto: em "x = 3" o que importa é o 3.
  // Vírgula decimal brasileira vira ponto; ponto de milhar é removido.
  const matches = cleaned.match(/-?\d+(?:[.,]\d+)?/g)
  if (!matches || matches.length === 0) return null
  const last = matches[matches.length - 1]
  const normalized = last.includes(",")
    ? last.replace(/\./g, "").replace(",", ".")
    : last
  const n = Number(normalized)
  return Number.isFinite(n) ? n : null
}

function result(
  partial: Omit<EvaluationResult, "evaluatorId" | "detectedConcepts" | "errors" | "recommendedNextAction"> &
    Partial<Pick<EvaluationResult, "detectedConcepts" | "errors" | "recommendedNextAction">>,
): EvaluationResult {
  return {
    detectedConcepts: [],
    errors: [],
    recommendedNextAction: "unknown",
    ...partial,
    evaluatorId: DETERMINISTIC_EVALUATOR_ID,
  }
}

function correctResult(reasoning: string, quote: string): EvaluationResult {
  return result({
    outcome: "correct",
    correctness: 1,
    reasoning,
    evidence: { studentQuote: quote.slice(0, 1000) },
    recommendedNextAction: "advance",
  })
}

function incorrectResult(
  reasoning: string,
  quote: string,
  question: Question | null,
): EvaluationResult {
  // Sem análise semântica não dá pra dizer QUAL common error o aluno
  // cometeu. Só reporta o erro genérico — não inventa `code`, senão o
  // Runtime registraria uma misconception que ninguém observou.
  return result({
    outcome: "incorrect",
    correctness: 0,
    reasoning,
    evidence: {
      studentQuote: quote.slice(0, 1000),
      expectedQuote: question ? describeExpected(question.expectedAnswer) : undefined,
    },
    errors: [
      {
        kind: "conceptual",
        description: "Resposta não corresponde ao gabarito da questão.",
        severity: "major",
      },
    ],
    recommendedNextAction: "switch-strategy",
  })
}

function unclearResult(reasoning: string, quote: string): EvaluationResult {
  return result({
    outcome: "unclear",
    correctness: 0,
    reasoning,
    evidence: { studentQuote: quote.slice(0, 1000) },
    recommendedNextAction: "check-conditions",
  })
}

function describeExpected(expected: ExpectedAnswer): string {
  switch (expected.kind) {
    case "numeric":
      return expected.unit ? `${expected.value} ${expected.unit}` : String(expected.value)
    case "algebraic":
      return expected.canonicalForm
    case "multiple-choice":
      return `opção ${expected.correctOptionId}`
    case "short-answer":
      return expected.acceptedAnswers[0]
    case "rubric-based":
      return `rubrica ${expected.rubricId}`
  }
}

/** Compara resposta com gabarito. Exportada pra teste direto. */
export function gradeAnswer(
  expected: ExpectedAnswer,
  studentAnswer: string,
): { outcome: "correct" | "incorrect" | "unclear"; reasoning: string } {
  const answer = studentAnswer.trim()
  if (answer.length === 0) {
    return { outcome: "unclear", reasoning: "Resposta vazia." }
  }

  switch (expected.kind) {
    case "numeric": {
      const got = extractNumber(answer)
      if (got === null) {
        return {
          outcome: "unclear",
          reasoning: "Não foi possível identificar um número na resposta.",
        }
      }
      const tol = expected.tolerance ?? 0
      const ok = Math.abs(got - expected.value) <= tol
      return {
        outcome: ok ? "correct" : "incorrect",
        reasoning: ok
          ? `Valor ${got} corresponde ao esperado ${expected.value} (tolerância ${tol}).`
          : `Valor ${got} difere do esperado ${expected.value} (tolerância ${tol}).`,
      }
    }

    case "multiple-choice": {
      const norm = normalizeText(answer)
      const correctOption = expected.options.find(
        (o) => o.id === expected.correctOptionId,
      )
      // Aceita o id da alternativa ("b", "B", "b)") ou o texto dela.
      const idMatch =
        norm === normalizeText(expected.correctOptionId) ||
        norm.replace(/[)\].]/g, "") === normalizeText(expected.correctOptionId)
      const textMatch =
        !!correctOption && norm === normalizeText(correctOption.text)
      if (idMatch || textMatch) {
        return { outcome: "correct", reasoning: `Alternativa ${expected.correctOptionId} é a correta.` }
      }
      // Bateu com outra alternativa → erro claro. Não bateu com nenhuma → ambíguo.
      const chosen = expected.options.find(
        (o) =>
          normalizeText(o.id) === norm ||
          norm.replace(/[)\].]/g, "") === normalizeText(o.id) ||
          normalizeText(o.text) === norm,
      )
      if (chosen) {
        return {
          outcome: "incorrect",
          reasoning: `Aluno escolheu "${chosen.id}"; a correta é "${expected.correctOptionId}".`,
        }
      }
      return {
        outcome: "unclear",
        reasoning: "Resposta não corresponde a nenhuma alternativa.",
      }
    }

    case "short-answer": {
      const accepted = expected.acceptedAnswers
      const hit = expected.caseSensitive
        ? accepted.some((a) => a.trim() === answer)
        : accepted.some((a) => normalizeText(a) === normalizeText(answer))
      return {
        outcome: hit ? "correct" : "incorrect",
        reasoning: hit
          ? "Resposta consta entre as aceitas."
          : "Resposta não consta entre as aceitas.",
      }
    }

    case "algebraic": {
      const forms = [expected.canonicalForm, ...(expected.equivalentForms ?? [])]
      // Comparação sintática: remove espaços e normaliza. Não há CAS aqui,
      // então formas algebricamente equivalentes mas escritas diferente do
      // catálogo saem como `unclear`, não como erro — evita punir o aluno
      // por uma limitação nossa.
      const strip = (s: string) => normalizeText(s).replace(/\s/g, "")
      const got = strip(answer)
      if (forms.some((f) => strip(f) === got)) {
        return { outcome: "correct", reasoning: "Forma algébrica corresponde ao gabarito." }
      }
      return {
        outcome: "unclear",
        reasoning:
          "Forma algébrica não bate literalmente com o catálogo; não é possível decidir sem CAS.",
      }
    }

    case "rubric-based":
      return {
        outcome: "unclear",
        reasoning: "Questão com rubrica não é avaliável deterministicamente.",
      }
  }
}

/**
 * Evaluator determinístico. Busca a questão no banco pelo id ancorado
 * server-side (`pendingQuestionId`) e compara com o gabarito.
 */
export class DeterministicAnswerEvaluator implements StudentAnswerEvaluator {
  readonly id = DETERMINISTIC_EVALUATOR_ID

  constructor(private readonly bank: QuestionBank) {}

  async evaluate(input: EvaluationInput): Promise<EvaluationResult> {
    const questionId = input.questionRef?.id
    if (!questionId) {
      return unclearResult(
        "Sem referência de questão; não há gabarito para comparar.",
        input.studentAnswer,
      )
    }

    const question = await this.bank.getById(questionId)
    if (!question) {
      return unclearResult(
        `Questão ${questionId} não encontrada no banco.`,
        input.studentAnswer,
      )
    }

    const graded = gradeAnswer(question.expectedAnswer, input.studentAnswer)
    if (graded.outcome === "correct") {
      return correctResult(graded.reasoning, input.studentAnswer)
    }
    if (graded.outcome === "incorrect") {
      return incorrectResult(graded.reasoning, input.studentAnswer, question)
    }
    return unclearResult(graded.reasoning, input.studentAnswer)
  }
}
