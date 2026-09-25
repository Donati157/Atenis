// test/adaptive/no-answer-leak.test.ts
//
// O gabarito não pode chegar ao navegador.
//
// `RuntimeOutput.selectedQuestion` é a Question COMPLETA do banco, com
// `expectedAnswer` dentro (runtime/index.ts:488). A rota serializava o
// output inteiro, então o aluno lia a resposta no DevTools. Com o evaluator
// determinístico isso virou exploração direta: ler o gabarito e devolvê-lo.
//
// Este teste é a barreira de regressão: se alguém voltar a serializar o
// output cru, ele quebra.

import { describe, it, expect } from "vitest"
import { sanitizeOutput } from "../../lib/vnext/runtime/sanitize-output"
import type { RuntimeOutput } from "../../lib/vnext/runtime/types"

function outputWith(expectedAnswer: unknown): RuntimeOutput {
  return {
    studentId: "aluno-1",
    topic: "funcao-quadratica",
    executedPhase: "practice",
    nextExpectedPhase: "practice",
    awaitingStudentInput: true,
    strategy: "worked_example",
    transitionReason: "ok",
    reply: null,
    criticReport: null,
    refinementAttempts: 0,
    selectedQuestion: {
      id: "q1",
      question: "Qual o valor de a?",
      topic: "funcao-quadratica",
      subject: "matematica",
      skill: "identificar-coeficientes",
      difficulty: "medium",
      expectedAnswer,
      commonErrors: [{ code: "sinal-trocado", description: "trocou o sinal" }],
      authorNote: "nota interna do autor",
    },
    state: {
      studentId: "aluno-1",
      topic: "funcao-quadratica",
      currentMethodPhase: "practice",
      mastery: "emerging",
      attempts: [{ outcome: "failure", questionId: "q1" }],
      answeredSuccessfully: ["q0"],
      misconceptions: [{ code: "sinal-trocado", attempts: 2 }],
      verifyPassStreak: 0,
      pendingQuestionId: "q1",
    },
    budgets: {},
    trace: [],
  } as unknown as RuntimeOutput
}

/** Procura uma chave em qualquer profundidade do objeto serializado. */
function hasKeyDeep(value: unknown, key: string): boolean {
  if (value === null || typeof value !== "object") return false
  if (Array.isArray(value)) return value.some((v) => hasKeyDeep(v, key))
  const obj = value as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(obj, key)) return true
  return Object.values(obj).some((v) => hasKeyDeep(v, key))
}

describe("sanitizeOutput — gabarito não vaza", () => {
  it("remove expectedAnswer numérico", () => {
    const clean = sanitizeOutput(outputWith({ kind: "numeric", value: 3, tolerance: 0.01 }))
    expect(hasKeyDeep(clean, "expectedAnswer")).toBe(false)
    const json = JSON.stringify(clean)
    expect(json).not.toContain("tolerance")
    // o valor 3 não pode aparecer como resposta
    expect(hasKeyDeep(clean, "value")).toBe(false)
  })

  it("remove acceptedAnswers de short-answer", () => {
    const clean = sanitizeOutput(
      outputWith({ kind: "short-answer", acceptedAnswers: ["parábola"], caseSensitive: false }),
    )
    expect(JSON.stringify(clean)).not.toContain("parábola")
    expect(hasKeyDeep(clean, "acceptedAnswers")).toBe(false)
  })

  it("em múltipla escolha mostra as alternativas mas NÃO qual é a correta", () => {
    const clean = sanitizeOutput(
      outputWith({
        kind: "multiple-choice",
        correctOptionId: "b",
        options: [
          { id: "a", text: "Para cima" },
          { id: "b", text: "Para baixo" },
        ],
      }),
    )
    const json = JSON.stringify(clean)
    // o aluno precisa ver as opções pra poder responder
    expect(json).toContain("Para cima")
    expect(json).toContain("Para baixo")
    // mas não qual delas é o gabarito
    expect(hasKeyDeep(clean, "correctOptionId")).toBe(false)
    expect(json).not.toContain("correctOptionId")
  })

  it("não vaza commonErrors nem authorNote", () => {
    const clean = sanitizeOutput(outputWith({ kind: "numeric", value: 3 }))
    expect(hasKeyDeep(clean, "commonErrors")).toBe(false)
    expect(JSON.stringify(clean)).not.toContain("nota interna do autor")
  })

  it("não vaza o state interno (attempts, misconceptions, pendingQuestionId)", () => {
    const clean = sanitizeOutput(outputWith({ kind: "numeric", value: 3 }))
    expect(hasKeyDeep(clean, "state")).toBe(false)
    expect(hasKeyDeep(clean, "misconceptions")).toBe(false)
    expect(hasKeyDeep(clean, "pendingQuestionId")).toBe(false)
    expect(hasKeyDeep(clean, "verifyPassStreak")).toBe(false)
    // `progress.attempts` é uma CONTAGEM, exposta de propósito. O que não
    // pode vazar é o array de AttemptRecord com questionId e outcome.
    expect(typeof clean.progress.attempts).toBe("number")
    expect(Array.isArray((clean as unknown as { attempts?: unknown }).attempts)).toBe(false)
    expect(JSON.stringify(clean)).not.toContain("outcome")
  })

  it("preserva o que a UI precisa: enunciado, fase e progresso", () => {
    const clean = sanitizeOutput(outputWith({ kind: "numeric", value: 3 }))
    expect(clean.selectedQuestion?.question).toBe("Qual o valor de a?")
    expect(clean.selectedQuestion?.id).toBe("q1")
    expect(clean.selectedQuestion?.difficulty).toBe("medium")
    expect(clean.executedPhase).toBe("practice")
    expect(clean.progress.attempts).toBe(1)
    expect(clean.progress.answeredSuccessfully).toBe(1)
    expect(clean.progress.mastery).toBe("emerging")
  })

  it("sem questão selecionada devolve null sem quebrar", () => {
    const out = outputWith({ kind: "numeric", value: 3 })
    ;(out as { selectedQuestion: unknown }).selectedQuestion = null
    const clean = sanitizeOutput(out)
    expect(clean.selectedQuestion).toBeNull()
  })
})
