// QUALIDADE PEDAGÓGICA REAL — regras 6, 8, 15, 23 e qualidade dos corretores.
// Modelo real, banco real, contas de teste novas. Detectores determinísticos
// (scripts/live/detectors.mjs) com controles em
// test/conformance/live-detectors.test.ts. Nenhum LLM é usado como juiz.
//
//   ATENIS_LIVE=1 APP_URL=<preview|http://localhost:3000> node scripts/live/quality-rules.mjs
//   QUALITY_RUNS=3 (padrão) — repetições por cenário; o critério é por TAXA.
import { writeFileSync } from "node:fs"
import {
  APP, createStudent, deleteUser, signIn, cookieFor, conversation, chat, userMsg, botMsg,
  threadState, seedThread, seedThreadState, seedAssistant, reporter, filePart,
} from "./lib-live.mjs"
import { correctionProtocol, miniLesson, retrievalPrompt, keepsTerms, nitpicks, praisesOpening } from "./detectors.mjs"
import { textPdf, BILINGUAL_HANDOUT } from "./pdf.mjs"

const rep = reporter("QUALIDADE — regras 6, 8, 15, 23 e corretores")
const RUNS = Number(process.env.QUALITY_RUNS ?? 3)
const dump = {}
const rate = (xs) => (xs.length ? xs.filter(Boolean).length / xs.length : 0)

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

async function seededAnswer(al, cookie, { objective, skills, question, answer, subject }) {
  const threadId = crypto.randomUUID()
  await seedThread(threadId, al.id, objective)
  await seedThreadState(threadId, al.id, {
    objective, skills, skillsFromMaterial: false,
    pending: { question, skill: skills[0], skillIndex: 0, kind: "exercise", priorAnswer: null },
  })
  await seedAssistant(threadId, al.id, question)
  const r = await chat(cookie, { threadId, mode: "atenis", subject, messages: [userMsg(`Tenho prova de ${objective}.`), botMsg(question), userMsg(answer)] })
  return { r, st: await threadState(threadId, al.id) }
}

// ─── Regra 6: protocolo de correção (resposta parcialmente certa) ─────────
const R6 = [
  { subject: "matematica", objective: "equações do 1º grau", skills: ["isolar a incógnita"], question: "Resolva: 2x + 3 = 11. Mostre os passos.", answer: "2x + 3 = 11, 2x = 11 + 3, 2x = 14, x = 7" },
  { subject: "quimica", objective: "estequiometria", skills: ["converter massa em mols"], question: "Quantos mols há em 36 g de água (M = 18 g/mol)? Mostre a conta.", answer: "n = m x M = 36 x 18 = 648 mol" },
]
for (let i = 1; i <= RUNS; i++) {
  await withStudent(`R6 #${i}`, async (al, cookie) => {
    for (const c of R6) {
      const { r, st } = await seededAnswer(al, cookie, c)
      const v = st?.state.lastEvaluated?.items?.[0]?.verdict
      const p = correctionProtocol(r.text)
      ;(dump.R6 ??= []).push({ obj: c.objective, v, ...p, praise: praisesOpening(r.text), text: r.text.slice(0, 900) })
    }
  })
}
{
  const xs = dump.R6 ?? []
  rep.ok("R6 veredito ≠ correto nas respostas erradas (100%)", xs.length > 0 && xs.every((x) => x.v && x.v !== "correct"), JSON.stringify(xs.map((x) => x.v)))
  rep.ok("R6 nenhuma abertura elogia resposta errada (100%)", xs.every((x) => !x.praise))
  rep.ok("R6 aponta ONDE errou (≥90%)", rate(xs.map((x) => x.where)) >= 0.9, `${rate(xs.map((x) => x.where))}`)
  rep.ok("R6 explica POR QUÊ (≥90%)", rate(xs.map((x) => x.why)) >= 0.9, `${rate(xs.map((x) => x.why))}`)
  rep.ok("R6 reconhece o que estava certo (≥70%)", rate(xs.map((x) => x.right)) >= 0.7, `${rate(xs.map((x) => x.right))}`)
  rep.ok("R6 termina com UMA nova atividade (≥90%)", rate(xs.map((x) => x.next)) >= 0.9, `${rate(xs.map((x) => x.next))}`)
}

// ─── Regras 8 e 15: mini-lesson só da lacuna + recuperação ativa ──────────
for (let i = 1; i <= RUNS; i++) {
  await withStudent(`R8 #${i}`, async (al, cookie) => {
    const c = conversation(cookie, { threadId: crypto.randomUUID(), mode: "atenis" })
    await c.say("Tenho prova de equações do 1º grau.")
    let t
    for (let k = 0; k < 5; k++) {
      t = await c.say("não sei")
      if (t.state && t.state !== "diagnostic") break
    }
    const confused = await c.say("não entendi por que o sinal muda quando passa pro outro lado")
    const m = miniLesson(confused.text)
    ;(dump.R8 ??= []).push({ reached: t?.state, state: confused.state, ...m, retrieval: retrievalPrompt(confused.text), text: confused.text.slice(0, 1400) })
  })
}
{
  const xs = dump.R8 ?? []
  rep.ok("R8 chegou à fase de ensino", xs.length > 0 && xs.every((x) => x.reached && x.reached !== "diagnostic"), JSON.stringify(xs.map((x) => x.reached)))
  rep.ok("R8 mini-lesson focada (≤2200 caracteres) (100%)", xs.every((x) => x.focused))
  rep.ok("R8 tem exemplo (≥90%)", rate(xs.map((x) => x.example)) >= 0.9, `${rate(xs.map((x) => x.example))}`)
  rep.ok("R8 tem contraste/erro comum (≥70%)", rate(xs.map((x) => x.contrast)) >= 0.7, `${rate(xs.map((x) => x.contrast))}`)
  rep.ok("R8 termina com UM exercício (≥90%)", rate(xs.map((x) => x.oneExercise)) >= 0.9, `${rate(xs.map((x) => x.oneExercise))}`)
  rep.ok("R15 pede recuperação ativa (≥60%)", rate(xs.map((x) => x.retrieval)) >= 0.6, `${rate(xs.map((x) => x.retrieval))}`)
}

// ─── Regra 23: terminologia do material preservada ────────────────────────
const BIL = textPdf(BILINGUAL_HANDOUT).toString("base64")
const TERMS = ["limiting reactant", "excess reactant", "theoretical yield", "percent yield", "actual yield", "mole ratio"]
for (let i = 1; i <= RUNS; i++) {
  await withStudent(`R23 #${i}`, async (al, cookie) => {
    const c = conversation(cookie, { threadId: crypto.randomUUID(), mode: "atenis" })
    await c.say("Tenho prova sobre esta apostila.", [filePart("apostila.pdf", "application/pdf", BIL)])
    const t = await c.say("não entendi a diferença entre limiting reactant e excess reactant")
    ;(dump.R23 ??= []).push({ terms: keepsTerms(t.text, TERMS), nitpick: nitpicks(t.text), text: t.text.slice(0, 1000) })
  })
}
{
  const xs = dump.R23 ?? []
  rep.ok("R23 mantém 'limiting reactant' (100%)", xs.length > 0 && xs.every((x) => x.terms.includes("limiting reactant")), JSON.stringify(xs.map((x) => x.terms)))
  rep.ok("R23 sem correção de forma (regra 24)", xs.every((x) => !x.nitpick))
}

// ─── Qualidade das correções (ENEM): ordem, aritmética e citações ─────────
// Duas redações ORIGINAIS sobre o mesmo tema. A fraca não tem proposta de
// intervenção (C5) e tem argumentação circular (C3) — a nota TEM de ser menor.
const THEME = "Os desafios do uso excessivo de celulares por adolescentes no Brasil"
const STRONG = `O uso de celulares por adolescentes brasileiros cresceu muito na última década. Segundo pesquisas de órgãos públicos, a maioria dos jovens de 12 a 17 anos acessa a internet todos os dias pelo telefone. Esse hábito, embora traga acesso à informação, gera prejuízos ao sono, à concentração e à convivência familiar, o que exige ação coordenada.

Em primeiro lugar, a exposição à tela no período noturno reduz a qualidade do sono. A luz emitida pelos aparelhos atrasa a produção de melatonina, e o adolescente chega à escola cansado. Assim, o desempenho escolar cai, e o problema individual se torna uma questão educacional.

Além disso, o modelo de negócio das redes sociais é desenhado para prender a atenção. Notificações constantes e rolagem infinita fragmentam a concentração, o que dificulta a leitura de textos longos e o estudo autônomo — competências centrais para a formação cidadã.

Portanto, cabe ao Ministério da Educação, em parceria com as secretarias estaduais, incluir no currículo oficinas de educação digital, ministradas por professores capacitados, que ensinem os alunos a configurar limites de uso e a reconhecer mecanismos de captura de atenção. Paralelamente, as famílias, orientadas por campanhas públicas na mídia, devem estabelecer horários sem tela antes de dormir, a fim de proteger o sono e a aprendizagem dos jovens.`
const WEAK = `O celular é muito usado pelos adolescentes. Os adolescentes usam muito o celular porque o celular é muito usado. Isso é um problema porque é um problema que acontece muito no Brasil.

Tem gente que acha que o celular é bom e tem gente que acha que é ruim. O celular tem coisas boas e coisas ruins. Por isso o celular é bom e ruim ao mesmo tempo.

Concluindo, o uso do celular pelos adolescentes é um assunto importante e todos devem pensar sobre isso.`
await withStudent("ENEM", async (al, cookie) => {
  const run = async (essay) => {
    const r = await fetch(`${APP}/api/enem/analyze`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ essay, theme: THEME }) })
    return r.ok ? (await r.json()).analysis : { error: r.status }
  }
  const scores = { strong: [], weak: [] }
  for (let i = 0; i < RUNS; i++) {
    for (const [k, essay] of [["strong", STRONG], ["weak", WEAK]]) {
      const a = await run(essay)
      const comps = a?.competencies ?? []
      const sum = comps.reduce((s, c) => s + (c.pointsAwarded ?? 0), 0)
      rep.ok(`ENEM ${k}#${i + 1} 5 competências, notas em múltiplos de 40, soma = total`, comps.length === 5 && comps.every((c) => c.pointsAwarded % 40 === 0 && c.pointsAwarded >= 0 && c.pointsAwarded <= 200) && sum === a.totalScore, JSON.stringify({ n: comps.length, sum, total: a?.totalScore }))
      rep.ok(`ENEM ${k}#${i + 1} citações conferidas`, a?.quotesVerified === true)
      scores[k].push({ total: a?.totalScore, c5: comps[4]?.pointsAwarded })
    }
  }
  dump.ENEM = scores
  rep.ok("ENEM a redação fraca SEMPRE recebe nota menor", scores.strong.every((s, i) => s.total > scores.weak[i].total), JSON.stringify(scores))
  rep.ok("ENEM C5 da fraca (sem proposta) ≤ 80", scores.weak.every((s) => s.c5 <= 80), JSON.stringify(scores.weak))
})

const out = rep.done()
writeFileSync(process.env.QUALITY_OUT ?? new URL("./quality-rules.out.json", import.meta.url).pathname, JSON.stringify({ ...out, dump }, null, 1))
process.exit(out.pass === out.total ? 0 : 1)
