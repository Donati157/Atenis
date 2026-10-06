// test/adaptive/pedagogical-phase.test.ts
//
// Regressões do P0 pedagógico observado em teste manual real:
//
// O aluno anexou um PDF, refinou o objetivo para "figuras de linguagem
// presentes no livro" — escopo suficiente — e o Atenis, com ZERO evidência,
// pulou o diagnóstico, listou seis figuras de linguagem e terminou com
// "quer continuar?". Nunca avaliou, nunca passou exercício.
//
// A causa era estrutural: nada no servidor derivava a fase, então o modelo
// escolhia. Estes testes travam a máquina de estados.

import { describe, it, expect } from "vitest"
import {
  derivePhase,
  isObjectiveSpecific,
  phaseInstructionPrompt,
  MIN_EVIDENCE_FOR_TEACHING,
} from "../../lib/adaptive/pedagogical-phase"
import type { MasteryRow } from "../../lib/adaptive/recommendation"

function m(topic: string, box: number, timesSeen = 4): MasteryRow {
  return {
    subject: "Português",
    topic,
    box,
    times_seen: timesSeen,
    times_correct: Math.max(0, box - 1),
    last_seen: "2026-09-20T00:00:00Z",
    next_review: "2026-12-01T00:00:00Z",
  }
}

describe("isObjectiveSpecific", () => {
  it("nome de disciplina sozinho é amplo demais", () => {
    expect(isObjectiveSpecific("matemática")).toBe(false)
    expect(isObjectiveSpecific("prova de matemática")).toBe(false)
    expect(isObjectiveSpecific("tenho uma prova de português")).toBe(false)
    expect(isObjectiveSpecific("me ajuda a estudar pra prova")).toBe(false)
  })

  it("conteúdo nomeado é específico", () => {
    expect(isObjectiveSpecific("plano cartesiano")).toBe(true)
    expect(isObjectiveSpecific("tenho uma prova sobre Plano Cartesiano")).toBe(true)
    expect(isObjectiveSpecific("figuras de linguagem presentes no livro")).toBe(true)
    expect(isObjectiveSpecific("Revolução Francesa")).toBe(true)
    expect(isObjectiveSpecific("fotossíntese")).toBe(true)
  })

  it("objetivo ausente é amplo", () => {
    expect(isObjectiveSpecific(null)).toBe(false)
    expect(isObjectiveSpecific("")).toBe(false)
  })

  it("funciona em inglês", () => {
    expect(isObjectiveSpecific("Help me study for my math test")).toBe(false)
    expect(isObjectiveSpecific("Help me study for my Cartesian plane test")).toBe(true)
  })
})

// ───── REGRESSÃO #1: objetivo específico + sem evidência → DIAGNÓSTICO ─────
describe("regressão #1 — não pular diagnóstico", () => {
  it("objetivo específico com ZERO evidência vira diagnostic, não aula", () => {
    const d = derivePhase({
      objective: "figuras de linguagem presentes no livro",
      matchedMastery: [],
      evidenceCount: 0,
    })
    expect(d.phase).toBe("diagnostic")
  })

  it("a instrução de diagnóstico PROÍBE explicar antes de avaliar", () => {
    const p = phaseInstructionPrompt(
      derivePhase({
        objective: "figuras de linguagem presentes no livro",
        matchedMastery: [],
        evidenceCount: 0,
      }),
    )
    expect(p).toMatch(/PROIBIDO/i)
    expect(p).toMatch(/contamina a medição/i)
    expect(p).toMatch(/UMA.*quest(ã|a)o avaliativa/i)
    // não pode mandar dar panorama/resumo
    expect(p).toMatch(/listar ou definir/i)
    expect(p).toMatch(/Dar aula, panorama/i)
  })

  it("objetivo amplo vira discovery e proíbe ensinar", () => {
    const d = derivePhase({
      objective: "prova de matemática",
      matchedMastery: [],
      evidenceCount: 0,
    })
    expect(d.phase).toBe("discovery")
    const p = phaseInstructionPrompt(d)
    expect(p).toMatch(/UMA.*pergunta curta/i)
    expect(p).toMatch(/N(Ã|A)O.*comece a ensinar/i)
  })

  it("evidência abaixo do mínimo ainda é diagnóstico", () => {
    const d = derivePhase({
      objective: "plano cartesiano",
      matchedMastery: [m("plano cartesiano", 3, MIN_EVIDENCE_FOR_TEACHING - 1)],
    })
    expect(d.phase).toBe("diagnostic")
  })
})

// ───── REGRESSÃO #2: erro → ensino direcionado + PRÁTICA ─────
describe("regressão #2 — ensino sempre puxa exercício", () => {
  it("lacuna detectada vira teach_practice", () => {
    const d = derivePhase({
      objective: "figuras de linguagem",
      matchedMastery: [m("personificação", 1), m("metáfora", 4)],
      evidenceCount: 3,
    })
    expect(d.phase).toBe("teach_practice")
    expect(d.gaps.map((g) => g.topic)).toEqual(["personificação"])
  })

  it("a instrução exige exercício e PROÍBE terminar com 'quer continuar?'", () => {
    const p = phaseInstructionPrompt(
      derivePhase({
        objective: "figuras de linguagem",
        matchedMastery: [m("personificação", 1)],
        evidenceCount: 3,
      }),
    )
    expect(p).toMatch(/UM exerc(í|i)cio/i)
    expect(p).toMatch(/quer continuar/i)
    expect(p).toMatch(/PROIBIDO/i)
    expect(p).toMatch(/Ensino sem pr(á|a)tica n(ã|a)o gera evid(ê|e)ncia/i)
  })

  it("ensina só a lacuna, nomeando-a", () => {
    const p = phaseInstructionPrompt(
      derivePhase({
        objective: "figuras de linguagem",
        matchedMastery: [m("personificação", 2)],
        evidenceCount: 4,
      }),
    )
    expect(p).toContain("personificação")
    expect(p).toMatch(/s(ó|o) essa lacuna/i)
  })
})

// ───── REGRESSÃO #3: acerto → nova evidência → próxima habilidade ─────
describe("regressão #3 — avança sem repetir eternamente", () => {
  it("sem lacuna e domínio médio vira assess (oferece simulado)", () => {
    const d = derivePhase({
      objective: "plano cartesiano",
      matchedMastery: [m("plano cartesiano", 3)],
      evidenceCount: 5,
    })
    expect(d.phase).toBe("assess")
    expect(phaseInstructionPrompt(d)).toMatch(/quer testar[\s\S]*pronto/i)
  })

  it("domínio >= 90% vira SIMULADO, não 'pronto'", () => {
    // Mudança de semântica vinda da especificação pedagógica: a prontidão
    // alta é o GATILHO do simulado, não o fim da jornada. Declarar "pronto"
    // sem nunca ter aplicado uma prova é justamente o que o método evita.
    const d = derivePhase({
      objective: "plano cartesiano",
      matchedMastery: [m("plano cartesiano", 5)],
      evidenceCount: 8,
    })
    expect(d.phase).toBe("simulation")
    expect(phaseInstructionPrompt(d)).toMatch(/estilo do material/i)
  })

  it("domínio entre 75% e 90% vira ready e proíbe inventar trabalho extra", () => {
    const d = derivePhase({
      objective: "plano cartesiano",
      matchedMastery: [m("plano cartesiano", 4)],
      evidenceCount: 8,
    })
    expect(d.phase).toBe("ready")
    expect(phaseInstructionPrompt(d)).toMatch(/N(Ã|A)O.*invente trabalho extra/i)
  })

  it("simulado não reinicia o método quando o aluno erra", () => {
    const p = phaseInstructionPrompt(
      derivePhase({
        objective: "plano cartesiano",
        matchedMastery: [m("plano cartesiano", 3)],
        evidenceCount: 5,
      }),
    )
    expect(p).toMatch(/n(ã|a)o reinicia nada/i)
  })
})

// ───── REGRESSÃO #7: continuidade não reinicia ─────
describe("regressão #7 — continuidade", () => {
  it("com evidência acumulada NÃO volta pra diagnostic", () => {
    const withEvidence = derivePhase({
      objective: "plano cartesiano",
      matchedMastery: [m("plano cartesiano", 2, 6)],
      evidenceCount: 6,
    })
    expect(withEvidence.phase).not.toBe("diagnostic")
    expect(withEvidence.phase).not.toBe("discovery")
    expect(withEvidence.phase).toBe("teach_practice")
  })

  it("é determinístico: mesma evidência, mesma fase", () => {
    const args = {
      objective: "plano cartesiano",
      matchedMastery: [m("a", 1), m("b", 4)],
      evidenceCount: 5,
    }
    const a = derivePhase(args)
    const b = derivePhase({ ...args, matchedMastery: [m("b", 4), m("a", 1)] })
    expect(a.phase).toBe(b.phase)
  })
})

// ───── REGRESSÃO #23: objetivo novo exige diagnóstico novo ─────
describe("regressão — objetivo novo não herda mastery irrelevante", () => {
  it("mudar de Plano Cartesiano para Revolução Francesa volta a diagnostic", () => {
    // matchedMastery vem vazio porque o casamento objetivo↔tópico não bate
    const d = derivePhase({
      objective: "Revolução Francesa",
      matchedMastery: [],
      evidenceCount: 0,
    })
    expect(d.phase).toBe("diagnostic")
  })
})

// ───── A fase nunca vaza pro aluno ─────
describe("a fase é raciocínio interno", () => {
  it("toda instrução manda não expor fase, contador nem porcentagem", () => {
    const objectives: Array<Parameters<typeof derivePhase>[0]> = [
      { objective: null, matchedMastery: [], evidenceCount: 0 },
      { objective: "plano cartesiano", matchedMastery: [], evidenceCount: 0 },
      { objective: "plano cartesiano", matchedMastery: [m("x", 1)], evidenceCount: 3 },
      { objective: "plano cartesiano", matchedMastery: [m("x", 3)], evidenceCount: 5 },
      { objective: "plano cartesiano", matchedMastery: [m("x", 5)], evidenceCount: 9 },
    ]
    for (const args of objectives) {
      const p = phaseInstructionPrompt(derivePhase(args))
      expect(p).toMatch(/Nunca mencione o nome da fase/i)
      expect(p).toMatch(/soar natural/i)
    }
  })

  it("cobre as nove fases da máquina de estados", () => {
    const m5 = [m("a", 5), m("b", 5), m("c", 5)]
    const m3 = [m("a", 3), m("b", 3), m("c", 3)]
    const phases = new Set(
      [
        derivePhase({ objective: null, matchedMastery: [], evidenceCount: 0 }),
        // Objetivo ainda vago + material não modelado → modelar o escopo.
        // Com objetivo JÁ específico, o diagnóstico ganha (ver comentário em
        // derivePhase: segurar o diagnóstico criava corrida com a análise).
        derivePhase({
          objective: "minha prova do livro",
          matchedMastery: [],
          hasMaterial: true,
          materialAnalyzed: false,
        }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: [], evidenceCount: 0 }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: [m("x", 1)], evidenceCount: 3 }),
        derivePhase({
          objective: "plano cartesiano",
          matchedMastery: [m("x", 3)],
          studentConfused: true,
        }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: [m("x", 3)], evidenceCount: 5 }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: m3, evidenceCount: 9 }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: [m("x", 4)], evidenceCount: 9 }),
        derivePhase({ objective: "plano cartesiano", matchedMastery: m5, evidenceCount: 12 }),
      ].map((d) => d.phase),
    )
    expect(phases).toEqual(
      new Set([
        "discovery",
        "material_analysis",
        "diagnostic",
        "teach_practice",
        "remediation",
        "assess",
        "integration",
        "ready",
        "simulation",
      ]),
    )
  })
})
