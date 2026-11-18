// test/adaptive/objective.test.ts
//
// O objetivo era recalculado da ÚLTIMA mensagem a cada turno, então "sim"
// virava o objetivo e a fase caía pra DESCOBERTA. Estes testes travam a
// regra nova: continuidade não define escopo, e escopo não regride.

import { describe, it, expect } from "vitest"
import { isContinuationMessage, resolveObjective } from "../../lib/adaptive/objective"
import { derivePhase } from "../../lib/adaptive/pedagogical-phase"

const VAGO = "me ajuda a estudar sobre minha prova do livro"
const ESPECIFICO = "sobre as figuras de linguagem presentes no livro"

describe("isContinuationMessage", () => {
  it("reconhece continuidade em PT, EN e ES", () => {
    for (const t of [
      "sim", "ok", "Ok, vamos começar", "vamos", "continua", "pode começar",
      "yes", "sure", "let's go", "continue", "next",
      "sí", "dale", "vale", "siguiente",
    ]) {
      expect(isContinuationMessage(t), t).toBe(true)
    }
  })

  it("NÃO trata objetivo real como continuidade", () => {
    for (const t of [
      VAGO,
      ESPECIFICO,
      "quero estudar plano cartesiano",
      "sim, mas quero focar em figuras de linguagem",
      "yes, but about the Cartesian plane",
    ]) {
      expect(isContinuationMessage(t), t).toBe(false)
    }
  })

  it("mensagem vazia conta como continuidade", () => {
    expect(isContinuationMessage("")).toBe(true)
    expect(isContinuationMessage(null)).toBe(false)
  })
})

describe("resolveObjective — o caso real de produção", () => {
  it("turno 1: objetivo vago vira o objetivo", () => {
    const r = resolveObjective({ stored: null, userTexts: [VAGO] })
    expect(r.objective).toBe(VAGO)
    expect(r.source).toBe("message")
  })

  it("turno 2: especificação PROMOVE o objetivo", () => {
    const r = resolveObjective({ stored: VAGO, userTexts: [VAGO, ESPECIFICO] })
    expect(r.objective).toBe(ESPECIFICO)
    expect(r.upgraded).toBe(true)
  })

  it("turno 3 ('sim'): objetivo NÃO regride", () => {
    const r = resolveObjective({
      stored: ESPECIFICO,
      userTexts: [VAGO, ESPECIFICO, "sim"],
    })
    expect(r.objective).toBe(ESPECIFICO)
  })

  it("turno 4 ('Ok, vamos começar'): objetivo NÃO regride", () => {
    const r = resolveObjective({
      stored: ESPECIFICO,
      userTexts: [VAGO, ESPECIFICO, "sim", "Ok, vamos começar"],
    })
    expect(r.objective).toBe(ESPECIFICO)
  })

  it("mesmo SEM objetivo gravado, continuidade não apaga o escopo", () => {
    // Importante: cobre o caso de a migration 033 não estar aplicada, quando
    // `stored` chega sempre nulo.
    const r = resolveObjective({
      stored: null,
      userTexts: [VAGO, ESPECIFICO, "sim", "Ok, vamos começar"],
    })
    expect(r.objective).toBe(ESPECIFICO)
  })

  it("a fase resultante é DIAGNÓSTICO nos turnos 2 a 4, nunca descoberta", () => {
    const turnos = [
      [VAGO, ESPECIFICO],
      [VAGO, ESPECIFICO, "sim"],
      [VAGO, ESPECIFICO, "sim", "Ok, vamos começar"],
    ]
    for (const userTexts of turnos) {
      const { objective } = resolveObjective({ stored: null, userTexts })
      const phase = derivePhase({ objective, matchedMastery: [] }).phase
      expect(phase, userTexts.join(" | ")).toBe("diagnostic")
    }
  })
})

describe("resolveObjective — troca de objetivo", () => {
  it("objetivo específico é FIXO na thread — resposta do aluno não o sequestra", () => {
    // Este é o caso que mais acontece: o aluno RESPONDE a questão. Se a
    // resposta virasse objetivo, a fase passaria a ser derivada de texto sem
    // sentido ("acho que é uma metáfora") a cada turno.
    for (const resposta of [
      "acho que é uma metáfora porque compara sem usar como",
      "errei essa",
      "agora quero estudar o narrador do livro",
    ]) {
      const r = resolveObjective({
        stored: ESPECIFICO,
        userTexts: [VAGO, ESPECIFICO, resposta],
      })
      expect(r.objective, resposta).toBe(ESPECIFICO)
    }
  })

  it("objetivo explícito do cliente ganha", () => {
    const r = resolveObjective({
      stored: VAGO,
      fromClient: "Plano Cartesiano",
      userTexts: [VAGO, "sim"],
    })
    expect(r.objective).toBe("Plano Cartesiano")
    expect(r.source).toBe("client")
  })

  it("cliente mandando continuidade é ignorado", () => {
    const r = resolveObjective({
      stored: ESPECIFICO,
      fromClient: "sim",
      userTexts: [ESPECIFICO, "sim"],
    })
    expect(r.objective).toBe(ESPECIFICO)
  })

  it("objetivo novo não herda evidência de tópico irrelevante", () => {
    // Objetivo novo = thread nova (botão "Novo objetivo"), então `stored`
    // chega nulo. Evidência de 'crase' não pode valer como prontidão de
    // 'plano cartesiano'.
    const { objective } = resolveObjective({
      stored: null,
      userTexts: ["quero estudar plano cartesiano"],
    })
    const decision = derivePhase({ objective, matchedMastery: [] })
    expect(decision.phase).toBe("diagnostic")
    expect(decision.evidenceCount).toBe(0)
  })
})

describe("anexo sem texto não vira objetivo", () => {
  it("o placeholder do cliente é tratado como continuidade", () => {
    // chat-interface.tsx manda "(arquivos anexados)" quando o aluno só anexa.
    expect(isContinuationMessage("(arquivos anexados)")).toBe(true)
  })

  it("anexar o livro sem escrever nada não define o escopo da sessão", () => {
    const r = resolveObjective({
      stored: ESPECIFICO,
      userTexts: [VAGO, ESPECIFICO, "(arquivos anexados)"],
    })
    expect(r.objective).toBe(ESPECIFICO)
  })
})

describe("prontidão: cobertura e consistência", () => {
  it("dominar parte do escopo não dá prontidão cheia", async () => {
    const { summarize } = await import("../../lib/adaptive/knowledge-state")
    const row = (t: string) => ({
      subject: "Português", topic: t, box: 5, times_seen: 6, times_correct: 6,
      last_seen: new Date().toISOString(), next_review: null,
    })
    const exigidas = ["metáfora", "anáfora", "hipérbole", "antítese"]
    const soUma = summarize([row("metáfora")], exigidas)
    const todas = summarize(exigidas.map(row), exigidas)
    expect(soUma.readiness).toBeLessThan(todas.readiness!)
    expect(todas.readiness).toBe(100)
  })

  it("sem escopo modelado, nada é penalizado por cobertura", async () => {
    const { summarize } = await import("../../lib/adaptive/knowledge-state")
    const r = summarize(
      [{ subject: "P", topic: "metáfora", box: 5, times_seen: 6, times_correct: 6,
         last_seen: new Date().toISOString(), next_review: null }],
      [],
    )
    expect(r.readiness).toBe(100)
  })

  it("uma única tentativa vale menos que evidência repetida", async () => {
    const { summarize } = await import("../../lib/adaptive/knowledge-state")
    const mk = (seen: number) => [{
      subject: "P", topic: "metáfora", box: 5, times_seen: seen, times_correct: seen,
      last_seen: new Date().toISOString(), next_review: null,
    }]
    expect(summarize(mk(1)).readiness!).toBeLessThan(summarize(mk(5)).readiness!)
  })

  it("sem evidência, prontidão é null — nunca 0", async () => {
    const { summarize } = await import("../../lib/adaptive/knowledge-state")
    expect(summarize([]).readiness).toBeNull()
  })
})
