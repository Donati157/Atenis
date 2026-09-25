// test/adaptive/deterministic-evaluator.test.ts
//
// O evaluator determinístico é a fronteira de confiança do ciclo adaptativo:
// é ele que decide acerto/erro no servidor, para que o cliente não possa
// declarar o próprio domínio. Se ele errar, o modelo do aluno corrompe.

import { describe, it, expect } from "vitest"
import {
  gradeAnswer,
  extractNumber,
  normalizeText,
  DeterministicAnswerEvaluator,
} from "../../lib/vnext/evaluator/deterministic"
import type { ExpectedAnswer, Question } from "../../lib/vnext/questions/types"
import type { QuestionBank } from "../../lib/vnext/questions/bank"

describe("extractNumber", () => {
  it("lê as formas que um aluno escreve de verdade", () => {
    expect(extractNumber("3")).toBe(3)
    expect(extractNumber("x = 3")).toBe(3)
    expect(extractNumber("3,14")).toBe(3.14)
    expect(extractNumber("-2")).toBe(-2)
    expect(extractNumber("1/2")).toBe(0.5)
    expect(extractNumber("-1/2")).toBe(-0.5)
    expect(extractNumber("a resposta é 42.")).toBe(42)
  })

  it("devolve null quando não há número", () => {
    expect(extractNumber("não sei")).toBeNull()
    expect(extractNumber("")).toBeNull()
  })
})

describe("normalizeText", () => {
  it("ignora acento, caixa e pontuação final", () => {
    expect(normalizeText("Função")).toBe("funcao")
    expect(normalizeText("  PARÁBOLA. ")).toBe("parabola")
  })
})

describe("gradeAnswer — numeric", () => {
  const expected: ExpectedAnswer = { kind: "numeric", value: 3, tolerance: 0.01 }

  it("aceita valor dentro da tolerância", () => {
    expect(gradeAnswer(expected, "3").outcome).toBe("correct")
    expect(gradeAnswer(expected, "x = 3").outcome).toBe("correct")
    expect(gradeAnswer(expected, "3,005").outcome).toBe("correct")
  })

  it("rejeita valor fora da tolerância", () => {
    expect(gradeAnswer(expected, "4").outcome).toBe("incorrect")
    expect(gradeAnswer(expected, "-3").outcome).toBe("incorrect")
  })

  it("resposta sem número é unclear, não erro", () => {
    expect(gradeAnswer(expected, "não sei").outcome).toBe("unclear")
  })

  it("resposta vazia é unclear", () => {
    expect(gradeAnswer(expected, "   ").outcome).toBe("unclear")
  })
})

describe("gradeAnswer — multiple-choice", () => {
  const expected: ExpectedAnswer = {
    kind: "multiple-choice",
    correctOptionId: "b",
    options: [
      { id: "a", text: "Para cima" },
      { id: "b", text: "Para baixo" },
    ],
  }

  it("aceita id da alternativa em qualquer caixa/pontuação", () => {
    expect(gradeAnswer(expected, "b").outcome).toBe("correct")
    expect(gradeAnswer(expected, "B").outcome).toBe("correct")
    expect(gradeAnswer(expected, "b)").outcome).toBe("correct")
  })

  it("aceita o texto da alternativa correta", () => {
    expect(gradeAnswer(expected, "Para baixo").outcome).toBe("correct")
  })

  it("alternativa errada é incorrect", () => {
    expect(gradeAnswer(expected, "a").outcome).toBe("incorrect")
    expect(gradeAnswer(expected, "Para cima").outcome).toBe("incorrect")
  })

  it("resposta que não bate com nenhuma alternativa é unclear", () => {
    expect(gradeAnswer(expected, "talvez").outcome).toBe("unclear")
  })
})

describe("gradeAnswer — short-answer", () => {
  const expected: ExpectedAnswer = {
    kind: "short-answer",
    acceptedAnswers: ["parábola", "uma parábola"],
    caseSensitive: false,
  }

  it("aceita variação de acento e caixa", () => {
    expect(gradeAnswer(expected, "Parabola").outcome).toBe("correct")
    expect(gradeAnswer(expected, "PARÁBOLA").outcome).toBe("correct")
    expect(gradeAnswer(expected, "uma parábola").outcome).toBe("correct")
  })

  it("resposta diferente é incorrect", () => {
    expect(gradeAnswer(expected, "reta").outcome).toBe("incorrect")
  })
})

describe("gradeAnswer — algebraic e rubric", () => {
  it("forma equivalente listada é aceita", () => {
    const expected: ExpectedAnswer = {
      kind: "algebraic",
      canonicalForm: "x^2 - 5x + 6",
      equivalentForms: ["(x-2)(x-3)"],
    }
    expect(gradeAnswer(expected, "x^2 - 5x + 6").outcome).toBe("correct")
    expect(gradeAnswer(expected, "(x-2)(x-3)").outcome).toBe("correct")
  })

  it("forma não catalogada é unclear, não erro — limitação nossa não pune o aluno", () => {
    const expected: ExpectedAnswer = {
      kind: "algebraic",
      canonicalForm: "x^2 - 5x + 6",
    }
    expect(gradeAnswer(expected, "(x-3)(x-2)").outcome).toBe("unclear")
  })

  it("rubrica não é avaliável deterministicamente", () => {
    const expected: ExpectedAnswer = { kind: "rubric-based", rubricId: "enem-c1" }
    expect(gradeAnswer(expected, "qualquer redação").outcome).toBe("unclear")
  })
})

// ---------- evaluator completo ----------

function fakeQuestion(expectedAnswer: ExpectedAnswer): Question {
  return {
    id: "q1",
    version: 1,
    status: "verified",
    question: "Qual o valor de x?",
    subject: "matematica",
    topic: "funcao-quadratica",
    skill: "resolver",
    difficulty: 1,
    cognitiveDepth: "apply",
    questionType: "practice",
    usableInPhases: ["practice"],
    prerequisites: [],
    expectedAnswer,
    commonErrors: [],
    sourceId: null,
    epistemicRole: "practice",
    createdAt: "2026-01-01T00:00:00Z",
  } as unknown as Question
}

function bankWith(q: Question | null): QuestionBank {
  return {
    register: async (x) => x,
    getById: async (id) => (q && q.id === id ? q : null),
    findBy: async () => [],
  } as unknown as QuestionBank
}

describe("DeterministicAnswerEvaluator", () => {
  it("usa o gabarito do banco, não o que o cliente mandou", async () => {
    const q = fakeQuestion({ kind: "numeric", value: 3 })
    const ev = new DeterministicAnswerEvaluator(bankWith(q))
    const wrong = await ev.evaluate({
      question: "Qual o valor de x?",
      studentAnswer: "99",
      questionRef: {
        id: "q1",
        skill: "resolver",
        subject: "matematica",
        topic: "funcao-quadratica",
        expectedAnswer: { kind: "numeric" },
        commonErrors: [],
      },
    })
    expect(wrong.outcome).toBe("incorrect")
    expect(wrong.correctness).toBe(0)
    expect(wrong.evaluatorId).toBe("deterministic-v1")
  })

  it("resposta certa vira correct com correctness 1", async () => {
    const q = fakeQuestion({ kind: "numeric", value: 3 })
    const ev = new DeterministicAnswerEvaluator(bankWith(q))
    const r = await ev.evaluate({
      question: "Qual o valor de x?",
      studentAnswer: "x = 3",
      questionRef: {
        id: "q1",
        skill: "resolver",
        subject: "matematica",
        topic: "funcao-quadratica",
        expectedAnswer: { kind: "numeric" },
        commonErrors: [],
      },
    })
    expect(r.outcome).toBe("correct")
    expect(r.correctness).toBe(1)
    expect(r.recommendedNextAction).toBe("advance")
  })

  it("sem questionRef não inventa veredito", async () => {
    const ev = new DeterministicAnswerEvaluator(bankWith(null))
    const r = await ev.evaluate({ question: "?", studentAnswer: "3" })
    expect(r.outcome).toBe("unclear")
  })

  it("questão inexistente no banco não inventa veredito", async () => {
    const ev = new DeterministicAnswerEvaluator(bankWith(null))
    const r = await ev.evaluate({
      question: "?",
      studentAnswer: "3",
      questionRef: {
        id: "nao-existe",
        skill: "s",
        subject: "matematica",
        topic: "t",
        expectedAnswer: { kind: "numeric" },
        commonErrors: [],
      },
    })
    expect(r.outcome).toBe("unclear")
  })

  it("não inventa código de misconception que ninguém observou", async () => {
    const q = fakeQuestion({ kind: "numeric", value: 3 })
    const ev = new DeterministicAnswerEvaluator(bankWith(q))
    const r = await ev.evaluate({
      question: "?",
      studentAnswer: "99",
      questionRef: {
        id: "q1",
        skill: "s",
        subject: "matematica",
        topic: "t",
        expectedAnswer: { kind: "numeric" },
        commonErrors: [{ code: "algum-code", description: "x" }],
      },
    })
    expect(r.errors.every((e) => e.code === undefined)).toBe(true)
  })
})
