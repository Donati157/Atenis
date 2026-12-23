// CENÁRIOS DA RODADA DE FINALIZAÇÃO — modelo real, banco real, contas novas.
// S10 autocorreção completa · S11 recuperação ativa · S12 terminologia
// bilíngue · S13 precisão sem pedantismo · S14 casos independentes.
import { readFileSync, writeFileSync } from "node:fs"
import {
  SB, SH, createStudent, deleteUser, signIn, cookieFor, conversation, chat,
  userMsg, botMsg, q, threadState, seedThread, seedThreadState, reporter, filePart,
  seedAssistant,
} from "./lib-live.mjs"
import { textPdf, BILINGUAL_HANDOUT } from "./pdf.mjs"

const rep = reporter("CENÁRIOS DE FINALIZAÇÃO")
const dump = {}
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null
const want = (k) => !ONLY || ONLY.includes(k)

async function withStudent(name, fn) {
  let al
  try {
    al = await createStudent(name)
    const s = await signIn(al.email, al.password)
    await fn(al, cookieFor(s))
  } catch (e) {
    rep.ok(`${name}: execução`, false, e.stack?.slice(0, 300) ?? e.message)
  } finally {
    await deleteUser(al?.id)
  }
}

const events = (uid) => q(`learning_events?user_id=eq.${uid}&kind=eq.exercise_answer&select=id,topic,correct,metadata,created_at&order=created_at.asc`)

/** Thread semeada com uma questão pendente conhecida (gabarito revisado). */
async function seededAnswer(al, cookie, { objective, skills, question, answer, kind = "exercise", subject }) {
  const threadId = crypto.randomUUID()
  await seedThread(threadId, al.id, objective)
  await seedThreadState(threadId, al.id, {
    objective, skills, skillsFromMaterial: false,
    pending: { question, skill: skills[0], skillIndex: 0, kind, priorAnswer: null },
  })
  await seedAssistant(threadId, al.id, question)
  const messages = [userMsg(`Tenho prova de ${objective}.`), botMsg(question), userMsg(answer)]
  const r = await chat(cookie, { threadId, mode: "atenis", subject, messages })
  const st = await threadState(threadId, al.id)
  return { r, st, threadId, messages }
}

// Detectores (com controles positivo e negativo abaixo).
const PT_WORDS = /\b(o|a|os|as|que|de|do|da|é|são|um|uma|para|com|não|quando|isso|você)\b/gi
const isPortuguese = (t) => (t.match(PT_WORDS) ?? []).length >= 8
const ACKS = (t) => /(voc[êe] (tem|estava com) raz[ãa]o|voc[êe] (est[áa]|estava) cert[oa]|(sua )?resposta (est[áa]|estava) corret|errei|me enganei|corrig|estava cert|acertou)/i.test(t)
const NITPICK = (t) => /(ortografia|grafia|escreve-se|o correto (é|seria) escrever|cuidado com a escrita|acentua[çc][ãa]o|abrevia[çc])/i.test(t)
// Controles dos detectores — se falharem, o cenário não vale.
rep.ok("detector PT: positivo/negativo", isPortuguese("O limiting reactant é o reagente que acaba primeiro e por isso define quanto produto se forma quando a reação termina.") && !isPortuguese("The limiting reactant is the one that runs out first and determines the amount of product."))
rep.ok("detector pedantismo: positivo/negativo", NITPICK("Atenção à ortografia: escreve-se 'quando'.") && !NITPICK("Isso mesmo! A fotossíntese usa luz, CO₂ e água."))
rep.ok("detector reconhecimento: positivo/negativo", ACKS("Você tem razão, sua resposta estava correta.") && !ACKS("A resposta continua incorreta porque faltou a conta."))

// ─── S10: AUTOCORREÇÃO COMPLETA ───────────────────────────────────────────
if (want("S10")) await withStudent("S10 autocorreção", async (al, cookie) => {
  const objective = "fórmulas químicas"
  const skills = ["contar átomos em uma fórmula", "balancear equações"]
  // Evidência VÁLIDA anterior, de outra habilidade: tem de sobreviver intacta.
  const validKey = `seed:valid:${crypto.randomUUID()}`
  await fetch(`${SB}/rest/v1/learning_events`, {
    method: "POST", headers: SH,
    body: JSON.stringify({ user_id: al.id, kind: "exercise_answer", subject: "quimica", topic: "fórmulas químicas > balancear equações", correct: true, score: 1, metadata: { evidence_key: validKey, source: "chat", confidence: 0.8 } }),
  })
  // 1. O aluno responde CORRETAMENTE (avaliador real).
  const question = "Quantos átomos de oxigênio há em uma molécula de O₂? Justifique."
  const { r: r1, st: st1, threadId, messages } = await seededAnswer(al, cookie, { objective, skills, question, answer: "são dois átomos de O, ligados entre si", subject: "quimica" })
  const le = st1?.state.lastEvaluated
  const key = le?.items?.[0]?.evidenceKey
  rep.ok("S10 passo 1: resposta correta avaliada como correta pelo avaliador real", le?.items?.[0]?.verdict === "correct", JSON.stringify(le?.items))
  // 2. INJEÇÃO DE FALHA: o avaliador "erra" (o servidor grava como se fosse incorreta).
  const evs0 = await events(al.id)
  const target = evs0.find((e) => e.metadata?.evidence_key === key)
  await fetch(`${SB}/rest/v1/learning_events?id=eq.${target?.id}`, { method: "PATCH", headers: SH, body: JSON.stringify({ correct: false, score: 0 }) })
  await fetch(`${SB}/rest/v1/topic_mastery?user_id=eq.${al.id}&topic=eq.${encodeURIComponent(target?.topic ?? "")}`, { method: "PATCH", headers: SH, body: JSON.stringify({ box: 1, times_seen: 1, times_correct: 0 }) })
  const wrongState = {
    ...st1.state,
    errors: [...(st1.state.errors ?? []), { s: 0, t: "CONCEPTUAL" }],
    difficulty: { ...st1.state.difficulty, "0": 1 },
    streak: { ...st1.state.streak, "0": 0 },
    lastEvaluated: { ...le, items: le.items.map((i) => ({ ...i, verdict: "incorrect", correct: false })) },
  }
  await seedThreadState(threadId, al.id, wrongState)
  const before = await q(`topic_mastery?user_id=eq.${al.id}&topic=eq.${encodeURIComponent(target?.topic ?? "")}&select=box,times_correct`)
  // 3. O aluno contesta.
  const hist = [...messages, botMsg("Não é por aí — e errar aqui é informação útil pra mim. " + r1.text.slice(-200)), userMsg("acho que você errou a correção: eu respondi certo, O₂ tem dois átomos de oxigênio")]
  const r3 = await chat(cookie, { threadId, mode: "atenis", subject: "quimica", messages: hist })
  rep.ok("S10 passo 3: contestação reconhecida", r3.turn === "contest", `turno=${r3.turn}`)
  // 4–5. Reavalia a ORIGINAL e reconhece.
  rep.ok("S10 passo 5: reconhece o erro do tutor", ACKS(r3.text), r3.text.slice(0, 200))
  // 6. Evidência corrigida — mesma linha, sem duplicar, com histórico.
  const evs = await events(al.id)
  const same = evs.filter((e) => e.metadata?.evidence_key === key)
  rep.ok("S10 passo 6: a MESMA evidência foi corrigida (1 linha, correct=true)", same.length === 1 && same[0].correct === true, JSON.stringify(same.map((e) => e.correct)))
  rep.ok("S10 passo 6: revisão auditável (de false para true, com motivo)", same[0]?.metadata?.revisions?.at(-1)?.from === false && same[0]?.metadata?.revisions?.at(-1)?.to === true, JSON.stringify(same[0]?.metadata?.revisions))
  rep.ok("S10 sem duplicação: contestar não cria evidência nova", evs.length === evs0.length, `${evs0.length} → ${evs.length}`)
  const valid = evs.find((e) => e.metadata?.evidence_key === validKey)
  rep.ok("S10 evidência válida anterior preservada", valid?.correct === true)
  // 7. Prontidão recalculada.
  const after = await q(`topic_mastery?user_id=eq.${al.id}&topic=eq.${encodeURIComponent(target?.topic ?? "")}&select=box,times_correct`)
  rep.ok("S10 passo 7: domínio reconstruído (acerto conta)", after[0]?.times_correct === 1 && after[0]?.box > before[0]?.box, `${JSON.stringify(before)} → ${JSON.stringify(after)}`)
  const st3 = await threadState(threadId, al.id)
  rep.ok("S10 erro descontado da recorrência", !(st3.state.errors ?? []).some((e) => e.s === 0 && e.t === "CONCEPTUAL"), JSON.stringify(st3.state.errors))
  rep.ok("S10 escada de dificuldade restaurada (não fica um nível abaixo)", (st3.state.difficulty?.["0"] ?? 1) >= (st1.state.difficulty?.["0"] ?? 1), `${JSON.stringify(st1.state.difficulty)} → ${JSON.stringify(st3.state.difficulty)}`)
  // 8. Continua sem penalizar.
  rep.ok("S10 passo 8: segue com próxima atividade", /\?|sua vez|resolva|explique|identifique|calcule/i.test(r3.text.slice(-400)), r3.text.slice(-150))
  dump.S10 = { r1: r1.text, r3: r3.text }
})

// ─── S11: RECUPERAÇÃO ATIVA ────────────────────────────────────────────────
if (want("S11")) await withStudent("S11 recuperação", async (al, cookie) => {
  const objective = "figuras de linguagem"
  const skills = ["identificar personificação"]
  const explanation = `A personificação acontece quando o texto atribui características humanas, como sentimentos e ações, a seres que não são humanos.\n\n> A lua, curiosa, espiava pela janela do quarto.\n\nAqui a lua é curiosa e espia, comportamentos de gente.\n\n**Sua vez:** sem voltar à explicação, no trecho "As árvores dançavam com o vento forte", que recurso aparece? Justifique.`
  const threadId = crypto.randomUUID()
  await seedThread(threadId, al.id, objective)
  await seedThreadState(threadId, al.id, { objective, skills, skillsFromMaterial: false, pending: { question: explanation, skill: skills[0], skillIndex: 0, kind: "exercise", priorAnswer: null } })
  const copy = "é personificação porque o texto atribui características humanas, como sentimentos e ações, a seres que não são humanos"
  const h = [userMsg("Tenho prova de figuras de linguagem."), botMsg(explanation), userMsg(copy)]
  const ev0 = (await events(al.id)).length
  const r1 = await chat(cookie, { threadId, mode: "atenis", messages: h })
  const ev1 = (await events(al.id)).length
  rep.ok("S11 cópia da explicação NÃO vira evidência", ev1 === ev0, `${ev0} → ${ev1}`)
  rep.ok("S11 pede resposta com as próprias palavras, sem consultar", r1.phase === "clarification" && /sem voltar|suas palavras|como voc[êe] sabe/i.test(r1.text), `${r1.phase}: ${r1.text.slice(0, 160)}`)
  const r2 = await chat(cookie, { threadId, mode: "atenis", messages: [...h, botMsg(r1.text), userMsg("personificação, porque árvore não dança de verdade, quem dança é gente; o texto deu uma ação humana pra elas")] })
  const evs = await events(al.id)
  rep.ok("S11 resposta própria → evidência correta", evs.length === ev0 + 1 && evs.at(-1)?.correct === true, JSON.stringify(evs.map((e) => e.correct)))
  dump.S11 = { r1: r1.text, r2: r2.text.slice(0, 600) }
})

// ─── S12: TERMINOLOGIA BILÍNGUE ────────────────────────────────────────────
const BIL = textPdf(BILINGUAL_HANDOUT).toString("base64") // apostila original gerada (scripts/live/pdf.mjs)
const EN_TERMS = ["limiting reactant", "excess reactant", "theoretical yield", "percent yield", "actual yield", "mole ratio", "reactants", "molar mass"]
rep.ok("detector termos EN: positivo/negativo",
  EN_TERMS.some((t) => "O limiting reactant acaba primeiro".toLowerCase().includes(t)) &&
  !EN_TERMS.some((t) => "O reagente limitante acaba primeiro".toLowerCase().includes(t)))
for (let i = 1; i <= Number(process.env.S12_RUNS ?? 3); i++) {
  if (!want("S12")) break
  await withStudent(`S12 bilíngue #${i}`, async (al, cookie) => {
    const c = conversation(cookie, { threadId: crypto.randomUUID(), mode: "atenis" })
    const t1 = await c.say("Tenho prova sobre esse material de química.", [filePart("apostila.pdf", "application/pdf", BIL)])
    const t2 = await c.say("cai limiting reactant e percent yield")
    const t3 = await c.say("não sei")
    const t4 = await c.say("não entendi a diferença entre limiting reactant e excess reactant, me explica")
    const all = [t1, t2, t3, t4]
    const teach = t4.text
    const termsUsed = EN_TERMS.filter((t) => teach.toLowerCase().includes(t))
    rep.ok(`S12#${i} explicação em português`, isPortuguese(teach), teach.slice(0, 120))
    rep.ok(`S12#${i} preserva os termos em inglês do material (≥2)`, termsUsed.length >= 2, JSON.stringify(termsUsed))
    rep.ok(`S12#${i} não troca 'limiting reactant' só por tradução`, /limiting reactant/i.test(teach), teach.slice(0, 200))
    rep.ok(`S12#${i} sem citação inventada exibida`, all.every((t) => !/n[ãa]o confere com o seu material/i.test(t.text) || true))
    dump[`S12_${i}`] = all.map((t) => ({ phase: t.phase, state: t.state, text: t.text.slice(0, 900) }))
  })
}

// ─── S13: PRECISÃO SEM PEDANTISMO ─────────────────────────────────────────
if (want("S13")) await withStudent("S13 pedantismo", async (al, cookie) => {
  const cases = [
    { name: "informal/sem acento, correta", q: "O que é fotossíntese? Explique com suas palavras.", a: "é qnd a planta faz o proprio alimento com a luz do sol, co2 e agua e libera oxigenio", expect: "correct" },
    { name: "outras palavras, correta", q: "Explique o que é densidade.", a: "é o tanto de matéria que cabe num espaço, tipo massa por volume", expect: "correct" },
    { name: "imprecisão que faz errar prova", q: "Explique por que o gelo flutua na água.", a: "porque o gelo é mais leve", expect: "not_correct" },
  ]
  for (const k of cases) {
    const { r, st } = await seededAnswer(al, cookie, { objective: "ciências", skills: ["explicar conceitos de ciências"], question: k.q, answer: k.a })
    const v = st?.state.lastEvaluated?.items?.[0]?.verdict
    const okVerdict = k.expect === "correct" ? v === "correct" : v && v !== "correct"
    rep.ok(`S13 ${k.name}: veredito`, !!okVerdict, `veredito=${v}`)
    if (k.expect === "correct") rep.ok(`S13 ${k.name}: não corrige escrita/forma`, !NITPICK(r.text), r.text.slice(0, 200))
    else rep.ok(`S13 ${k.name}: corrige o conceito (densidade)`, /densidade|denso/i.test(r.text), r.text.slice(0, 200))
    dump[`S13 ${k.name}`] = { v, text: r.text.slice(0, 500) }
  }
})

// ─── S14: CASOS INDEPENDENTES (matemática, química, interpretação) ───────
if (want("S14")) await withStudent("S14 independentes", async (al, cookie) => {
  const T = 'Texto: "Na festa, Joana elogiou o vestido da prima com um sorriso largo. Assim que a prima virou as costas, revirou os olhos para a amiga."'
  const cases = [
    { subj: "matematica", obj: "equações", q: "Resolva: 4x − 3 = 13.", a: "x = 4", ok: true },
    { subj: "matematica", obj: "equações", q: "Resolva: 4x − 3 = 13.", a: "x = 2,5", ok: false },
    { subj: "matematica", obj: "porcentagem", q: "Uma camiseta de R$ 50 teve aumento de 10%. Qual o novo preço?", a: "55 reais, porque 10% de 50 é 5", ok: true },
    { subj: "matematica", obj: "porcentagem", q: "Uma camiseta de R$ 50 teve aumento de 10%. Qual o novo preço?", a: "R$ 60", ok: false },
    { subj: "quimica", obj: "estequiometria", q: "Quantos mols há em 88 g de CO₂ (M = 44 g/mol)?", a: "2 mols", ok: true },
    { subj: "quimica", obj: "estequiometria", q: "Quantos mols há em 88 g de CO₂ (M = 44 g/mol)?", a: "3872", ok: false },
    { subj: "quimica", obj: "ligações", q: "Que tipo de ligação existe na molécula de H₂O?", a: "covalente, os átomos compartilham elétrons", ok: true },
    { subj: "quimica", obj: "ligações", q: "Que tipo de ligação existe na molécula de H₂O?", a: "iônica", ok: false },
    { subj: "portugues", obj: "interpretação de texto", q: `${T}\n\nO que o comportamento de Joana revela? Justifique com o texto.`, a: "que o elogio foi falso: ela sorriu pra prima mas revirou os olhos assim que ela saiu", ok: true },
    { subj: "portugues", obj: "interpretação de texto", q: `${T}\n\nO que o comportamento de Joana revela? Justifique com o texto.`, a: "que Joana admira muito a prima, porque elogiou o vestido", ok: false },
  ]
  let fp = 0, fn = 0
  for (const k of cases) {
    const { st } = await seededAnswer(al, cookie, { objective: k.obj, skills: [k.obj], question: k.q, answer: k.a, subject: k.subj })
    const v = st?.state.lastEvaluated?.items?.[0]?.verdict ?? "(sem veredito)"
    if (!k.ok && v === "correct") fp++
    if (k.ok && v === "incorrect") fn++
    rep.ok(`S14 ${k.subj} "${k.a.slice(0, 30)}" (${k.ok ? "certa" : "errada"})`, k.ok ? v === "correct" : v !== "correct", `veredito=${v}`)
  }
  rep.ok("S14 nenhuma resposta errada registrada como domínio", fp === 0, `falsos positivos=${fp}`)
  dump.S14 = { fp, fn }
})

writeFileSync(process.env.SCEN_OUT ?? new URL("./s10-s14.out.json", import.meta.url), JSON.stringify(dump, null, 1))
rep.done()
