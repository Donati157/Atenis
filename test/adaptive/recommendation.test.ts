// test/adaptive/recommendation.test.ts
//
// O núcleo do ciclo adaptativo precisa ser determinístico: a mesma entrada
// tem que produzir a mesma recomendação e a mesma justificativa, sempre.
// Se isso variar, o professor vê uma explicação e o aluno vê outra.

import { describe, it, expect } from "vitest"
import {
  recommendNextStep,
  deriveWeakAreas,
  summarizeStudent,
  readinessForObjective,
  type MasteryRow,
  type EvidenceRow,
} from "../../lib/adaptive/recommendation"

const NOW = new Date("2026-09-25T12:00:00Z")
const PAST = "2026-09-20T12:00:00Z"
const FUTURE = "2026-10-20T12:00:00Z"

function row(over: Partial<MasteryRow> = {}): MasteryRow {
  return {
    subject: "Matemática",
    topic: "frações",
    box: 3,
    times_seen: 3,
    times_correct: 2,
    last_seen: PAST,
    next_review: FUTURE,
    ...over,
  }
}

describe("recommendNextStep", () => {
  it("sem dados: diz explicitamente que não há evidência, sem inventar número", () => {
    const rec = recommendNextStep([], [], NOW)
    expect(rec.kind).toBe("no_data")
    expect(rec.topic).toBeNull()
    expect(rec.masteryPercent).toBeNull()
    expect(rec.reason.observed).toMatch(/não há evidências suficientes/i)
  })

  it("prioriza tópico frágil E vencido acima de tudo", () => {
    const rec = recommendNextStep(
      [
        row({ topic: "equações", box: 1, next_review: FUTURE }),
        row({ topic: "frações", box: 2, next_review: PAST }),
        row({ topic: "geometria", box: 5, next_review: PAST }),
      ],
      [],
      NOW,
    )
    expect(rec.kind).toBe("weak_and_due")
    expect(rec.topic).toBe("frações")
  })

  it("frágil sem vencimento vem antes de vencido consolidado", () => {
    const rec = recommendNextStep(
      [
        row({ topic: "geometria", box: 5, next_review: PAST }),
        row({ topic: "equações", box: 1, next_review: FUTURE }),
      ],
      [],
      NOW,
    )
    expect(rec.kind).toBe("weak")
    expect(rec.topic).toBe("equações")
  })

  it("só vencido consolidado → review_due", () => {
    const rec = recommendNextStep(
      [row({ topic: "geometria", box: 4, next_review: PAST })],
      [],
      NOW,
    )
    expect(rec.kind).toBe("review_due")
    expect(rec.topic).toBe("geometria")
  })

  it("nada pendente → advance pelo menos consolidado", () => {
    const rec = recommendNextStep(
      [
        row({ topic: "geometria", box: 5, next_review: FUTURE }),
        row({ topic: "frações", box: 3, next_review: FUTURE }),
      ],
      [],
      NOW,
    )
    expect(rec.kind).toBe("advance")
    expect(rec.topic).toBe("frações")
  })

  it("é determinístico: ordem de entrada não muda a saída", () => {
    const rows = [
      row({ subject: "Matemática", topic: "b", box: 1, next_review: PAST }),
      row({ subject: "Matemática", topic: "a", box: 1, next_review: PAST }),
      row({ subject: "Física", topic: "c", box: 1, next_review: PAST }),
    ]
    const a = recommendNextStep(rows, [], NOW)
    const b = recommendNextStep([...rows].reverse(), [], NOW)
    const c = recommendNextStep([rows[1], rows[2], rows[0]], [], NOW)
    expect(a.topic).toBe(b.topic)
    expect(a.subject).toBe(b.subject)
    expect(a.topic).toBe(c.topic)
    expect(a.reason).toEqual(b.reason)
  })

  it("a justificativa liga evidência → estado → ação", () => {
    const rec = recommendNextStep(
      [row({ topic: "frações", box: 1, times_seen: 3, times_correct: 1, next_review: PAST })],
      [
        { kind: "exercise_answer", subject: "Matemática", topic: "frações", correct: false, created_at: PAST },
        { kind: "exercise_answer", subject: "Matemática", topic: "frações", correct: true, created_at: PAST },
      ],
      NOW,
    )
    expect(rec.reason.observed).toContain("frações")
    expect(rec.reason.observed).toContain("2 evidências")
    expect(rec.reason.state).toContain("20%")
    expect(rec.reason.state).toContain("caixa 1 de 5")
    expect(rec.reason.action).toContain("frações")
    expect(rec.evidenceCount).toBe(2)
  })

  it("ignora eventos sem correção ao contar evidência avaliada", () => {
    const evidence: EvidenceRow[] = [
      { kind: "chat_message", subject: "Matemática", topic: "frações", correct: null, created_at: PAST },
      { kind: "exercise_answer", subject: "Matemática", topic: "frações", correct: false, created_at: PAST },
    ]
    const rec = recommendNextStep([row({ topic: "frações", box: 1 })], evidence, NOW)
    expect(rec.evidenceCount).toBe(1)
  })
})

describe("deriveWeakAreas", () => {
  it("devolve só os frágeis, ordenados, no formato que o plano consome", () => {
    const weak = deriveWeakAreas([
      row({ topic: "geometria", box: 5 }),
      row({ topic: "frações", box: 1 }),
      row({ topic: "equações", box: 2 }),
    ])
    expect(weak).toEqual(["frações (Matemática)", "equações (Matemática)"])
  })

  it("respeita o limite", () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      row({ topic: `t${i}`, box: 1 }),
    )
    expect(deriveWeakAreas(rows, 3)).toHaveLength(3)
  })

  it("sem frágeis devolve lista vazia, não inventa", () => {
    expect(deriveWeakAreas([row({ box: 5 })])).toEqual([])
  })
})

describe("summarizeStudent", () => {
  it("separa fortes e dificuldades sem inventar números", () => {
    const s = summarizeStudent(
      [
        row({ topic: "geometria", box: 5, next_review: FUTURE }),
        row({ topic: "frações", box: 1, next_review: PAST }),
        row({ topic: "equações", box: 4, next_review: FUTURE }),
      ],
      [
        { kind: "exercise_answer", subject: "Matemática", topic: "frações", correct: false, created_at: PAST },
        { kind: "chat_message", subject: null, topic: null, correct: null, created_at: PAST },
      ],
      NOW,
    )
    expect(s.totalTopics).toBe(3)
    expect(s.struggles.map((r) => r.topic)).toEqual(["frações"])
    expect(s.strengths.map((r) => r.topic).sort()).toEqual(["equações", "geometria"])
    expect(s.dueCount).toBe(1)
    expect(s.evaluatedEvidence).toBe(1)
  })

  it("aluno sem dados devolve tudo zerado", () => {
    const s = summarizeStudent([], [], NOW)
    expect(s.totalTopics).toBe(0)
    expect(s.strengths).toEqual([])
    expect(s.struggles).toEqual([])
    expect(s.evaluatedEvidence).toBe(0)
  })
})

describe("readinessForObjective", () => {
  it("sem evidência não inventa porcentagem", () => {
    const r = readinessForObjective([], "Plano Cartesiano")
    expect(r.percent).toBeNull()
    expect(r.status).toBe("no_evidence")
    expect(r.label).toMatch(/não há evidências suficientes/i)
  })

  it("tópico não relacionado não conta pro objetivo", () => {
    const r = readinessForObjective(
      [row({ topic: "trigonometria", box: 5 })],
      "Plano Cartesiano",
    )
    expect(r.percent).toBeNull()
    expect(r.matchedTopics).toHaveLength(0)
  })

  it("casa tópico com objetivo ignorando acento e caixa", () => {
    const r = readinessForObjective(
      [row({ topic: "plano cartesiano", box: 2 })],
      "Plano Cartesiano",
    )
    expect(r.matchedTopics).toHaveLength(1)
    expect(r.percent).toBe(40)
    expect(r.status).toBe("building")
  })

  it("casa quando o tópico é mais específico que o objetivo", () => {
    const r = readinessForObjective(
      [row({ topic: "plano cartesiano quadrantes", box: 3 })],
      "plano cartesiano",
    )
    expect(r.matchedTopics).toHaveLength(1)
  })

  it("média entre os tópicos do objetivo", () => {
    const r = readinessForObjective(
      [
        row({ topic: "plano cartesiano", box: 5 }),
        row({ topic: "plano cartesiano pontos", box: 1 }),
      ],
      "plano cartesiano",
    )
    // (100 + 20) / 2 = 60
    expect(r.percent).toBe(60)
    expect(r.status).toBe("building")
  })

  it("caixa alta marca prontidão", () => {
    const r = readinessForObjective(
      [row({ topic: "plano cartesiano", box: 4 })],
      "Plano Cartesiano",
    )
    expect(r.percent).toBe(80)
    expect(r.status).toBe("ready")
    expect(r.label).toMatch(/demonstrou domínio/i)
  })

  it("é determinístico", () => {
    const rows = [
      row({ topic: "plano cartesiano", box: 3 }),
      row({ topic: "plano cartesiano eixos", box: 2 }),
    ]
    const a = readinessForObjective(rows, "plano cartesiano")
    const b = readinessForObjective([...rows].reverse(), "plano cartesiano")
    expect(a.percent).toBe(b.percent)
    expect(a.label).toBe(b.label)
  })
})
