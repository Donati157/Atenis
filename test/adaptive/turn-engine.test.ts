// O MOTOR DE TURNO — decisões determinísticas do servidor.
//
// Cada bloco trava um princípio da skill que, antes, ou dependia do modelo
// obedecer ao prompt, ou existia como função que ninguém chamava (dificuldade,
// erro recorrente, maior lacuna).

import { describe, it, expect } from "vitest"
import {
  asksTeachBack,
  teachBackAddendum,
  languageDirectives,
  praisesWrongAnswer,
  praiseCorrectionNote,
  applyVerdicts,
  asksPermissionToContinue,
  canApplyAdminFeedback,
  classifyTurn,
  endsWithActivity,
  fallbackActivity,
  isYesNoQuestion,
  masteryMapMarkdown,
  nextTargetSkill,
  pickRepresentation,
  readinessAdjustments,
  REPRESENTATIONS,
  simulationCorrectionTable,
  skillStats,
  stripAdminMarker,
  teachingDirectives,
  adminDirectivesBlock,
  errorLocationNote,
} from "@/lib/adaptive/turn-engine"
import { EMPTY_STATE, evidenceTopic } from "@/lib/adaptive/thread-state"
import { summarize } from "@/lib/adaptive/knowledge-state"
import { canonicalize, resolveSkills } from "@/lib/adaptive/skills"
import type { MasteryRow } from "@/lib/adaptive/recommendation"

const OBJ = "figuras de linguagem"
const SKILLS = ["identificar metáfora", "identificar hipérbole", "identificar personificação"]
const row = (skill: string, box: number, seen: number, correct = 0): MasteryRow => ({
  subject: "portugues",
  topic: evidenceTopic(OBJ, skill),
  box,
  times_seen: seen,
  times_correct: correct,
  last_seen: new Date().toISOString(),
  next_review: new Date().toISOString(),
})
const ctx = { hasLastEvaluated: false }

// ─────────────────────────── CLASSIFICAÇÃO DO TURNO ──────────────────────
describe("classifyTurn — que tipo de fala é esta", () => {
  it("continuação não é resposta (princípio 26)", () => {
    for (const t of ["ok", "vamos começar", "continue", "pode ser", "beleza"]) {
      expect(classifyTurn(t, ctx), t).toBe("continuation")
    }
  })

  it("'sim'/'não' soltos são yes_no — decididos contra a questão pendente", () => {
    for (const t of ["sim", "Não.", "yes", "sí"]) expect(classifyTurn(t, ctx), t).toBe("yes_no")
  })

  it("confusão (princípio 9)", () => {
    for (const t of ["não entendi", "como assim?", "pera", "não faz sentido"]) {
      expect(classifyTurn(t, ctx), t).toBe("confusion")
    }
  })

  it("contestação só existe se houve correção para contestar (princípio 7)", () => {
    const t = "mas eu acertei, minha resposta estava certa"
    expect(classifyTurn(t, { hasLastEvaluated: true })).toBe("contest")
    expect(classifyTurn(t, { hasLastEvaluated: false })).not.toBe("contest")
    expect(classifyTurn("você errou a correção", { hasLastEvaluated: true })).toBe("contest")
    expect(classifyTurn("I was right", { hasLastEvaluated: true })).toBe("contest")
  })

  it("feedback administrativo exige marcador explícito (princípio 25)", () => {
    expect(classifyTurn("[feedback] explique mais devagar", ctx)).toBe("admin_feedback")
    expect(classifyTurn("feedback administrativo: use mais tabelas", ctx)).toBe("admin_feedback")
    expect(classifyTurn("o feedback do professor foi bom", ctx)).not.toBe("admin_feedback")
  })

  it("pedido de progresso (princípio 22)", () => {
    for (const t of ["como estou?", "qual minha prontidão?", "o que me falta?", "how am I doing?"]) {
      expect(classifyTurn(t, ctx), t).toBe("progress_request")
    }
  })

  it("pedido de correção de texto exige o texto (ou anexo)", () => {
    const pedido = "corrige minha redação: " + "Texto do aluno. ".repeat(40)
    expect(classifyTurn(pedido, ctx)).toBe("correction_request")
    expect(classifyTurn("corrige minha redação", ctx)).not.toBe("correction_request")
    expect(classifyTurn("corrige minha redação", { ...ctx, hasAttachment: true })).toBe("correction_request")
  })

  it("pedido de simulado", () => {
    for (const t of ["me dá um simulado da prova", "quero um simulado", "me testa", "give me a practice test"]) {
      expect(classifyTurn(t, ctx), t).toBe("simulation_request")
    }
  })

  it("resposta acadêmica de verdade é 'answer'", () => {
    for (const t of [
      "é personificação, porque dá ação humana às casas",
      "x = 3, porque o delta é zero",
      "acho que é metáfora",
    ]) {
      expect(classifyTurn(t, ctx), t).toBe("answer")
    }
  })
})

describe("isYesNoQuestion — 'sim' pode ser resposta acadêmica (princípio 26)", () => {
  it("pergunta de sim/não", () => {
    expect(isYesNoQuestion("O trecho contém uma hipérbole?")).toBe(true)
    expect(isYesNoQuestion("É possível que o delta seja negativo aqui?")).toBe(true)
  })
  it("pergunta aberta não é", () => {
    expect(isYesNoQuestion("Qual figura de linguagem aparece no trecho?")).toBe(false)
    expect(isYesNoQuestion("Como você justifica sua resposta?")).toBe(false)
    expect(isYesNoQuestion("Identifique a figura.")).toBe(false)
  })
})

// ─────────────────────────── ALVO E COBERTURA ────────────────────────────
describe("nextTargetSkill — o que ensinar/testar agora (princípio 28)", () => {
  it("maior lacuna primeiro: GAP antes de PARTIAL", () => {
    const st = skillStats(OBJ, SKILLS, [row(SKILLS[0], 3, 2, 1), row(SKILLS[1], 1, 2)])
    expect(nextTargetSkill(st, [])).toBe(1)
  })

  it("sem lacuna, a próxima NÃO testada (cobertura)", () => {
    const st = skillStats(OBJ, SKILLS, [row(SKILLS[0], 4, 3, 3)])
    expect(nextTargetSkill(st, [])).toBe(1)
  })

  it("erro RECORRENTE passa na frente (princípio 17)", () => {
    const st = skillStats(OBJ, SKILLS, [row(SKILLS[0], 1, 3), row(SKILLS[2], 3, 4, 2)])
    const errors = [
      { s: 2, t: "READING" as const },
      { s: 2, t: "READING" as const },
    ]
    expect(nextTargetSkill(st, errors)).toBe(2)
  })

  it("tudo dominado: nenhum alvo", () => {
    const st = skillStats(OBJ, SKILLS, SKILLS.map((sk) => row(sk, 5, 4, 4)))
    expect(nextTargetSkill(st, [])).toBeNull()
  })

  it("o tópico de cada habilidade é EXATO e estável", () => {
    const st = skillStats(OBJ, SKILLS, [])
    expect(st[0].topic).toBe(evidenceTopic(OBJ, SKILLS[0]))
    expect(skillStats(OBJ, SKILLS, [])[0].topic).toBe(st[0].topic)
  })
})

// ─────────────────────────── REPRESENTAÇÃO ───────────────────────────────
describe("pickRepresentation — nunca repete a que falhou (princípios 9–12)", () => {
  it("a primeira é a tabela de contraste", () => {
    expect(pickRepresentation([], null).id).toBe("tabela")
  })

  it("não repete as já usadas nesta confusão", () => {
    const used = ["tabela", "analogia"]
    expect(used).not.toContain(pickRepresentation(used, null).id)
  })

  it("a que funcionou com este aluno vem primeiro", () => {
    expect(pickRepresentation([], "exemplo").id).toBe("exemplo")
  })

  it("analogia vem COM mapeamento para o conceito real (princípio 11)", () => {
    const a = REPRESENTATIONS.find((r) => r.id === "analogia")!
    expect(a.instruction).toMatch(/MAPEAMENTO/)
    expect(a.instruction).toMatch(/CONCEITO REAL/)
  })

  it("esgotadas as opções, recomeça — mas nunca pela última", () => {
    const all = REPRESENTATIONS.map((r) => r.id)
    expect(pickRepresentation(all, null).id).not.toBe(all[all.length - 1])
  })
})

// ─────────────────────────── VEREDITOS ───────────────────────────────────
describe("applyVerdicts — dificuldade, sequência e erros (princípios 14 e 17)", () => {
  it("acerto sobe a dificuldade; dois seguidos sobem mais rápido", () => {
    let st = applyVerdicts(EMPTY_STATE, [{ skillIndex: 0, verdict: "correct" }])
    expect(st.difficulty["0"]).toBe(2)
    st = applyVerdicts(st, [{ skillIndex: 0, verdict: "correct" }])
    expect(st.difficulty["0"]).toBe(4)
  })

  it("erro desce um nível e registra o TIPO", () => {
    const base = { ...EMPTY_STATE, difficulty: { "0": 3 } }
    const st = applyVerdicts(base, [{ skillIndex: 0, verdict: "incorrect", errorType: "CALCULATION" }])
    expect(st.difficulty["0"]).toBe(2)
    expect(st.errors).toEqual([{ s: 0, t: "CALCULATION" }])
    expect(st.streak["0"]).toBe(0)
  })

  it("parcial não desce de nível", () => {
    const base = { ...EMPTY_STATE, difficulty: { "0": 3 } }
    const st = applyVerdicts(base, [{ skillIndex: 0, verdict: "partial", errorType: "INCOMPLETE" }])
    expect(st.difficulty["0"]).toBe(3)
  })

  it("acerto logo depois de uma representação a torna PREFERIDA (princípio 10)", () => {
    const base = { ...EMPTY_STATE, lastRep: "analogia", usedReps: ["tabela", "analogia"] }
    const st = applyVerdicts(base, [{ skillIndex: 0, verdict: "correct" }])
    expect(st.preferredRep).toBe("analogia")
    expect(st.usedReps).toEqual([])
    expect(st.lastRep).toBeNull()
  })

  it("não muta o estado recebido", () => {
    const base = { ...EMPTY_STATE, difficulty: { "0": 2 } }
    applyVerdicts(base, [{ skillIndex: 0, verdict: "correct" }])
    expect(base.difficulty["0"]).toBe(2)
  })
})

describe("teachingDirectives — fatos do turno, decididos pelo servidor", () => {
  const target = skillStats(OBJ, SKILLS, [row(SKILLS[0], 1, 2)])[0]

  it("nomeia a habilidade-alvo e o nível da escada", () => {
    const d = teachingDirectives({
      target, difficulty: 2, lastVerdicts: [], errors: [], preferredRep: null, adminDirectives: [], skills: SKILLS,
    }).join("\n")
    expect(d).toContain(SKILLS[0])
    expect(d).toMatch(/2\/5 — aplicação direta/)
    expect(d).toMatch(/sem voltar/i) // recuperação ativa (princípio 15)
  })

  it("nível 3+ pede teach-back (princípio 16)", () => {
    const d = teachingDirectives({
      target, difficulty: 3, lastVerdicts: [], errors: [], preferredRep: null, adminDirectives: [], skills: SKILLS,
    }).join("\n")
    expect(d).toMatch(/como se estivesse ensinando/i)
  })

  it("a conduta da correção depende do TIPO do erro (princípios 5 e 6)", () => {
    const calc = teachingDirectives({
      target, difficulty: 2, lastVerdicts: [{ skillIndex: 0, verdict: "incorrect", errorType: "CALCULATION" }],
      errors: [], preferredRep: null, adminDirectives: [], skills: SKILLS,
    }).join("\n")
    expect(calc).toMatch(/N[ÃA]O reensine o conceito/i)
    expect(calc).toMatch(/o que estava CERTO/)
    const conc = teachingDirectives({
      target, difficulty: 2, lastVerdicts: [{ skillIndex: 0, verdict: "incorrect", errorType: "CONCEPTUAL" }],
      errors: [], preferredRep: null, adminDirectives: [], skills: SKILLS,
    }).join("\n")
    expect(conc).toMatch(/mini-li[çc][ãa]o/i)
  })

  it("erro recorrente vira intervenção específica (princípio 17)", () => {
    const d = teachingDirectives({
      target, difficulty: 2, lastVerdicts: [],
      errors: [{ s: 0, t: "READING" }, { s: 0, t: "READING" }],
      preferredRep: null, adminDirectives: [], skills: SKILLS,
    }).join("\n")
    expect(d).toMatch(/ERRO RECORRENTE — READING, 2 vezes/)
  })

  it("diretivas de admin entram só desta conversa (bloco único, montado pelo composeSystemPrompt)", () => {
    expect(adminDirectivesBlock(["use mais tabelas"])).toMatch(/ADMINISTRADOR PARA ESTA CONVERSA[\s\S]*use mais tabelas/)
    expect(adminDirectivesBlock([" ", ""])).toBeNull()
    // não duplica: o bloco de ensino não carrega mais a diretiva
    const d = teachingDirectives({
      target, difficulty: 2, lastVerdicts: [], errors: [], preferredRep: null,
      adminDirectives: ["use mais tabelas"], skills: SKILLS,
    }).join("\n")
    expect(d).not.toContain("use mais tabelas")
  })

  it("regra 6: trecho errado conferido entra na diretiva e vira a linha 'Onde está o erro' do servidor", () => {
    const v = { skillIndex: 0, verdict: "incorrect" as const, errorType: "CALCULATION" as const, wrongPart: "2x = 11 + 3" }
    const d = teachingDirectives({ target, difficulty: 2, lastVerdicts: [v], errors: [], preferredRep: null, adminDirectives: [], skills: SKILLS }).join("\n")
    expect(d).toContain("«2x = 11 + 3»")
    expect(d).toMatch(/NUNCA diga que essa etapa estava certa/)
    const answer = "2x + 3 = 11, 2x = 11 + 3, 2x = 14, x = 7"
    expect(errorLocationNote([v], answer, null)).toBe("**Onde está o erro:** no trecho «2x = 11 + 3» da sua resposta.")
    expect(errorLocationNote([v], answer, "en")).toMatch(/^\*\*Where the mistake is:\*\*/)
    // controles: trecho = resposta inteira não localiza nada; acerto não tem linha; simulado tem tabela própria
    expect(errorLocationNote([{ ...v, wrongPart: "R$ 60" }], "R$ 60", null)).toBeNull()
    expect(errorLocationNote([{ ...v, verdict: "correct" }], answer, null)).toBeNull()
    expect(errorLocationNote([v, v], answer, null)).toBeNull()
    expect(errorLocationNote([{ ...v, wrongPart: "" }], answer, null)).toBeNull()
  })
})

// ─────────────────────────── MAPA E PRONTIDÃO ────────────────────────────
describe("mapa de domínio e prontidão (princípios 4, 22, 27)", () => {
  it("mapa com os quatro estados e aviso de que não é garantia", () => {
    const st = skillStats(OBJ, SKILLS, [row(SKILLS[0], 5, 3, 3), row(SKILLS[1], 1, 2)])
    const md = masteryMapMarkdown(st, 42, "pt")
    expect(md).toMatch(/✅ Dominado/)
    expect(md).toMatch(/❌ Lacuna/)
    expect(md).toMatch(/⬜ Não testado/)
    expect(md).toMatch(/42%/)
    expect(md).toMatch(/não é nota garantida/)
  })

  it("domínio só em RECONHECIMENTO vale menos que em questão de prova", () => {
    const st = skillStats(OBJ, SKILLS, SKILLS.map((sk) => row(sk, 5, 3, 3)))
    const rows = SKILLS.map((sk) => row(sk, 5, 3, 3))
    const baixo = summarize(rows, SKILLS, readinessAdjustments(st, { ...EMPTY_STATE, difficulty: { "0": 1, "1": 1, "2": 1 } }))
    const alto = summarize(rows, SKILLS, readinessAdjustments(st, { ...EMPTY_STATE, difficulty: { "0": 5, "1": 5, "2": 5 } }))
    expect(baixo.readiness!).toBeLessThan(alto.readiness!)
  })

  it("erro recorrente limita a habilidade a 60%", () => {
    const st = skillStats(OBJ, SKILLS, [row(SKILLS[0], 5, 4, 4)])
    const adj = readinessAdjustments(st, {
      ...EMPTY_STATE,
      difficulty: { "0": 5 },
      errors: [{ s: 0, t: "DISTRACTION" }, { s: 0, t: "DISTRACTION" }],
    })
    expect(adj[st[0].topic.toLowerCase()]).toBe(0.6)
  })

  it("dominar 2 de 8 NÃO dá 100% (cobertura)", () => {
    const eight = Array.from({ length: 8 }, (_, i) => `habilidade ${i}`)
    const rows = eight.slice(0, 2).map((sk) => row(sk, 5, 5, 5))
    const ks = summarize(rows, eight)
    expect(ks.readiness!).toBeLessThanOrEqual(25)
  })
})

describe("tabela de correção do simulado (princípio 21)", () => {
  it("uma linha por questão, com resultado e diagnóstico", () => {
    const t = simulationCorrectionTable(
      [
        { skillIndex: 0, verdict: "correct" },
        { skillIndex: 1, verdict: "partial", errorType: "CALCULATION" },
        { skillIndex: 2, verdict: "incorrect", errorType: "CONCEPTUAL" },
      ],
      SKILLS,
      "pt",
    )
    expect(t).toMatch(/\| 1 \| ✅ \| Dominado/)
    expect(t).toMatch(/\| 2 \| 🟡 \| conceito certo, erro de cálculo/)
    expect(t).toMatch(/\| 3 \| ❌ \| lacuna conceitual/)
  })
})

// ─────────────────────────── VALIDAÇÃO DA RESPOSTA DA IA ─────────────────
describe("toda intervenção termina com próxima ação (princípios 13 e 26)", () => {
  it("terminar com exercício conta", () => {
    expect(endsWithActivity("Explicação...\n\nAgora identifique a figura em: 'a cidade dormia'.")).toBe(true)
    expect(endsWithActivity("...\n\nQual é o valor de x?")).toBe(true)
  })

  it("terminar só explicando NÃO conta", () => {
    expect(endsWithActivity("A metáfora é uma comparação implícita. Ela aparece muito em poesia.")).toBe(false)
  })

  it("devolver a condução ('quer fazer um exercício?') NÃO conta", () => {
    for (const t of [
      "Explicação. Quer fazer um exercício?",
      "Explicação. Quer continuar?",
      "Explicação. Posso explicar mais?",
      "Explanation. Would you like to try one?",
    ]) {
      expect(asksPermissionToContinue(t), t).toBe(true)
      expect(endsWithActivity(t), t).toBe(false)
    }
  })

  it("o fallback do servidor é recuperação ativa + teach-back", () => {
    const f = fallbackActivity("identificar metáfora", "pt")
    expect(f).toMatch(/sem voltar/i)
    expect(f).toMatch(/como se estivesse ensinando/i)
    expect(endsWithActivity(f)).toBe(true)
  })
})

// ─────────────────────────── FEEDBACK ADMINISTRATIVO ─────────────────────
describe("feedback administrativo (princípio 25)", () => {
  it("só administrador real aplica", () => {
    expect(canApplyAdminFeedback("admin")).toBe(true)
    for (const r of ["student", "professor", "leadership", null, "", "Admin "]) {
      // "Admin " com espaço é normalizado — é admin
      expect(canApplyAdminFeedback(r)).toBe(r === "Admin ")
    }
  })

  it("o marcador sai do conteúdo", () => {
    expect(stripAdminMarker("[feedback] use mais tabelas")).toBe("use mais tabelas")
  })
})

// ─────────────────────────── HABILIDADES CANÔNICAS ───────────────────────
describe("habilidades canônicas — identificador estável", () => {
  it("normaliza, remove caractere de controle e deduplica", () => {
    expect(canonicalize(["Identificar Metáfora", "identificar metáfora", "identificar met\u0016áfora"])).toEqual([
      "identificar metáfora",
    ])
  })

  it("uma vez definida, a lista não muda", () => {
    const r = resolveSkills({ current: ["a", "b"], materialSkills: null, currentFromMaterial: false })
    expect(r).toEqual({ skills: ["a", "b"], changed: false })
  })

  it("material que chega depois ASSUME a lista (princípio 1)", () => {
    const r = resolveSkills({ current: ["a"], materialSkills: ["x", "y"], currentFromMaterial: false })
    expect(r).toEqual({ skills: ["x", "y"], changed: true })
  })

  it("lista que já veio do material não é trocada", () => {
    const r = resolveSkills({ current: ["x", "y"], materialSkills: ["x", "y"], currentFromMaterial: true })
    expect(r.changed).toBe(false)
  })
})

describe("validação de atividade — formatos reais medidos na tela", () => {
  it("'**EXERCÍCIO:** Encontre…' é atividade (não duplicar)", () => {
    expect(endsWithActivity("...\n\n**EXERCÍCIO:** Encontre uma metáfora no trecho acima e explique.")).toBe(true)
    expect(endsWithActivity("...\n\n**Exercício 1**: identifique o recurso do trecho.")).toBe(true)
  })

  it("a atividade de fallback é gramatical com habilidade escrita como verbo", () => {
    const f = fallbackActivity("reconhecer e justificar a metáfora no texto", "pt")
    expect(f).toContain("como você faria para reconhecer e justificar a metáfora no texto")
    expect(f).not.toMatch(/explique \*\*reconhecer/)
  })
})

describe("elogio a resposta errada (princípios 5 e 29)", () => {
  // Caso real: evidência "incorrect", texto abrindo com "Você acertou o conceito da hipérbole!".
  const errou = [{ verdict: "incorrect" as const }]
  it("pega o elogio na abertura quando TUDO foi julgado errado", () => {
    expect(praisesWrongAnswer("Você acertou o conceito da hipérbole! A hipérbole usa...", errou)).toBe(true)
    expect(praisesWrongAnswer("**Exato!** Mas veja...", errou)).toBe(true)
    expect(praisesWrongAnswer("Isso mesmo, e além disso...", errou)).toBe(true)
    expect(praisesWrongAnswer("That's right! Now...", errou)).toBe(true)
  })
  it("não acusa quando o texto corrige, nem quando houve acerto", () => {
    expect(praisesWrongAnswer("Não é bem isso: no trecho, a ação humana é...", errou)).toBe(false)
    expect(praisesWrongAnswer("Certamente dá pra confundir: veja a diferença...", errou)).toBe(false)
    expect(praisesWrongAnswer("Você acertou!", [{ verdict: "correct" }])).toBe(false)
    expect(praisesWrongAnswer("Exato na primeira parte...", [{ verdict: "partial" }])).toBe(false)
    expect(praisesWrongAnswer("Você acertou!", [])).toBe(false)
  })
  it("a nota do servidor é explícita e não culpa o aluno", () => {
    expect(praiseCorrectionNote("pt")).toMatch(/ainda não estava certa/)
    expect(praiseCorrectionNote("en")).toMatch(/wasn't right yet/)
  })
})

describe("terminologia e precisão (princípios 23 e 24)", () => {
  it("os termos do MATERIAL viram diretiva, preservando o termo original", () => {
    const d = languageDirectives(["reactants", "products", "activation energy", "reactants"])
    expect(d[0]).toMatch(/TERMINOLOGIA DO MATERIAL/)
    expect(d[0]).toMatch(/reactants, products, activation energy/)
    expect(d[0].match(/reactants/g)?.length).toBe(2) // lista sem duplicata + exemplo
  })
  it("sem vocabulário, só a regra de precisão (nada inventado)", () => {
    const d = languageDirectives([])
    expect(d).toHaveLength(1)
    expect(d[0]).toMatch(/PRECISÃO SEM PEDANTISMO/)
  })
})

describe("teach-back no nível 3+ (princípio 16)", () => {
  it("reconhece quando o exercício já pede teach-back", () => {
    expect(asksTeachBack("...**Sua vez:** explique com suas palavras por que 2/4 = 1/2.")).toBe(true)
    expect(asksTeachBack("Resolva e explique como se estivesse ensinando um colega.")).toBe(true)
    expect(asksTeachBack("Explain it in your own words.")).toBe(true)
  })
  it("exercício comum não é teach-back (caso real do cenário)", () => {
    expect(asksTeachBack("### 5. **EXERCÍCIO**\nAgora, me diga se 4/8 e 1/2 são equivalentes. Justifique sua resposta.\n\nResolva e compartilhe sua explicação!")).toBe(false)
  })
  it("o acréscimo do servidor é ele mesmo teach-back", () => {
    for (const l of ["pt", "en", "es", null]) expect(asksTeachBack(teachBackAddendum(l))).toBe(true)
  })
})
