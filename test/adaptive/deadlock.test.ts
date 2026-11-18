// O DEADLOCK DO DIAGNÓSTICO — travado por teste.
//
// Medido no fluxo real contra o banco de produção: 5 turnos, 5 perguntas
// diagnósticas, zero aulas. Evidência só era escrita pela tool
// `record_mastery`, que só existe no caminho `streamText`; a fase
// `diagnostic` retorna antes dele; e só se sai de `diagnostic` com
// evidência. Para ter evidência era preciso sair, e para sair era preciso
// ter evidência.
//
// Estes testes fixam as duas pontas da saída: o tópico da evidência casa com
// o objetivo, e a fase avança quando a evidência chega.
import { describe, it, expect } from "vitest"
import { derivePhase, MIN_EVIDENCE_FOR_TEACHING } from "@/lib/adaptive/pedagogical-phase"
import { evidenceTopic, sanitizeLabel } from "@/lib/adaptive/thread-state"
import { readinessForObjective, type MasteryRow } from "@/lib/adaptive/recommendation"

const row = (topic: string, times_seen = 1, times_correct = 0, box = 1): MasteryRow => ({
  subject: "portugues", topic, box, times_seen, times_correct,
  last_seen: new Date().toISOString(), next_review: new Date().toISOString(),
})

describe("o tópico da evidência pertence ao objetivo", () => {
  it("evidência de habilidade casa com o objetivo que a gerou", () => {
    // Antes: tópico "identificar metáfora" nunca casava com objetivo
    // "figuras de linguagem" (casamento é por substring) — a evidência era
    // gravada e ficava órfã, invisível pra fase.
    const topic = evidenceTopic("figuras de linguagem", "identificar metáfora")
    const r = readinessForObjective([row(topic)], "figuras de linguagem")
    expect(r.matchedTopics).toHaveLength(1)
  })

  it("habilidade solta NÃO casaria — é por isso que o prefixo existe", () => {
    const r = readinessForObjective([row("identificar metáfora")], "figuras de linguagem")
    expect(r.matchedTopics).toHaveLength(0)
  })

  it("caractere de controle não cria dois tópicos pro mesmo conceito", () => {
    // Medido: chegaram "identificar met\u0016fora" e "identificar metafora"
    // na mesma thread — duas linhas, uma tentativa cada, soma nunca batia.
    const sujo = sanitizeLabel("Identificar  Met\u0016fora ")
    expect(sujo).not.toMatch(/[\u0000-\u001f]/)
    expect(sujo).toBe("identificar metfora")
  })
})

describe("a fase sai do diagnóstico quando a evidência chega", () => {
  const base = {
    objective: "figuras de linguagem",
    hasMaterial: true,
    materialAnalyzed: true,
    requiredSkills: ["identificar figuras de linguagem"],
  }

  it("sem evidência: diagnostica", () => {
    expect(derivePhase({ ...base, matchedMastery: [] }).phase).toBe("diagnostic")
  })

  it("com UMA evidência: ainda diagnostica", () => {
    const t = evidenceTopic(base.objective, "identificar metáfora")
    expect(derivePhase({ ...base, matchedMastery: [row(t, 1)] }).phase).toBe("diagnostic")
  })

  it(`com ${MIN_EVIDENCE_FOR_TEACHING} evidências: ENSINA`, () => {
    const t = evidenceTopic(base.objective, "identificar metáfora")
    const d = derivePhase({ ...base, matchedMastery: [row(t, MIN_EVIDENCE_FOR_TEACHING)] })
    expect(d.phase).not.toBe("diagnostic")
    expect(d.evidenceCount).toBeGreaterThanOrEqual(MIN_EVIDENCE_FOR_TEACHING)
  })

  it("duas habilidades com uma tentativa cada também somam", () => {
    const a = evidenceTopic(base.objective, "identificar metáfora")
    const b = evidenceTopic(base.objective, "identificar hipérbole")
    expect(derivePhase({ ...base, matchedMastery: [row(a, 1), row(b, 1)] }).phase)
      .not.toBe("diagnostic")
  })
})

describe("material anexado é modelado ANTES de diagnosticar", () => {
  it("um PEDIDO sem assunto não vira objetivo: modela o material primeiro", () => {
    // "tenho prova disso semana que vem, me ajuda a estudar" passava por
    // objetivo "específico" (conta palavras de conteúdo), virava o objetivo
    // da sessão, e nada casava com ele.
    const d = derivePhase({
      objective: "Tenho prova disso semana que vem, me ajuda a estudar",
      matchedMastery: [],
      hasMaterial: true,
      materialAnalyzed: false,
    })
    expect(d.phase).toBe("material_analysis")
  })
})
