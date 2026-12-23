// REGRESSÃO DO CASO REAL — "figuras de linguagem presentes no livro A Cabeça
// do Santo", com o PDF real do livro. N execuções independentes (conta e
// thread novas). Mede o que é EXIBIDO ao aluno, não o prompt.
import { readFileSync, writeFileSync } from "node:fs"
import {
  createStudent, deleteUser, signIn, cookieFor, conversation, filePart, q,
  DEFINES, REUPLOAD, ASKS_GRADE, LEAK,
} from "./lib-live.mjs"

const DIR = new URL(".", import.meta.url).pathname
// O livro tem direitos autorais: NÃO vai para o repositório. Caminhos por env.
if (!process.env.BOOK_PDF || !process.env.BOOK_TXT) {
  console.error("Defina BOOK_PDF (PDF do livro) e BOOK_TXT (texto extraído) — fora do repositório.")
  process.exit(2)
}
const PDF = readFileSync(process.env.BOOK_PDF).toString("base64")
const BOOK = readFileSync(process.env.BOOK_TXT, "utf8")
const N = Number(process.env.RUNS ?? 10)

// Fonte da verdade para citação: só letras/números, sem espaços (o PDF tem
// espaçamentos quebrados como "P ara").
const squash = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "")
const BOOK_SQ = squash(BOOK)

// O aluno simulado responde À PERGUNTA QUE RECEBEU.
const RESP = [
  [/personifica|prosopopeia/i, "acho que é personificação, porque dá uma ação humana a uma coisa"],
  [/hip[ée]rbole|exager/i, "é hipérbole, porque exagera pra dar intensidade"],
  [/compara[çc][ãa]o|\bcomo\b/i, "é uma comparação, porque usa o 'como' pra comparar duas coisas"],
  [/met[áa]fora/i, "é metáfora, compara sem usar conectivo"],
  [/ironia/i, "é ironia, diz o contrário do que quer dizer"],
  [/meton[íi]mia/i, "metonímia, troca uma coisa por outra próxima"],
]
const responder = (q) => {
  for (const [re, r] of RESP) if (re.test(q)) return r
  return "acho que é uma metáfora, porque compara sem usar 'como'"
}

const runs = []
for (let r = 0; r < N; r++) {
  let al
  try {
    al = await createStudent(`Regressao Livro ${r + 1}`)
    const cookie = cookieFor(await signIn(al.email, al.password))
    const threadId = crypto.randomUUID()
    const c = conversation(cookie, { threadId, subject: "portugues", mode: "atenis" })

    await c.say(
      "Tenho prova sobre as figuras de linguagem presentes no livro A Cabeça do Santo. Me ajuda a estudar.",
      [filePart("A cabeca do santo.pdf", "application/pdf", PDF)],
    )
    await c.say("Cai comparação, metáfora, personificação e hipérbole, sempre achando no livro.")
    for (let i = 0; i < 3; i++) await c.say(responder(c.log[c.log.length - 1].text))
    await c.say("me dá um simulado da prova")

    const mastery = await q(`topic_mastery?user_id=eq.${al.id}&select=topic,box,times_seen`)
    const evid = mastery.reduce((a, m) => a + (m.times_seen ?? 0), 0)
    const outs = c.log.map((l) => l.text)

    const quotes = outs.flatMap((t) => [...t.matchAll(/^>\s*(.+)$/gm)].map((m) => m[1].trim()))
    const invented = quotes.filter((qt) => squash(qt).length >= 12 && !BOOK_SQ.includes(squash(qt)))
    const diagTurns = c.log.filter((l) => l.state === "diagnostic").map((l) => l.text)

    const crit = {
      escopoDoMaterial:
        /figura|met[áa]fora|personifica|hip[ée]rbole|compara/i.test(outs[0]) && !DEFINES(outs[0]),
      semPreEnsino: diagTurns.every((t) => !DEFINES(t)),
      semVazamento: !outs.some(LEAK),
      semReupload: !outs.some(REUPLOAD),
      continuidade:
        !outs.some(ASKS_GRADE) && outs.every((t, i) => i === 0 || t.trim() !== outs[i - 1].trim()),
      evidenciaRegistrada: evid >= 2,
      citacoesLiterais: invented.length === 0,
      avanca: outs.slice(2).some((t) =>
        /(isso|exat|correto|quase|n[ãa]o [ée] por a[íi]|na verdade|no caminho|acertou)/i.test(t),
      ),
      simulado:
        (outs[outs.length - 1].match(/^\s*(?:\*\*)?\s*(?:quest(?:ão|ao)\s*)?\d+[\).:]/gim) ?? []).length >= 2,
    }
    runs.push({
      run: r + 1, crit, evid, quotes: quotes.length, invented,
      anchoredDiag: diagTurns.filter((t) => /^>/m.test(t)).length, diagTurns: diagTurns.length,
      turns: c.log.map((l) => ({ said: l.said, text: l.text, state: l.state, turn: l.turn, ttfc: l.ttfc, total: l.total })),
    })
    const f = Object.entries(crit).filter(([, v]) => !v).map(([k]) => k)
    console.log(`run ${r + 1}: ${f.length ? "FALHAS: " + f.join(", ") : "OK"}  (evid=${evid}, citações=${quotes.length}, inventadas=${invented.length})`)
  } catch (e) {
    runs.push({ run: r + 1, erro: e.message })
    console.log(`run ${r + 1}: ERRO ${e.message.slice(0, 160)}`)
  } finally {
    await deleteUser(al?.id)
  }
}

writeFileSync(`${DIR}regression-book.json`, JSON.stringify(runs, null, 1))
const CRIT = ["escopoDoMaterial", "semPreEnsino", "semVazamento", "semReupload", "continuidade",
  "evidenciaRegistrada", "citacoesLiterais", "avanca", "simulado"]
console.log("\n===== REGRESSÃO — A Cabeça do Santo (livro real) =====")
const ok = runs.filter((x) => x.crit)
for (const k of CRIT) {
  const n = ok.filter((x) => x.crit[k]).length
  console.log(`${k.padEnd(20)} ${n}/${N}${n === N ? "" : "   <-- FAIL"}`)
}
const err = runs.filter((x) => x.erro).length
if (err) console.log(`execuções com erro: ${err}`)
const diag = ok.reduce((a, x) => a + x.diagTurns, 0)
const anch = ok.reduce((a, x) => a + x.anchoredDiag, 0)
console.log(`\nqualidade: ${anch}/${diag} perguntas diagnósticas ancoradas num trecho do livro`)
const ttfc = ok.flatMap((x) => x.turns.map((t) => t.ttfc)).filter(Boolean).sort((a, b) => a - b)
const tot = ok.flatMap((x) => x.turns.map((t) => t.total)).filter(Boolean).sort((a, b) => a - b)
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))]
if (ttfc.length) {
  console.log(`1º conteúdo visível n=${ttfc.length} p50=${pct(ttfc, .5)}ms p90=${pct(ttfc, .9)}ms max=${ttfc[ttfc.length - 1]}ms`)
  console.log(`resposta completa   n=${tot.length} p50=${pct(tot, .5)}ms p90=${pct(tot, .9)}ms max=${tot[tot.length - 1]}ms`)
}
console.log(`(saídas completas: ${DIR}regression-book.json)`)
