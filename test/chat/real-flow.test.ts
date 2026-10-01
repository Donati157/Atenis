// test/chat/real-flow.test.ts
//
// Reproduz o CASO REAL de produção chamando o route handler de verdade e
// capturando o payload que chega ao modelo.
//
// Os testes antigos faziam grep no texto do prompt — provavam que o prompt
// PEDIA algo, não que o sistema FAZIA. Aqui observamos o payload real.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { simulateReadableStream } from "ai"

interface Capture {
  system?: string
  prompt?: unknown[]
}
const captured: Capture[] = []
let dbCalls: string[] = []
let dbLatencyMs = 0
let masteryRows: Array<Record<string, unknown>> = []
let currentUser: { id: string } | null = { id: "aluno-teste" }

vi.mock("@ai-sdk/openai", () => ({
  openai: () => ({
    specificationVersion: "v2" as const,
    provider: "mock",
    modelId: "mock-model",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("doGenerate não usado")
    },
    doStream: async (options: Record<string, unknown>) => {
        captured.push({
          system: (options.prompt as Array<{ role: string; content: unknown }>)
            .filter((m) => m.role === "system")
            .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
            .join("\n\n"),
          prompt: options.prompt as unknown[],
        })
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "1" },
              { type: "text-delta", id: "1", delta: "ok" },
              { type: "text-end", id: "1" },
              {
                type: "finish",
                finishReason: "stop",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              },
            ],
          }),
        }
    },
  }),
}))

vi.mock("@/lib/supabase/server", () => {
  const delay = async () => {
    if (dbLatencyMs > 0) await new Promise((r) => setTimeout(r, dbLatencyMs))
  }
  const makeTable = (name: string) => {
    dbCalls.push(name)
    const data = async () => {
      await delay()
      if (name === "profiles")
        return { data: { grade_level: "11th_grade", full_name: "Pedro" }, error: null }
      if (name === "topic_mastery") return { data: masteryRows, error: null }
      return { data: [], error: null }
    }
    const chain: Record<string, unknown> = {}
    const thenable = () =>
      Object.assign(chain, { then: (r: (v: unknown) => void) => data().then(r) })
    for (const m of ["select", "eq", "order", "limit", "lte"]) chain[m] = () => thenable()
    chain.maybeSingle = data
    chain.insert = async () => { await delay(); return { error: null } }
    chain.upsert = async () => { await delay(); return { error: null } }
    chain.then = (r: (v: unknown) => void) => data().then(r)
    return chain
  }
  return {
    createClient: async () => ({
      auth: {
        getUser: async () => {
          dbCalls.push("auth.getUser")
          await delay()
          return { data: { user: currentUser }, error: null }
        },
      },
      from: (n: string) => makeTable(n),
    }),
  }
})

vi.mock("@/lib/adaptive/evidence", () => ({
  recordEvidence: async () => ({ ok: true, box: 1, recorded: true }),
}))

const { POST } = await import("../../app/api/chat/route")

// PDF minúsculo e válido, com um marcador procurável.
const PDF_MARKER = "MARCADOR_CABECA_DO_SANTO"
const PDF_DATA_URL =
  "data:application/pdf;base64," + Buffer.from(`%PDF-1.4 ${PDF_MARKER}`).toString("base64")

function userMsg(id: string, text: string, withFile = false) {
  const parts: Array<Record<string, unknown>> = [{ type: "text", text }]
  if (withFile) {
    parts.push({
      type: "file",
      mediaType: "application/pdf",
      url: PDF_DATA_URL,
      filename: "A cabeça do santo, de Socorro Acioli.pdf",
    })
  }
  return { id, role: "user", parts }
}
const botMsg = (id: string, text: string) => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
})

async function call(messages: unknown[], body: Record<string, unknown> = {}) {
  const res = await POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages, threadId: "thread-1", ...body }),
    }),
  )
  // drena o stream pra onFinish rodar
  await res.text()
  return res
}

beforeEach(() => {
  captured.length = 0
  dbCalls = []
  dbLatencyMs = 0
  masteryRows = []
  currentUser = { id: "aluno-teste" }
})

const sysOf = (i = 0) => captured[i]?.system ?? ""
function fileParts(i = 0): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const m of (captured[i]?.prompt ?? []) as Array<{ content: unknown }>) {
    if (Array.isArray(m.content)) {
      for (const p of m.content as Array<Record<string, unknown>>) {
        if (p.type === "file") out.push(p)
      }
    }
  }
  return out
}

describe("CASO REAL — multi-turn com PDF anexado", () => {
  it("turno 1: objetivo vago → fase DESCOBERTA, e o PDF chega ao modelo", async () => {
    await call([userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true)])
    expect(sysOf()).toMatch(/FASE: DESCOBERTA/)
    expect(fileParts()).toHaveLength(1)
  })

  it("turno 2: objetivo fica específico → fase DIAGNÓSTICO", async () => {
    await call([
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte ou aspecto do livro?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
    ])
    expect(sysOf()).toMatch(/FASE: DIAGN(Ó|O)STICO/)
  })

  it("turnos 3 e 4 ('sim', 'vamos começar'): o PDF AINDA chega ao modelo", async () => {
    const history = [
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte do livro?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
      botMsg("a2", "Vamos ver o que você reconhece..."),
      userMsg("m3", "sim"),
      botMsg("a3", "..."),
      userMsg("m4", "Ok, vamos começar"),
    ]
    await call(history)
    expect(fileParts(), "PDF precisa continuar disponível no turno 4").toHaveLength(1)
    const raw = JSON.stringify(captured[0]?.prompt ?? [])
    expect(raw).toContain(Buffer.from(`%PDF-1.4 ${PDF_MARKER}`).toString("base64").slice(0, 20))
  })

  it("'sim' / 'vamos começar' NÃO voltam para DESCOBERTA", async () => {
    await call([
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
      botMsg("a2", "..."),
      userMsg("m3", "sim"),
    ])
    expect(sysOf(), "'sim' não pode reiniciar discovery").not.toMatch(/FASE: DESCOBERTA/)
  })
})

describe("tamanho do payload", () => {
  it("mede o system prompt e o custo do PDF por turno", async () => {
    await call([userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true)])
    const sys = sysOf()
    const promptBytes = JSON.stringify(captured[0]?.prompt ?? []).length
    console.log(`\n  [MEDIDA] system prompt: ${sys.length} chars (~${Math.round(sys.length / 4)} tokens)`)
    console.log(`  [MEDIDA] payload de mensagens: ${promptBytes} bytes`)
    console.log(`  [MEDIDA] queries ao banco antes do modelo: ${dbCalls.length} → ${dbCalls.join(", ")}\n`)
    expect(sys.length).toBeGreaterThan(0)
  })
})

describe("contrato da fase chega ao modelo", () => {
  it("DIAGNÓSTICO proíbe explicar/listar os conceitos avaliados", async () => {
    await call([
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
    ])
    const sys = sysOf()
    expect(sys).toMatch(/PROIBIDO NESTA RESPOSTA/)
    expect(sys).toMatch(/Explicar, listar ou definir os conceitos/)
    expect(sys).toMatch(/Terminar sem uma pergunta avaliativa/)
  })

  it("o prompt NÃO manda mais explicar direto quando há tópico específico", async () => {
    // Era isto que ensinava o bug: o BASE_SYSTEM trazia um exemplo mandando
    // responder "[explicação direta]" assim que o aluno dá um tópico.
    await call([userMsg("m1", "me ajuda com figuras de linguagem no livro")])
    expect(sysOf()).not.toMatch(/\[explicação direta\]/)
    expect(sysOf()).toMatch(/QUEM decide o que fazer com o tópico é a FASE/)
  })

  it("ENSINO + PRÁTICA exige exercício e proíbe 'quer continuar?'", async () => {
    masteryRows = [
      { subject: "Português", topic: "figuras de linguagem", box: 1, times_seen: 3,
        times_correct: 1, last_seen: new Date().toISOString(), next_review: null },
    ]
    await call([userMsg("m1", "me ajuda com figuras de linguagem no livro")])
    const sys = sysOf()
    expect(sys).toMatch(/FASE: ENSINO \+ PR(Á|A)TICA/)
    expect(sys).toMatch(/UM exercício/)
    expect(sys).toMatch(/quer continuar\?/)
  })

  it("acerto consistente leva à verificação de prontidão, não a repetir aula", async () => {
    masteryRows = [
      { subject: "Português", topic: "figuras de linguagem", box: 4, times_seen: 6,
        times_correct: 6, last_seen: new Date().toISOString(), next_review: null },
    ]
    await call([userMsg("m1", "me ajuda com figuras de linguagem no livro")])
    expect(sysOf()).toMatch(/FASE: (VERIFICAÇÃO DE PRONTIDÃO|PRONTO)/)
  })

  it("a fase é a penúltima camada — só o idioma vem depois", async () => {
    await call([userMsg("m1", "me ajuda com figuras de linguagem no livro")])
    const sys = sysOf()
    const iFase = sys.indexOf("## FASE PEDAGÓGICA DESTA RESPOSTA")
    const iIdioma = sys.indexOf("## IDIOMA DA RESPOSTA")
    const iMetodo = sys.indexOf("## MÉTODO ATENIS")
    expect(iFase).toBeGreaterThan(iMetodo)
    expect(iIdioma).toBeGreaterThan(iFase)
  })
})

describe("idioma", () => {
  const langOf = (s: string) =>
    /PORTUGU/.test(s) ? "pt" : /INGL(Ê|E)S|ENGLISH/.test(s) ? "en" : /ESPA(Ñ|N)OL|SPANISH/.test(s) ? "es" : "?"

  it("PT → PT", async () => {
    await call([userMsg("m1", "me ajuda a estudar figuras de linguagem")])
    expect(langOf(sysOf())).toBe("pt")
  })

  it("EN → EN", async () => {
    await call([userMsg("m1", "help me study figures of speech for my test")])
    expect(langOf(sysOf())).toBe("en")
  })

  it("ES → ES", async () => {
    await call([userMsg("m1", "necesito estudiar las figuras literarias del libro")])
    expect(langOf(sysOf())).toBe("es")
  })

  it("resposta curta preserva o idioma da conversa", async () => {
    await call([
      userMsg("m1", "help me study figures of speech for my test"),
      botMsg("a1", "Let's see what you recognize."),
      userMsg("m2", "yes"),
    ])
    expect(langOf(sysOf()), "'yes' não pode virar português").toBe("en")
  })
})

describe("segurança e streaming (sem regressão)", () => {
  it("sem sessão → 401 e nenhuma chamada ao modelo", async () => {
    currentUser = null
    const res = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [userMsg("m1", "oi")], threadId: "t" }),
      }),
    )
    expect(res.status).toBe(401)
    expect(captured).toHaveLength(0)
  })

  it("a resposta é um stream SSE e expõe o thread id", async () => {
    const res = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [userMsg("m1", "oi")], threadId: "thread-1" }),
      }),
    )
    expect(res.headers.get("content-type")).toMatch(/event-stream/)
    expect(res.headers.get("x-thread-id")).toBe("thread-1")
    expect(res.headers.get("server-timing")).toMatch(/total_before_stream/)
    await res.text()
  })

  it("a persistência NÃO bloqueia o início do stream", async () => {
    dbLatencyMs = 60 // 2 escritas × 60 ms ficariam no caminho crítico antes
    const t0 = performance.now()
    const res = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [userMsg("m1", "oi")], threadId: "thread-1" }),
      }),
    )
    const untilHeaders = performance.now() - t0
    await res.text()
    // Leituras em paralelo = ~1 RTT; escritas saíram do caminho crítico.
    expect(untilHeaders, `levou ${Math.round(untilHeaders)} ms`).toBeLessThan(60 * 4)
  })
})

describe("'sim' não é resposta à questão diagnóstica", () => {
  it("o modelo é instruído a NÃO entregar a própria resposta", async () => {
    await call([
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
      botMsg("a2", "Que figura aparece em 'dormia como um bicho velho'?"),
      userMsg("m3", "sim"),
    ])
    const sys = sysOf()
    expect(sys).toMatch(/O ALUNO AINDA NÃO RESPONDEU/)
    expect(sys).toMatch(/NÃO\*\* responda a própria pergunta/)
    expect(sys).toMatch(/Reapresente a MESMA questão/)
  })

  it("quando o aluno RESPONDE de verdade, o aviso não aparece", async () => {
    await call([
      userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true),
      botMsg("a1", "Qual parte?"),
      userMsg("m2", "sobre as figuras de linguagem presentes no livro"),
      botMsg("a2", "Que figura aparece aqui?"),
      userMsg("m3", "acho que é uma comparação porque usa 'como'"),
    ])
    expect(sysOf()).not.toMatch(/O ALUNO AINDA NÃO RESPONDEU/)
  })
})
