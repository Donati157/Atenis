// test/adaptive/evidence.test.ts
//
// lib/adaptive/evidence.ts é o ponto ÚNICO de escrita do modelo do aluno.
// Se ele recontar um replay, a caixa Leitner anda duas vezes e a
// recomendação (e o plano, e a visão do professor) saem erradas.

import { describe, it, expect, vi, beforeEach } from "vitest"

// ---- mock do client de service role ----
interface InsertedRow {
  user_id: string
  subject: string
  topic: string
  correct: boolean | null
  score: number | null
  metadata: Record<string, unknown>
}

const learningEvents: InsertedRow[] = []
const masteryRows = new Map<string, { box: number; times_seen: number; times_correct: number; next_review: string }>()
let insertShouldConflict = false
let serviceAvailable = true

function key(u: string, s: string, t: string) {
  return `${u}::${s}::${t}`
}

const fakeClient = {
  from(table: string) {
    if (table === "learning_events") {
      return {
        insert: async (row: InsertedRow) => {
          const ek = row.metadata?.evidence_key as string | undefined
          const dup =
            insertShouldConflict ||
            (ek !== undefined &&
              learningEvents.some((e) => e.metadata?.evidence_key === ek))
          if (dup) return { error: { code: "23505", message: "duplicate key" } }
          learningEvents.push(row)
          return { error: null }
        },
      }
    }
    // topic_mastery
    return {
      select: () => ({
        eq: (_c1: string, v1: string) => ({
          eq: (_c2: string, v2: string) => ({
            eq: (_c3: string, v3: string) => ({
              maybeSingle: async () => ({
                data: masteryRows.get(key(v1, v2, v3)) ?? null,
              }),
            }),
          }),
        }),
      }),
      upsert: async (row: {
        user_id: string
        subject: string
        topic: string
        box: number
        times_seen: number
        times_correct: number
        next_review: string
      }) => {
        masteryRows.set(key(row.user_id, row.subject, row.topic), {
          box: row.box,
          times_seen: row.times_seen,
          times_correct: row.times_correct,
          next_review: row.next_review,
        })
        return { error: null }
      },
    }
  },
}

vi.mock("@/lib/supabase/service", () => ({
  getServiceClient: () => (serviceAvailable ? fakeClient : null),
}))

const { recordEvidence } = await import("../../lib/adaptive/evidence")

const BASE = {
  userId: "aluno-A",
  subject: "Matemática",
  topic: "frações",
  confidence: 1,
  source: "study-session" as const,
}

beforeEach(() => {
  learningEvents.length = 0
  masteryRows.clear()
  insertShouldConflict = false
  serviceAvailable = true
})

describe("recordEvidence", () => {
  it("evidência válida persiste e move a caixa Leitner", async () => {
    const r = await recordEvidence({ ...BASE, correct: true, evidenceKey: "k1" })
    expect(r.ok).toBe(true)
    expect(r.recorded).toBe(true)
    expect(learningEvents).toHaveLength(1)
    expect(learningEvents[0].correct).toBe(true)
    // Primeira tentativa correta: caixa 1 → 2
    expect(r.box).toBe(2)
    expect(masteryRows.size).toBe(1)
  })

  it("erro derruba a caixa para 1 (Leitner)", async () => {
    await recordEvidence({ ...BASE, correct: true, evidenceKey: "k1" })
    await recordEvidence({ ...BASE, correct: true, evidenceKey: "k2" })
    const r = await recordEvidence({ ...BASE, correct: false, evidenceKey: "k3" })
    expect(r.box).toBe(1)
  })

  it("replay da MESMA evidência não reconta nem move a caixa", async () => {
    const first = await recordEvidence({ ...BASE, correct: true, evidenceKey: "mesma" })
    expect(first.recorded).toBe(true)
    expect(first.box).toBe(2)

    const replay = await recordEvidence({ ...BASE, correct: true, evidenceKey: "mesma" })
    expect(replay.ok).toBe(true)
    expect(replay.recorded).toBe(false)
    // Só um evento, e a caixa continua onde estava.
    expect(learningEvents).toHaveLength(1)
    expect(replay.box).toBe(2)
    expect(masteryRows.get(key("aluno-A", "Matemática", "frações"))?.box).toBe(2)
  })

  it("é determinístico: mesma sequência produz o mesmo estado", async () => {
    const seq = [true, false, true, true]
    for (const [i, c] of seq.entries()) {
      await recordEvidence({ ...BASE, correct: c, evidenceKey: `a${i}` })
    }
    const boxA = masteryRows.get(key("aluno-A", "Matemática", "frações"))?.box

    masteryRows.clear()
    learningEvents.length = 0
    for (const [i, c] of seq.entries()) {
      await recordEvidence({ ...BASE, correct: c, evidenceKey: `b${i}` })
    }
    const boxB = masteryRows.get(key("aluno-A", "Matemática", "frações"))?.box
    expect(boxA).toBe(boxB)
  })

  it("evidência de um aluno não toca o modelo de outro", async () => {
    await recordEvidence({ ...BASE, userId: "aluno-A", correct: true, evidenceKey: "a" })
    await recordEvidence({ ...BASE, userId: "aluno-B", correct: false, evidenceKey: "b" })
    expect(masteryRows.get(key("aluno-A", "Matemática", "frações"))?.box).toBe(2)
    expect(masteryRows.get(key("aluno-B", "Matemática", "frações"))?.box).toBe(1)
    expect(masteryRows.size).toBe(2)
  })

  it("exige subject e topic — não grava evidência sem alvo", async () => {
    const r = await recordEvidence({ ...BASE, topic: "   ", correct: true, evidenceKey: "x" })
    expect(r.ok).toBe(false)
    expect(learningEvents).toHaveLength(0)
    expect(masteryRows.size).toBe(0)
  })

  it("service role ausente falha limpo, sem corromper nada", async () => {
    serviceAvailable = false
    const r = await recordEvidence({ ...BASE, correct: true, evidenceKey: "x" })
    expect(r.ok).toBe(false)
    expect(r.error).toBe("service_role_not_configured")
    expect(masteryRows.size).toBe(0)
  })

  it("falha ao gravar evidência não move a caixa", async () => {
    insertShouldConflict = true
    const before = masteryRows.size
    const r = await recordEvidence({ ...BASE, correct: true, evidenceKey: "novo" })
    // Conflito é tratado como replay: não reconta.
    expect(r.recorded).toBe(false)
    expect(masteryRows.size).toBe(before)
  })

  it("registra a origem e a confiança na metadata, pra auditoria", async () => {
    await recordEvidence({
      ...BASE,
      correct: true,
      evidenceKey: "k",
      source: "chat",
      confidence: 0.7,
      threadId: "t1",
    })
    const meta = learningEvents[0].metadata
    expect(meta.source).toBe("chat")
    expect(meta.confidence).toBe(0.7)
    expect(meta.thread_id).toBe("t1")
    expect(meta.evidence_key).toBe("k")
  })
})
