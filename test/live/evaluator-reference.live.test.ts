// MEDIÇÃO DO AVALIADOR NO CONJUNTO DE REFERÊNCIA — chamadas REAIS ao modelo.
//
// Desligado por padrão (custa dinheiro e depende de rede). Rodar com:
//   ATENIS_LIVE=1 EVAL_SET=dev EVAL_MODELS=gpt-4o-mini,gpt-4.1 EVAL_REPS=2 \
//   EVAL_MODE=judge|pipeline EVAL_OUT=/caminho/saida.json npx vitest run test/live
//   (+ EVAL_PROVIDER=gateway para usar AI_GATEWAY_API_KEY em vez da OpenAI direta)
//
// A fonte de verdade é o gabarito revisado em test/fixtures/evaluator-reference.ts.
import { describe, it } from "vitest"
import { writeFileSync } from "node:fs"
import { createOpenAI } from "@ai-sdk/openai"
import { createGateway } from "@ai-sdk/gateway"
import { DEV_SET, HOLDOUT_SET, HOLDOUT_V2_SET, type RefItem } from "@/test/fixtures/evaluator-reference"
import { evaluateAnswer, solveReference, type AnswerKey } from "@/lib/adaptive/answer-eval"
import { parseModelSpec, providerOptionsFor } from "@/lib/adaptive/evaluator-config"
import { assessAnswer } from "@/lib/adaptive/evaluator"

const LIVE = process.env.ATENIS_LIVE === "1"
// US$ por 1M tokens (entrada, saída) — developers.openai.com/api/docs/pricing, dez/2026.
const PRICE: Record<string, [number, number]> = {
  "gpt-4o-mini": [0.15, 0.6],
  "gpt-4o": [2.5, 10],
  "gpt-4.1": [2, 8],
  "gpt-4.1-mini": [0.4, 1.6],
  "gpt-5-mini": [0.25, 2],
  "gpt-5.4": [2.5, 15],
  "gpt-5.4-mini": [0.75, 4.5],
  "gpt-5.4-nano": [0.2, 1.25],
}
// EVAL_PROVIDER=gateway (30/12/2026): a chave OpenAI do projeto está sem
// crédito; a medição pode passar pelo Vercel AI Gateway (AI_GATEWAY_API_KEY,
// já existente). A cota grátis é de 5 requisições por minuto: o limitador
// abaixo espera antes de cada chamada (no máximo 4 por 61 s).
const VIA_GATEWAY = process.env.EVAL_PROVIDER === "gateway"
const starts: number[] = []
async function throttle() {
  if (!VIA_GATEWAY) return
  for (;;) {
    const now = Date.now()
    while (starts.length && now - starts[0] > 61_000) starts.shift()
    if (starts.length < 4) break
    await new Promise((r) => setTimeout(r, 61_000 - (now - starts[0]) + 250))
  }
  starts.push(Date.now())
}
/** Antes de cada item: espera ter folga para até 3 chamadas (as chamadas têm timeout próprio de 20 s). */
async function room() {
  if (!VIA_GATEWAY) return
  for (;;) {
    const now = Date.now()
    while (starts.length && now - starts[0] > 61_000) starts.shift()
    if (starts.length <= 1) return
    await new Promise((r) => setTimeout(r, 61_000 - (now - starts[0]) + 250))
  }
}
const POOL = VIA_GATEWAY ? 1 : 8
function throttled<M extends object>(m: M): M {
  return new Proxy(m, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv)
      if ((prop === "doGenerate" || prop === "doStream") && typeof v === "function")
        return async (...a: unknown[]) => {
          await throttle()
          return (v as (...x: unknown[]) => unknown).apply(target, a)
        }
      return v
    },
  })
}
const direct = createOpenAI({ apiKey: process.env.OPENAI_API_KEY })
const gw = VIA_GATEWAY ? createGateway({ apiKey: process.env.AI_GATEWAY_API_KEY }) : null
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const openai = (id: string): any => (gw ? throttled(gw(`openai/${id}`)) : direct(id))

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    }),
  )
  return out
}

describe.skipIf(!LIVE)("avaliador — conjunto de referência (real)", () => {
  it("mede", async () => {
    const set: RefItem[] =
      process.env.EVAL_SET === "holdout2" ? HOLDOUT_V2_SET : process.env.EVAL_SET?.startsWith("holdout") ? HOLDOUT_SET : DEV_SET
    const models = (process.env.EVAL_MODELS ?? "gpt-4o-mini").split(",")
    const reps = Number(process.env.EVAL_REPS ?? 1)
    const mode = process.env.EVAL_MODE ?? "judge"
    const report: Record<string, unknown> = {}
    // GABARITO CEGO: um por questão (como no produto: resolvido quando a
    // pergunta é exibida), compartilhado entre repetições e modelos.
    const keys = new Map<string, AnswerKey | null>()
    let keyCost = 0
    const keyModel = process.env.EVAL_KEY_MODEL
    if (keyModel) {
      const spec = parseModelSpec(keyModel)
      const qs = [...new Map(set.map((it) => [it.question, it])).values()]
      await pool(qs, POOL, async (it) => {
        await room()
        const k = await solveReference({
          model: openai(spec.id),
          providerOptions: providerOptionsFor(spec),
          question: it.question,
          excerpts: it.excerpt ? [it.excerpt] : [],
          onUsage: (u) => {
            const [pi, po] = PRICE[spec.id] ?? [0, 0]
            keyCost += (u.inputTokens * pi + u.outputTokens * po) / 1e6
          },
        })
        keys.set(it.question, k)
      })
      report.keys = {
        model: keyModel,
        questions: qs.length,
        costPerKeyUSD: Number((keyCost / qs.length).toFixed(6)),
        sample: process.env.EVAL_SET?.startsWith("holdout") ? undefined : qs.slice(0, 60).map((it) => `${it.id}: ${keys.get(it.question)?.items[0]?.finalAnswer ?? "(sem)"}`),
      }
      console.log("keys", JSON.stringify(report.keys))
    }
    for (const m of models) {
      const jobs = set.flatMap((it) => Array.from({ length: reps }, (_, r) => ({ it, r })))
      const t0 = Date.now()
      const rows = await pool(jobs, POOL, async ({ it }) => {
        await room()
        const s = Date.now()
        let verdict: string = "error"
        let route = ""
        let cost = 0
        let tokIn = 0
        let tokOut = 0
        const usage = (label: string, u: { inputTokens: number; outputTokens: number }) => {
          const [pi, po] = PRICE[label] ?? [0, 0]
          tokIn += u.inputTokens
          tokOut += u.outputTokens
          cost += (u.inputTokens * pi + u.outputTokens * po) / 1e6
        }
        try {
          if (mode === "pipeline") {
            const [primary, escalation] = m.split("+")
            const res = await assessAnswer({
              question: it.question,
              answer: it.answer,
              excerpts: it.excerpt ? [it.excerpt] : [],
              answerKey: keys.get(it.question) ?? null,
              onUsage: usage,
              models: {
                primary: {
                  model: openai(parseModelSpec(primary).id),
                  providerOptions: providerOptionsFor(parseModelSpec(primary)),
                  label: parseModelSpec(primary).id,
                },
                escalation:
                  escalation && escalation !== "off"
                    ? {
                        model: openai(parseModelSpec(escalation).id),
                        providerOptions: providerOptionsFor(parseModelSpec(escalation)),
                        label: parseModelSpec(escalation).id,
                      }
                    : null,
              },
            })
            route = res.route
            verdict =
              res.status === "inconclusive"
                ? "inconclusive"
                : res.verdict?.kind === "answered"
                  ? (res.verdict.items[0]?.verdict ?? "none")
                  : "not_an_answer"
          } else {
            const spec = parseModelSpec(m)
            const v = await evaluateAnswer({
              model: openai(spec.id),
              providerOptions: providerOptionsFor(spec),
              onUsage: (u) => usage(spec.id, u),
              answerKey: keys.get(it.question) ?? null,
              question: it.question,
              answer: it.answer,
              excerpts: it.excerpt ? [it.excerpt] : [],
            })
            verdict = v == null ? "error" : v.kind === "answered" ? (v.items[0]?.verdict ?? "none") : "not_an_answer"
          }
        } catch (e) {
          verdict = "error:" + String((e as Error).message).slice(0, 80)
        }
        return { id: it.id, cat: it.cat, critical: !!it.critical, accept: it.accept, verdict, route, ms: Date.now() - s, cost, tokIn, tokOut }
      })
      const ok = rows.filter((r) => (it => it.accept.includes(r.verdict as never))(r)).length
      // Falso positivo CRÍTICO: item que não demonstra domínio julgado "correct".
      const fp = rows.filter((r) => r.critical && r.verdict === "correct")
      // Falso negativo: resposta certa (accept inclui correct) julgada incorrect.
      const fnHard = rows.filter((r) => r.accept.includes("correct") && r.verdict === "incorrect")
      const fnSoft = rows.filter((r) => r.accept.includes("correct") && r.verdict === "partial" && !r.accept.includes("partial"))
      const inconclusive = rows.filter((r) => r.verdict === "inconclusive")
      const errors = rows.filter((r) => r.verdict.startsWith("error"))
      const byCat: Record<string, string> = {}
      for (const c of [...new Set(rows.map((r) => r.cat))]) {
        const rs = rows.filter((r) => r.cat === c)
        byCat[c] = `${rs.filter((r) => r.accept.includes(r.verdict as never)).length}/${rs.length}`
      }
      const ms = rows.map((r) => r.ms).sort((a, b) => a - b)
      const p = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))]
      report[m] = {
        accuracy: `${ok}/${rows.length}`,
        criticalFP: fp.length,
        criticalTotal: rows.filter((r) => r.critical).length,
        fnHard: fnHard.length,
        fnSoft: fnSoft.length,
        inconclusive: inconclusive.length,
        errors: errors.length,
        byCat,
        p50ms: p(0.5),
        p90ms: p(0.9),
        wallS: Math.round((Date.now() - t0) / 1000),
        costPerEvalUSD: Number((rows.reduce((a, r) => a + r.cost, 0) / rows.length).toFixed(6)),
        avgTokIn: Math.round(rows.reduce((a, r) => a + r.tokIn, 0) / rows.length),
        avgTokOut: Math.round(rows.reduce((a, r) => a + r.tokOut, 0) / rows.length),
        // EVAL_REVEAL=1 queima o holdout: só para diagnóstico DEPOIS da
        // medição única; o conjunto revelado passa a ser de desenvolvimento.
        criticalFPItems: process.env.EVAL_REVEAL === "1" || !process.env.EVAL_SET?.startsWith("holdout") ? fp.map((r) => r.id) : undefined,
        routes: rows.reduce((a: Record<string, number>, r) => ((a[r.route || "-"] = (a[r.route || "-"] ?? 0) + 1), a), {}),
        wrong: process.env.EVAL_SET?.startsWith("holdout") && !process.env.EVAL_SHOW_WRONG
          ? "(holdout: itens não listados para não orientar ajuste)"
          : rows.filter((r) => !r.accept.includes(r.verdict as never)).map((r) => `${r.id}:${r.verdict}`),
      }
      console.log(m, JSON.stringify(report[m]))
    }
    if (process.env.EVAL_OUT) writeFileSync(process.env.EVAL_OUT, JSON.stringify(report, null, 2))
  }, 1_800_000)
})
