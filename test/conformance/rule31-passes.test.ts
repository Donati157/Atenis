// REGRA 31 — as duas passagens de verificação, provadas peça por peça.
//
// Passagem 1 (rigor pedagógico e estado acumulado)
//   1a. gabarito exato — glifos parecidos (ン/ソ, シ/ツ) NÃO são igualados;
//   1b. prontidão publicada = prontidão do servidor (aritmética da evidência);
//   1c. auditorias ativas preservadas na gravação do estado;
//   1d. veredito do servidor manda no texto: elogio a resposta errada é
//       trocado ANTES de publicar, mesmo chegando um caractere por vez.
// Passagem 2 (integridade do componente interativo)
//   2a. exatamente UMA missão ativa, e ela é UI real (campo + botão), não texto;
//   2b. id, item e título do cartão são da missão NOVA — nunca resíduo da
//       anterior;
//   2c. controles ligados: botão desativado sem resposta; lousa com
//       Desfazer/Limpar/Enviar desativados sem traço; nenhum controle falso
//       em Markdown sai no texto.
//
// Cada verificação tem o caso que deve passar e o que deve ser barrado.
import { describe, it, expect } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PrePublishGuard, prePublishText, checkAuditPreservation } from "@/lib/skill/prepublish"
import { assignMission, missionFromPending, type Mission } from "@/lib/skill/mission"
import { reconcileSymbol, expectedSymbol } from "@/lib/adaptive/answer-eval"
import { summarize } from "@/lib/adaptive/knowledge-state"
import { threadStateSchema } from "@/lib/adaptive/thread-state"
import * as React from "react"

// Os componentes .tsx são transformados com o runtime clássico no Vitest
// (tsconfig do Next usa jsx "preserve"): React precisa estar no escopo global.
;(globalThis as { React?: unknown }).React = React
const { MissionCard } = await import("@/components/mission/mission-card")

const streamThrough = (g: PrePublishGuard, text: string) => {
  const deltas: string[] = []
  for (const ch of text) {
    const out = g.push(ch)
    if (out) deltas.push(out)
  }
  const tail = g.flush()
  if (tail) deltas.push(tail)
  return { deltas, text: deltas.join("") }
}

describe("Passagem 1a — gabarito exato, sem confundir glifos", () => {
  const key = (final: string) => ({ items: [{ requirements: [], solution: final, finalAnswer: final, notEnough: "" }] })
  const judged = (final: string, v: "correct" | "incorrect") => ({
    kind: "answered",
    finalAnswer: final,
    items: [{ verdict: v as string, errorType: null as unknown }],
  })
  for (const [k, look] of [["ン", "ソ"], ["シ", "ツ"]]) {
    it(`gabarito ${k}: juiz confunde e diz "certo" para ${look} ⇒ servidor barra; ${k} exato é acerto`, () => {
      expect(reconcileSymbol(judged(k, "correct"), look, key(k)).items[0].verdict).toBe("incorrect")
      expect(reconcileSymbol(judged(k, "incorrect"), k, key(k)).items[0].verdict).toBe("correct")
      expect(reconcileSymbol(judged(k, "correct"), `é ${k}`, key(k)).items[0].verdict).toBe("correct")
    })
  }
  it("sem gabarito cego que confirme o símbolo, o juiz decide (não penaliza por gabarito não confirmado)", () => {
    expect(reconcileSymbol(judged("ン", "correct"), "ソ", null).items[0].verdict).toBe("correct")
    expect(reconcileSymbol(judged("ン", "correct"), "ソ", key("ソ")).items[0].verdict).toBe("correct")
  })
  it("resposta latina/numérica ou frase longa: fora desta verificação", () => {
    expect(expectedSymbol("x = 5")).toBeNull()
    expect(expectedSymbol("metáfora")).toBeNull()
    expect(expectedSymbol("「ン」")).toBe("ン")
    expect(reconcileSymbol(judged("ン", "correct"), "答えはンです", key("ン")).items[0].verdict).toBe("correct")
  })
})

describe("Passagem 1b — prontidão publicada é a do servidor", () => {
  it("o número da prontidão vem da evidência (aritmética), não do texto", () => {
    const now = new Date().toISOString()
    const rows = [
      { subject: "M", topic: "a", box: 4, times_seen: 3, times_correct: 3, last_seen: now, next_review: null },
      { subject: "M", topic: "b", box: 1, times_seen: 3, times_correct: 0, last_seen: now, next_review: null },
    ]
    const k = summarize(rows as never, ["a", "b"])
    expect(k.readiness).not.toBeNull()
    const g = new PrePublishGuard(k.readiness)
    const r = streamThrough(g, "Sua prontidão agora: 97%.\n")
    expect(r.text).toContain(`${k.readiness}%`)
    expect(r.text).not.toContain("97%")
  })

  it("sem evidência, nenhuma porcentagem é publicada (nem parcial durante o streaming)", () => {
    const r = streamThrough(new PrePublishGuard(null), "Sua prontidão: 80%\n")
    expect(r.deltas.join("")).not.toMatch(/\d+\s?%/)
    expect(r.text).toMatch(/ainda não calculada/)
  })
})

describe("Passagem 1c — auditorias preservadas", () => {
  it("gravação que apagaria dificuldade/diretivas/contador de missões é reparada; gravação íntegra passa sem mudança", () => {
    const prev = threadStateSchema.parse({
      objective: "x",
      skills: ["a", "b"],
      difficulty: { "0": 3 },
      directives: ["mais exemplos visuais"],
      missionSeq: 3,
    })
    const bad = threadStateSchema.parse({ objective: "x", skills: ["b"], difficulty: {}, directives: [], missionSeq: 1 })
    const fixed = checkAuditPreservation(prev, bad)
    expect(fixed.violations.map((v) => v.field).sort()).toEqual(["difficulty", "directives", "missionSeq", "skills"])
    expect(fixed.state.skills.slice(0, 2)).toEqual(["a", "b"])
    expect(fixed.state.difficulty).toMatchObject({ "0": 3 })
    expect(fixed.state.directives).toContain("mais exemplos visuais")
    expect(fixed.state.missionSeq).toBe(3)
    const ok = checkAuditPreservation(prev, { ...prev, missionSeq: 4 })
    expect(ok.violations).toEqual([])
  })
})

describe("Passagem 1d — veredito do servidor manda no texto publicado", () => {
  const errou = [{ verdict: "incorrect" as const }]
  for (const opening of ["Correto! Muito bem.", "**Exato!** ", "Isso mesmo, ", "Você acertou! ", "That's right! "]) {
    it(`"${opening.trim()}" com veredito errado: nenhum delta publica o elogio`, () => {
      const g = new PrePublishGuard(null, { verdicts: errou, language: "pt" })
      const r = streamThrough(g, `${opening}Na verdade, dividir por 3 dá x = 5.\n\nSua vez: quanto vale x em 2x = 10?`)
      const praise = opening.replace(/[*!,.\s]+$/g, "").replace(/^\*+/, "")
      expect(r.text.includes(praise)).toBe(false)
      expect(r.text).toMatch(/Uma correção minha/)
      expect(r.text).toContain("dividir por 3")
      expect(g.decisions.map((d) => d.kind)).toContain("wrong_praise_replaced")
    })
  }

  it("controles: veredito certo, ou parcial, ou abertura neutra — nada muda", () => {
    const t = "Correto! Dividir por 3 dá x = 5.\n"
    expect(prePublishText(t, null, { verdicts: [{ verdict: "correct" }] }).text).toBe(t)
    expect(prePublishText(t, null, { verdicts: [{ verdict: "partial" }] }).text).toBe(t)
    const neutral = "Não é bem isso: dividir por 3 dá x = 5.\n"
    expect(prePublishText(neutral, null, { verdicts: errou }).text).toBe(neutral)
    // "Certamente" não é elogio.
    const cert = "Certamente dá pra confundir. Veja.\n"
    expect(prePublishText(cert, null, { verdicts: errou }).text).toBe(cert)
  })
})

// ─── PASSAGEM 2 ───────────────────────────────────────────────────────────

const render = (mission: Mission, disabled = false) =>
  renderToStaticMarkup(
    createElement(MissionCard, { mission, disabled, onSubmitText: () => undefined, onSubmitDrawing: () => undefined }),
  )

describe("Passagem 2a/2b — uma missão ativa, real, e da pergunta NOVA", () => {
  it("pergunta nova ⇒ id novo; o cartão leva o id e o item da nova, nada da anterior", () => {
    const prevQ = "Resolva: 2x + 1 = 9. Quanto vale x?"
    const nextQ = "Resolva: 7y - 4 = 24. Quanto vale y?"
    const a = assignMission(null, { question: prevQ, skill: "s", skillIndex: 0, kind: "exercise", priorAnswer: null, answerKeySealed: null, missionId: null }, 0)
    const b = assignMission(a.pending, { question: nextQ, skill: "s", skillIndex: 0, kind: "exercise", priorAnswer: null, answerKeySealed: null, missionId: null }, a.seq)
    expect(b.pending!.missionId).not.toBe(a.pending!.missionId)
    expect(b.seq).toBe(a.seq + 1)
    const html = render(missionFromPending(b.pending, "pt")!)
    // exatamente uma missão renderizada
    expect(html.match(/data-testid="mission-card"/g)?.length).toBe(1)
    expect(html).toContain(`data-mission-id="${b.pending!.missionId}"`)
    expect(html).toContain("7y - 4 = 24")
    expect(html).not.toContain("2x + 1 = 9")
    expect(html).not.toContain(a.pending!.missionId!)
    expect(html).toMatch(/Missão 2 —/)
  })

  it("a mesma pergunta repetida mantém o id (o cartão aberto continua válido)", () => {
    const q = "Resolva: 3x = 15. Quanto vale x?"
    const a = assignMission(null, { question: q, skill: "", skillIndex: null, kind: "exercise", priorAnswer: null, answerKeySealed: null, missionId: null }, 4)
    const b = assignMission(a.pending, { ...a.pending!, missionId: null }, a.seq)
    expect(b.pending!.missionId).toBe(a.pending!.missionId)
    expect(b.seq).toBe(a.seq)
  })
})

describe("Passagem 2c — controles ligados antes de publicar", () => {
  const leitura: Mission = {
    id: "8.12345678",
    seq: 8,
    title: "Missão 8 — Exercício — skill",
    kind: "resposta",
    question: "Quanto vale x?",
    item: "3x + 5 = 20",
    instruction: "Escreva só o valor.",
    inputLabel: "Sua resposta",
    placeholder: "Digite aqui",
  }
  it("leitura/resposta: campo real + botão de envio, desativado sem resposta", () => {
    const html = render(leitura)
    expect(html).toMatch(/<input[^>]*data-testid="mission-input"/)
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*data-testid="mission-send"[^>]*disabled=""/)
  })

  it("escrita: lousa com Desfazer, Limpar e Enviar — todos desativados sem traço", () => {
    const html = render({ ...leitura, id: "9.deadbeef", kind: "escrita", item: "ソ" })
    expect(html).toMatch(/<canvas[^>]*data-testid="mission-board"/)
    const buttons = html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? []
    const labels = buttons.map((b) => b.replace(/<[^>]+>/g, "").trim())
    for (const l of ["Desfazer", "Limpar", "Enviar"]) {
      const b = buttons[labels.findIndex((x) => x.includes(l))]
      expect(b, `botão ${l}`).toBeDefined()
      expect(b).toMatch(/disabled=""/)
    }
    expect(html).not.toMatch(/data-testid="mission-input"/)
  })

  it("controle falso em Markdown não é publicado; texto comum passa", () => {
    const fake = "Explicação.\n\n**Sua resposta:** ____________\n[ Enviar resposta ]\n"
    const r = prePublishText(fake, null)
    expect(r.text).not.toMatch(/____|\[ Enviar/)
    expect(r.decisions.filter((d) => d.kind === "fake_control_removed").length).toBe(2)
    expect(prePublishText("A resposta certa é x = 5.\n", null).text).toBe("A resposta certa é x = 5.\n")
  })
})
