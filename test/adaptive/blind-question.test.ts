// PERGUNTA CEGA — pergunta ancorada num trecho não nomeia o conceito.
//
// Medido no livro real: "Identifique a hipérbole no trecho 'O corpo pede e
// pune'" — o trecho é personificação. A pergunta entregava a resposta e
// afirmava a figura errada; o aluno era corrigido como errado por seguir a
// pergunta, e ouvia "Exato, você acertou!" quando repetia a premissa falsa.
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { blindAnchoredQuestion, containsDefinition, DIAGNOSTIC_QUESTION_TYPES, fallbackDiagnosticBody, namesTargetConcept } from "@/lib/adaptive/diagnostic"

const CONCEITOS = ["metáfora", "personificação", "hipérbole", "ironia", "eufemismo"]

describe("namesTargetConcept", () => {
  it("pega pergunta que diz qual figura procurar", () => {
    for (const q of [
      "Identifique a hipérbole no trecho acima.",
      "No trecho, identifique uma metáfora e explique seu sentido.",
      "Encontre a personificação no trecho e justifique.",
      "Como a ironia presente no trecho afeta a leitura?",
      "Explique a metáfora usada neste trecho.",
    ]) {
      expect(namesTargetConcept(q, CONCEITOS), q).toBe(true)
    }
  })

  it("deixa passar pergunta cega (reconhecimento de verdade)", () => {
    for (const q of [
      "Que figura de linguagem aparece no trecho acima? Justifique.",
      "Qual recurso expressivo a autora usa aqui e que efeito ele produz?",
      "No trecho acima, o que torna a descrição tão intensa? Explique.",
    ]) {
      expect(namesTargetConcept(q, CONCEITOS), q).toBe(false)
    }
  })

  it("ignora acento e maiúscula", () => {
    expect(namesTargetConcept("IDENTIFIQUE A PERSONIFICACAO no trecho", CONCEITOS)).toBe(true)
  })

  it("sem lista de conceitos, nada é barrado", () => {
    expect(namesTargetConcept("Identifique a metáfora.", [])).toBe(false)
  })
})

// Casos REAIS da auditoria do livro (dez/2026, juiz externo gpt-4o). A regra
// estreita ("identifique a X") deixou passar estes; com o trecho em mãos, o
// servidor aplica a regra larga.
describe("namesTargetConcept — regra larga com o trecho (auditoria real)", () => {
  const CONC = ["Metáfora", "Comparação (símile)", "Personificação ou prosopopeia", "Hipérbole", "Paradoxo", "Figuras de linguagem"]
  const T_PREGUICA = "O hábito de Samuel, ao despertar, era mover-se com preguiça até o topo da cabeça, onde a Voz cantava."
  const T_PES = "Ele não tinha mais sapatos e seus pés, àquela altura, já eram outra coisa: um par de bichos disformes."
  const T_PERNAS = "As pernas, gêmeos paradoxos: quanto mais magras, mais fortes."

  it("pega o conceito citado fora do padrão 'identifique a X'", () => {
    expect(namesTargetConcept(`No trecho "${T_PREGUICA}", que efeito a hipérbole provoca na narrativa?`, CONC, T_PREGUICA)).toBe(true)
    expect(namesTargetConcept(`No trecho: "${T_PES}", que recurso de linguagem caracteriza a comparação e quais elementos justificam essa escolha?`, CONC, T_PES)).toBe(true)
    expect(namesTargetConcept("No trecho acima, há uma comparação que sugere uma transformação dos pés do personagem. Identifique qual recurso aparece.", CONC, T_PES)).toBe(true)
    expect(namesTargetConcept("Que metáforas aparecem no trecho acima?", CONC, T_PES)).toBe(true)
  })

  it("nome alternativo entre parênteses também conta", () => {
    expect(namesTargetConcept("Explique o símile do trecho acima.", CONC, T_PES)).toBe(true)
    expect(namesTargetConcept("Que prosopopeia aparece aqui?", CONC, T_PES)).toBe(true)
  })

  it("palavra que é do PRÓPRIO trecho não é nomear ('gêmeos paradoxos')", () => {
    expect(namesTargetConcept(`No trecho "${T_PERNAS}", que figura de linguagem aparece e como você a justifica?`, CONC, T_PERNAS)).toBe(false)
    expect(namesTargetConcept("No trecho acima, que recurso expressivo aparece nas pernas descritas como gêmeos paradoxos?", CONC, T_PERNAS)).toBe(false)
  })

  it("a CATEGORIA não é conceito: 'que figura de linguagem aparece?' passa", () => {
    expect(namesTargetConcept(`No trecho "${T_PREGUICA}", que figura de linguagem aparece e por quê?`, CONC, T_PREGUICA)).toBe(false)
  })

  it("sem trecho (pergunta não ancorada), vale só a regra estreita", () => {
    expect(namesTargetConcept("Qual a diferença entre metáfora e comparação?", CONC)).toBe(false)
  })

  it("vocabulário geral fica fora da regra larga", () => {
    // 'narrativa' é vocabulário do material, não a resposta da questão.
    expect(namesTargetConcept("Que efeito esse recurso provoca na narrativa?", [...CONC, "narrativa"], T_PREGUICA, CONC)).toBe(false)
  })
})


describe("blindAnchoredQuestion — o enunciado de reserva do servidor é cego", () => {
  const CONC = ["Metáfora", "Comparação (símile)", "Personificação", "Hipérbole", "Paradoxo"]
  it("em todo tipo e idioma: não nomeia conceito, não define, não cita", () => {
    for (const lang of ["pt", "en", "es", null]) {
      for (const t of DIAGNOSTIC_QUESTION_TYPES) {
        const q = blindAnchoredQuestion(lang, t)
        expect(namesTargetConcept(q, CONC, "As pernas, gêmeos paradoxos: quanto mais magras, mais fortes."), q).toBe(false)
        expect(containsDefinition(q), q).toBe(false)
        expect(q).not.toMatch(/["“«]/)
        expect(q).toMatch(/\?/)
      }
    }
  })

  it("o chat usa o enunciado do servidor (mantendo o trecho) em vez da pergunta aberta", () => {
    const route = readFileSync(join(import.meta.dirname, "..", "..", "app/api/chat/route.ts"), "utf8")
    const i = route.indexOf("pergunta diagnóstica nomeava o conceito duas vezes")
    expect(i).toBeGreaterThan(-1)
    expect(route.slice(i, i + 600)).toMatch(/blindAnchoredQuestion/)
    expect(route.slice(i, i + 600)).not.toMatch(/ok: false/)
  })
})

describe("perguntas de reserva do servidor — gramaticais com habilidade VERBAL", () => {
  // Caso real (cenário de simulado): "Tenta aplicar converter porcentagens em
  // frações e decimais num caso concreto… Pode ser um palpite." — agramatical
  // e sem pergunta no fim.
  it("toda variação termina em pergunta e não cola verbo com verbo", () => {
    for (const lang of ["pt", "en", "es", null]) {
      for (const t of DIAGNOSTIC_QUESTION_TYPES) {
        const q = fallbackDiagnosticBody("converter porcentagens em frações e decimais", lang, t)
        expect(q.trim(), q).toMatch(/\?$/)
        expect(q, q).not.toMatch(/aplicar converter|applying converter/i)
        expect(q, q).toContain("converter porcentagens")
      }
    }
  })
})
