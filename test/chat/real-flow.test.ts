// test/chat/real-flow.test.ts
//
// Reproduz o CASO REAL de produção chamando o route handler de verdade e
// capturando o payload que chega ao modelo.
//
// Os testes antigos faziam grep no texto do prompt — provavam que o prompt
// PEDIA algo, não que o sistema FAZIA. Aqui observamos o payload real.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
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

// O caminho de DIAGNÓSTICO usa generateObject (doGenerate); os demais usam
// streamText (doStream). O mock cobre os dois e registra qual foi usado.
const objectCalls: Array<{ system?: string; prompt?: unknown[] }> = []
let objectShouldFail = false
// Representação estruturada (confusão). null → o mock devolve um objeto que
// não é representação, e a rota cai no texto livre (caminho de reserva).
let repPayload: Record<string, unknown> | null = null

vi.mock("@ai-sdk/openai", () => ({
  openai: () => ({
    specificationVersion: "v2" as const,
    provider: "mock",
    modelId: "mock-model",
    supportedUrls: {},
    doGenerate: async (options: Record<string, unknown>) => {
      const promptArr = options.prompt as Array<{ role: string; content: unknown }>
      objectCalls.push({
        system: promptArr
          .filter((m) => m.role === "system")
          .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
          .join("\n\n"),
        prompt: promptArr,
      })
      if (objectShouldFail) throw new Error("falha simulada do generateObject")
      // Responde conforme o schema pedido: diagnóstico ou análise de material.
      const sys = objectCalls[objectCalls.length - 1]?.system ?? ""
      const payload = repPayload && /NÃO ENTENDEU a explicação anterior/.test(sys)
        ? repPayload
        : /analisa o material/i.test(sys)
        ? {
            summary: "Cobre figuras de linguagem em A Cabeça do Santo.",
            concepts: ["figuras de linguagem", "narrador"],
            skills: ["identificar metáfora", "identificar anáfora"],
            vocabulary: ["metáfora"],
            questionStyle: "dissertativa curta",
            depth: "identificar e justificar o efeito",
            excerpts: ["A cidade dormia como um bicho velho."],
            scopingQuestion: "Qual desses pontos cai na sua prova?",
          }
        : {
            question: "Que figura de linguagem aparece em 'dormia como um bicho velho' e que efeito ela produz?",
            anchorIndex: 0,
            skill: "identificar figura de linguagem",
          }
      return {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        warnings: [],
      }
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
  reviseEvidence: async () => ({ ok: true, box: 2 }),
}))

// Cache da análise de material: controlado pelo teste.
let cachedAnalysis: Record<string, unknown> | null = null
vi.mock("@/lib/adaptive/material", async (orig) => {
  const actual = await orig<typeof import("@/lib/adaptive/material")>()
  return {
    ...actual,
    loadMaterialAnalysis: async () => cachedAnalysis,
    saveMaterialAnalysis: async () => true,
  }
})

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
  objectCalls.length = 0
  objectShouldFail = false
  cachedAnalysis = null
  dbCalls = []
  dbLatencyMs = 0
  masteryRows = []
  currentUser = { id: "aluno-teste" }
})

const sysOf = (i = 0) => captured[i]?.system ?? ""
const objSysOf = (i = 0) => objectCalls[i]?.system ?? ""
function filePartsIn(prompt: unknown[] | undefined): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const m of (prompt ?? []) as Array<{ content: unknown }>) {
    if (Array.isArray(m.content)) {
      for (const p of m.content as Array<Record<string, unknown>>) {
        if (p.type === "file") out.push(p)
      }
    }
  }
  return out
}

const ANALYSIS = {
  summary: "Cobre figuras de linguagem em A Cabeça do Santo.",
  concepts: ["figuras de linguagem"],
  skills: ["identificar metáfora", "identificar anáfora"],
  vocabulary: ["metáfora"],
  questionStyle: "dissertativa curta",
  depth: "identificar e justificar",
  excerpts: ["A cidade dormia como um bicho velho."],
  scopingQuestion: "Qual desses pontos cai na sua prova?",
}

const T1 = () => userMsg("m1", "me ajuda a estudar sobre minha prova do livro", true)
const T2 = () => userMsg("m2", "sobre as figuras de linguagem presentes no livro")

// ───────────────────────── 3 e 4: DIAGNÓSTICO ESTRUTURAL ─────────────────
describe("diagnóstico é estrutural, não um pedido ao modelo", () => {
  it("na fase DIAGNÓSTICO o texto NÃO é escrito pelo modelo", async () => {
    cachedAnalysis = ANALYSIS
    const res = await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    expect(res.headers.get("x-atenis-phase")).toBe("diagnostic-structured")
    // Nenhuma chamada de texto livre aconteceu neste turno.
    expect(captured, "streamText não pode ser usado no diagnóstico").toHaveLength(0)
    expect(objectCalls.length).toBeGreaterThan(0)
  })

  it("o schema não tem onde escrever explicação, aula ou gabarito", async () => {
    const { diagnosticQuestionSchema } = await import("../../lib/adaptive/diagnostic")
    const keys = Object.keys(diagnosticQuestionSchema.shape)
    expect(keys.sort()).toEqual(["anchorIndex", "question", "skill"])
    for (const proibido of [
      "explanation", "lesson", "definition", "concept",
      "correctAnswer", "answer", "feedback", "hint", "options",
    ]) {
      expect(keys, `campo proibido: ${proibido}`).not.toContain(proibido)
    }
  })

  it("mesmo se o modelo tentar explicar, não há campo que chegue ao aluno", async () => {
    cachedAnalysis = ANALYSIS
    const res = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: [T1(), botMsg("a1", "Qual parte?"), T2()],
          threadId: "thread-1",
        }),
      }),
    )
    const body = await res.text()
    // O texto entregue é montado pelo servidor a partir de question/anchor.
    expect(body).toContain("Que figura de linguagem aparece")
    for (const vazamento of ["Metáfora é", "Personificação é", "é uma figura de linguagem que"]) {
      expect(body).not.toContain(vazamento)
    }
  })

  it("se o diagnóstico estruturado falhar, o SERVIDOR monta a pergunta — nunca texto livre", async () => {
    cachedAnalysis = ANALYSIS
    objectShouldFail = true
    const res = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          messages: [T1(), botMsg("a1", "Qual parte?"), T2()],
          threadId: "thread-1",
        }),
      }),
    )
    const body = await res.text()
    // O modelo não escreveu uma linha neste turno.
    expect(captured, "não pode cair em streamText").toHaveLength(0)
    expect(body).toContain("quero ver o que você já reconhece")
    // Um dos templates do SERVIDOR (variam pelo tipo de questão — princípio 3).
    expect(body).toMatch(/Sobre .+[?]/)
    expect(body).not.toMatch(/é uma figura de linguagem/i)
  })

  it("tenta duas vezes antes de usar o fallback", async () => {
    cachedAnalysis = ANALYSIS
    objectShouldFail = true
    await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    expect(objectCalls.length).toBeGreaterThanOrEqual(2)
  })
})

describe("modelagem do escopo a partir do material", () => {
  it("material ainda não modelado → resposta de escopo MONTADA PELO SERVIDOR", async () => {
    cachedAnalysis = null
    const res = await call([T1()])
    expect(res.headers.get("x-atenis-phase")).toBe("material-scope-structured")
    // Texto livre não é usado neste turno: não há como virar aula.
    expect(captured).toHaveLength(0)
  })

  it("a resposta de escopo lista conteúdos e termina numa pergunta de recorte", async () => {
    const { renderMaterialScope } = await import("../../lib/adaptive/material")
    const out = renderMaterialScope(ANALYSIS as never, "pt")
    expect(out).toContain("- figuras de linguagem")
    expect(out.trim().endsWith("Qual desses pontos cai na sua prova?")).toBe(true)
    // Nenhuma definição é possível: o servidor só concatena campos.
    expect(out).not.toMatch(/é uma figura|significa|consiste em/i)
  })

  it("o escopo analisado entra no prompt dos turnos seguintes", async () => {
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "..."), userMsg("m2", "não entendi")])
    expect(sysOf()).toMatch(/O QUE O MATERIAL COBRE/)
    expect(sysOf()).toMatch(/identificar metáfora/)
  })

  it("separa CONTEÚDO de HABILIDADE", async () => {
    const { materialSummaryPrompt } = await import("../../lib/adaptive/material")
    const txt = materialSummaryPrompt(ANALYSIS)
    expect(txt).toMatch(/Habilidades cobradas: identificar metáfora/)
    expect(txt).toMatch(/Conteúdos: figuras de linguagem/)
  })
})

// ───────────────────────── 1: SOURCE BOUND ───────────────────────────────
describe("source-bound learning", () => {
  it("com material, a regra de fonte entra no prompt", async () => {
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "..."), userMsg("m2", "não entendi")])
    expect(sysOf()).toMatch(/MATERIAL DO ALUNO É A FONTE PRINCIPAL/)
    expect(sysOf()).toMatch(/NÃO COMPLETE LACUNAS EM SILÊNCIO/)
    expect(sysOf()).toMatch(/não está suficientemente sustentado/)
    expect(sysOf()).toMatch(/NUNCA invente citação/)
  })

  it("sem material, a regra de fonte NÃO entra (não é ruído)", async () => {
    await call([userMsg("m1", "me ajuda com figuras de linguagem")])
    expect(sysOf()).not.toMatch(/MATERIAL DO ALUNO É A FONTE PRINCIPAL/)
  })
})

// ───────────────────────── 15 e 16: CONFUSÃO ─────────────────────────────
describe("confusão não avança e troca representação", () => {
  for (const frase of ["não entendi", "como assim?", "I don't understand", "no entiendo"]) {
    it(`"${frase}" entra em REMEDIAÇÃO`, async () => {
      cachedAnalysis = ANALYSIS
      await call([T1(), botMsg("a1", "..."), T2(), botMsg("a2", "..."), userMsg("m3", frase)])
      expect(sysOf()).toMatch(/FASE: REMEDIAÇÃO/)
      expect(sysOf()).toMatch(/troque a REPRESENTAÇÃO/i)
      expect(sysOf()).toMatch(/não conta como erro/i)
    })
  }

  it("a representação escolhida pelo SERVIDOR é montada pelo servidor: tabela é tabela", async () => {
    // Medido no cenário real: pedida a tabela, o modelo escrevia texto corrido.
    cachedAnalysis = ANALYSIS
    repPayload = {
      concept: "metáfora",
      contrastWith: "comparação",
      rows: [
        { aspect: "Compara", a: "sem conectivo", b: "com 'como'" },
        { aspect: "Exemplo", a: "a vida é uma viagem", b: "forte como um touro" },
        { aspect: "Erro comum", a: "achar que precisa de 'como'", b: "chamar de metáfora" },
      ],
      example: "'Meu coração é um balão' → metáfora (sem 'como').",
      check: "Em 'seus olhos são duas estrelas', qual dos dois recursos aparece? Por quê?",
    }
    try {
      const res = await POST(
        new Request("http://localhost/api/chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messages: [T1(), botMsg("a1", "..."), T2(), botMsg("a2", "..."), userMsg("m3", "não entendi")],
            threadId: "thread-1",
          }),
        }),
      )
      const body = await res.text()
      expect(res.headers.get("x-atenis-phase")).toBe("representation-structured")
      expect(body).toContain("Vou explicar de outro jeito.")
      expect(body).toContain("| | metáfora | comparação |")
      expect(body).toContain("Sua vez, sem voltar à explicação:")
      expect(captured, "não pode cair em streamText").toHaveLength(0)
    } finally {
      repPayload = null
    }
  })

  it("representação incompleta cai no texto livre com a diretiva (reserva)", async () => {
    cachedAnalysis = ANALYSIS
    repPayload = { concept: "metáfora", rows: [], check: "" }
    try {
      await call([T1(), botMsg("a1", "..."), T2(), botMsg("a2", "..."), userMsg("m3", "não entendi")])
      expect(sysOf()).toMatch(/REPRESENTAÇÃO OBRIGATÓRIA/)
    } finally {
      repPayload = null
    }
  })

  it("confusão NÃO é tratada como resposta errada (não gera evidência)", async () => {
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "..."), T2(), botMsg("a2", "..."), userMsg("m3", "não entendi")])
    expect(sysOf()).toMatch(/não gera evidência|não move prontidão/i)
  })
})

// ───────────────────────── 17: CONTINUIDADE ──────────────────────────────
describe("continuidade", () => {
  it("'sim' e 'vamos começar' não reiniciam descoberta", async () => {
    cachedAnalysis = ANALYSIS
    for (const fala of ["sim", "Ok, vamos começar"]) {
      captured.length = 0
      objectCalls.length = 0
      const res = await call([T1(), botMsg("a1", "Qual parte?"), T2(), botMsg("a2", "..."), userMsg("m3", fala)])
      // Continua no diagnóstico estruturado, não volta pra descoberta.
      expect(res.headers.get("x-atenis-phase"), fala).toBe("diagnostic-structured")
      expect(sysOf()).not.toMatch(/FASE: DESCOBERTA/)
    }
  })

  it("'sim' não pede o material de novo — o modelo do material vai junto", async () => {
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "Qual parte?"), T2(), botMsg("a2", "..."), userMsg("m3", "sim")])
    // Com o material já modelado, o PDF é deixado de fora deste turno de
    // propósito (custava dezenas de segundos). O que importa é o material
    // continuar UTILIZÁVEL: resumo + trechos literais vão no prompt.
    expect(objSysOf()).toMatch(/TRECHOS DISPONÍVEIS/)
    expect(objSysOf()).toMatch(/A cidade dormia como um bicho velho/)
    expect(objSysOf()).toMatch(/escolha UM pelo índice/)
  })
})

// ───────────────────────── 29: ATTACHMENT MULTI-TURN ─────────────────────
describe("attachment multi-turn", () => {
  it("no turno 4 o material segue utilizável sem reupload", async () => {
    cachedAnalysis = ANALYSIS
    await call([
      T1(), botMsg("a1", "Qual parte?"), T2(), botMsg("a2", "..."),
      userMsg("m3", "sim"), botMsg("a3", "..."), userMsg("m4", "Ok, vamos começar"),
    ])
    const temPdf =
      filePartsIn(objectCalls[0]?.prompt).length + filePartsIn(captured[0]?.prompt).length > 0
    const temModelo = /Trechos literais do material/.test(objSysOf() + sysOf())
    expect(temPdf || temModelo, "material precisa estar disponível de alguma forma").toBe(true)
  })

  it("SEM análise em cache, o PDF bruto continua indo ao modelo", async () => {
    cachedAnalysis = null
    await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    // Sem modelo do material não há de onde tirar âncora: manda o PDF.
    const all = [...filePartsIn(objectCalls[0]?.prompt), ...filePartsIn(captured[0]?.prompt)]
    expect(all.length).toBeGreaterThan(0)
  })

  it("em turno de TEXTO (não diagnóstico) o PDF continua no payload", async () => {
    cachedAnalysis = ANALYSIS
    // As DUAS habilidades do material já têm evidência (o diagnóstico inicial
    // cobre os principais blocos antes de ensinar), e metáfora é lacuna →
    // fase de ENSINO, em texto livre.
    // Tópicos CANÔNICOS, montados pelas mesmas funções que a rota usa.
    const { resolveObjective } = await import("../../lib/adaptive/objective")
    const { evidenceTopic } = await import("../../lib/adaptive/thread-state")
    const obj = resolveObjective({ stored: null, fromClient: undefined, userTexts: ["me ajuda com metáfora no livro"] }).objective!
    masteryRows = [
      { subject: "Português", topic: evidenceTopic(obj, "identificar metáfora"), box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null },
      { subject: "Português", topic: evidenceTopic(obj, "identificar anáfora"), box: 2, times_seen: 2, times_correct: 1, last_seen: new Date().toISOString(), next_review: null },
    ]
    await call([userMsg("m1", "me ajuda com metáfora no livro", true)])
    expect(filePartsIn(captured[0]?.prompt).length).toBeGreaterThan(0)
  })
})

// ───────────────────────── 5, 6: KNOWLEDGE STATE / READINESS ─────────────
describe("knowledge state e readiness", () => {
  it("estados vêm da evidência, não de mensagens trocadas", async () => {
    const { summarize, stateFromBox } = await import("../../lib/adaptive/knowledge-state")
    expect(stateFromBox(5, 0)).toBe("UNTESTED")
    expect(stateFromBox(1, 3)).toBe("GAP")
    expect(stateFromBox(3, 3)).toBe("PARTIAL")
    expect(stateFromBox(4, 3)).toBe("MASTERED")
    expect(summarize([]).readiness).toBeNull()
  })

  it("readiness não sobe porque o aluno disse 'sim' ou 'entendi'", async () => {
    const { summarize } = await import("../../lib/adaptive/knowledge-state")
    const antes = summarize([])
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "..."), T2(), botMsg("a2", "..."), userMsg("m3", "sim"), botMsg("a3", "..."), userMsg("m4", "entendi")])
    // Nenhuma evidência foi registrada por mensagem de continuidade.
    expect(summarize([]).readiness).toBe(antes.readiness)
    expect(antes.readiness).toBeNull()
  })

  it("o prompt marca o que já é dominado pra não reensinar", async () => {
    masteryRows = [
      { subject: "Português", topic: "metáfora", box: 5, times_seen: 6, times_correct: 6, last_seen: new Date().toISOString(), next_review: null },
      { subject: "Português", topic: "anáfora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null },
    ]
    await call([userMsg("m1", "me ajuda com metáfora e anáfora no livro")])
    expect(sysOf()).toMatch(/DOMINADO \(não reensine\): metáfora/)
    expect(sysOf()).toMatch(/LACUNAS: anáfora/)
  })
})

// ───────────────────────── 14: MINI-LESSON + EXERCÍCIO ───────────────────
describe("mini-lição sempre vem com exercício", () => {
  it("fase de ensino exige exercício e proíbe devolver a condução", async () => {
    masteryRows = [
      { subject: "Português", topic: "anáfora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null },
    ]
    await call([userMsg("m1", "me ajuda com anáfora no livro")])
    expect(sysOf()).toMatch(/FASE: ENSINO \+ PRÁTICA/)
    expect(sysOf()).toMatch(/UM exercício/)
    expect(sysOf()).toMatch(/quer continuar\?/)
    expect(sysOf()).toMatch(/Ensino sem prática não gera evidência/)
  })
})

// ───────────────────────── 22, 23, 24: INTEGRAÇÃO E SIMULADO ─────────────
describe("integração e simulado", () => {
  const forte = (t: string, box: number) => ({
    subject: "Português", topic: t, box, times_seen: 6, times_correct: box >= 4 ? 6 : 2,
    last_seen: new Date().toISOString(), next_review: null,
  })

  it("habilidades firmes mas não combinadas → INTEGRAÇÃO, sem dizer a ferramenta", async () => {
    // "Firmes" = DOMINADAS (caixa 4). Antes a fixture usava caixa 3, que o
    // próprio stateFromBox classifica como PARCIAL — e o princípio 18 manda
    // integrar só DEPOIS de os conceitos isolados estarem dominados.
    masteryRows = [forte("metáfora", 4), forte("anáfora", 4), forte("hipérbole", 4)]
    await call([userMsg("m1", "me ajuda com metáfora, anáfora e hipérbole no livro")])
    expect(sysOf()).toMatch(/FASE: INTEGRAÇÃO/)
    expect(sysOf()).toMatch(/PROIBIDO:\*\* dizer qual ferramenta/)
  })

  it("prontidão >= 90% → SIMULADO no estilo do material, sem copiar questão", async () => {
    masteryRows = [forte("metáfora", 5), forte("anáfora", 5), forte("hipérbole", 5)]
    await call([userMsg("m1", "me ajuda com metáfora, anáfora e hipérbole no livro")])
    expect(sysOf()).toMatch(/FASE: SIMULADO/)
    expect(sysOf()).toMatch(/estilo do material/)
    expect(sysOf()).toMatch(/copiar literalmente questão protegida/)
    expect(sysOf()).toMatch(/NÃO reinicia o curso/)
  })

  it("erro no simulado vira intervenção cirúrgica, não reinício", async () => {
    masteryRows = [forte("metáfora", 5), forte("anáfora", 5), forte("hipérbole", 5)]
    await call([userMsg("m1", "me ajuda com metáfora, anáfora e hipérbole no livro")])
    expect(sysOf()).toMatch(/intervenção cirúrgica/)
    expect(sysOf()).toMatch(/diagnostique o TIPO/)
  })
})

// ───────────────────────── 7-11: TIPOS DE ERRO ───────────────────────────
describe("taxonomia de erro orienta a correção", () => {
  it("cada tipo tem conduta própria — erro de conta não vira aula de conceito", async () => {
    const { REMEDIATION } = await import("../../lib/adaptive/error-types")
    expect(REMEDIATION.CALCULATION).toMatch(/NÃO reensine o conceito/)
    expect(REMEDIATION.CONCEPTUAL).toMatch(/mini-lição completa/)
    expect(REMEDIATION.READING).toMatch(/leitura do enunciado/)
    expect(REMEDIATION.VOCABULARY).toMatch(/Faltou o termo, não a ideia/)
    expect(REMEDIATION.DISTRACTION).toMatch(/escorregou/)
    expect(REMEDIATION.INCOMPLETE).toMatch(/SÓ a continuação/)
  })

  it("erro recorrente é detectado a partir de 3 ocorrências", async () => {
    const { recurringErrorType } = await import("../../lib/adaptive/error-types")
    const e = (t: string) => ({ errorType: t as never })
    expect(recurringErrorType([e("READING"), e("READING")])).toBeNull()
    expect(recurringErrorType([e("READING"), e("READING"), e("READING")])).toBe("READING")
  })
})

// ───────────────────────── 18: PROGRESSÃO DE DIFICULDADE ─────────────────
describe("progressão de dificuldade", () => {
  it("sobe com acerto, desce com erro e não volta ao básico à toa", async () => {
    const { nextDifficulty } = await import("../../lib/adaptive/error-types")
    expect(nextDifficulty({ current: 1, lastCorrect: true, consecutiveCorrect: 1 })).toBe(2)
    expect(nextDifficulty({ current: 2, lastCorrect: true, consecutiveCorrect: 3 })).toBe(4)
    expect(nextDifficulty({ current: 4, lastCorrect: false, consecutiveCorrect: 0 })).toBe(3)
    expect(nextDifficulty({ current: 5, lastCorrect: true, consecutiveCorrect: 5 })).toBe(5)
  })
})

// ───────────────────────── 27: ISOLAMENTO DE OBJETIVO ────────────────────
describe("isolamento de objetivo", () => {
  it("evidência de outro tópico não conta como prontidão deste objetivo", async () => {
    masteryRows = [
      { subject: "Matemática", topic: "plano cartesiano", box: 5, times_seen: 9, times_correct: 9, last_seen: new Date().toISOString(), next_review: null },
    ]
    cachedAnalysis = ANALYSIS
    const res = await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    // Objetivo é figuras de linguagem: a mastery de plano cartesiano é
    // irrelevante, então ainda é diagnóstico.
    expect(res.headers.get("x-atenis-phase")).toBe("diagnostic-structured")
  })
})

// ───────────────────────── 28: IDIOMA ────────────────────────────────────
describe("idioma", () => {
  const langOf = (s: string) =>
    /PORTUGU/.test(s) ? "pt" : /INGL(Ê|E)S|ENGLISH/.test(s) ? "en" : /ESPA(Ñ|N)OL|SPANISH/.test(s) ? "es" : "?"

  it("PT → PT", async () => {
    masteryRows = [{ subject: "P", topic: "anáfora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null }]
    await call([userMsg("m1", "me ajuda a estudar anáfora no livro")])
    expect(langOf(sysOf())).toBe("pt")
  })

  it("EN → EN", async () => {
    masteryRows = [{ subject: "P", topic: "anaphora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null }]
    await call([userMsg("m1", "help me study anaphora from the book")])
    expect(langOf(sysOf())).toBe("en")
  })

  it("ES → ES", async () => {
    masteryRows = [{ subject: "P", topic: "anáfora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null }]
    await call([userMsg("m1", "necesito estudiar la anáfora del libro")])
    expect(langOf(sysOf())).toBe("es")
  })

  it("resposta curta preserva o idioma da conversa", async () => {
    cachedAnalysis = ANALYSIS
    await call([
      userMsg("m1", "help me study figures of speech from the book", true),
      botMsg("a1", "Which part?"),
      userMsg("m2", "about the figures of speech in the book"),
    ])
    expect(objSysOf()).toMatch(/\ben\b/)
  })
})

// ───────────────────────── 30: SEGURANÇA E STREAMING ─────────────────────
describe("sem regressão de auth, streaming e persistência", () => {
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
    expect(objectCalls).toHaveLength(0)
  })

  it("resposta é stream SSE com thread id e Server-Timing", async () => {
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
    dbLatencyMs = 60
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
    expect(untilHeaders, `levou ${Math.round(untilHeaders)} ms`).toBeLessThan(60 * 4)
  })
})

describe("tamanho do prompt no fluxo real", () => {
  it("mede o system prompt por fase", async () => {
    cachedAnalysis = ANALYSIS
    masteryRows = [{ subject: "P", topic: "anáfora", box: 1, times_seen: 3, times_correct: 1, last_seen: new Date().toISOString(), next_review: null }]
    await call([T1(), botMsg("a1", "..."), userMsg("m2", "me ajuda com anáfora no livro")])
    const sys = sysOf()
    console.log(`\n  [MEDIDA] system prompt composto: ${sys.length} chars (~${Math.round(sys.length / 4)} tokens)`)
    console.log(`  [MEDIDA] antes da refatoração: 53.691 chars (~13.423 tokens)\n`)
    expect(sys.length).toBeLessThan(16_000)
  })
})

describe("âncora é ESCOLHA de trecho, não texto do modelo", () => {
  it("o schema não aceita citação escrita pelo modelo", async () => {
    const { diagnosticQuestionSchema } = await import("../../lib/adaptive/diagnostic")
    const keys = Object.keys(diagnosticQuestionSchema.shape)
    expect(keys).toContain("anchorIndex")
    expect(keys, "campo de texto livre reabriria a paráfrase-como-citação").not.toContain(
      "materialAnchor",
    )
  })

  it("renderiza exatamente o trecho escolhido", async () => {
    const { renderDiagnostic } = await import("../../lib/adaptive/diagnostic")
    const out = renderDiagnostic(
      { question: "Que figura aparece?", anchorIndex: 1, skill: "x" },
      "pt",
      ["Trecho zero.", "A cidade dormia como um bicho velho."],
    )
    expect(out).toContain("> A cidade dormia como um bicho velho.")
    expect(out).not.toContain("Trecho zero")
  })

  it("índice fora da lista não vira citação", async () => {
    const { renderDiagnostic } = await import("../../lib/adaptive/diagnostic")
    for (const idx of [5, -1, 99]) {
      const out = renderDiagnostic(
        { question: "Que figura aparece?", anchorIndex: idx, skill: "x" },
        "pt",
        ["A cidade dormia como um bicho velho."],
      )
      expect(out, `índice ${idx}`).not.toContain(">")
    }
  })

  it("sem trechos, nenhuma citação é exibida", async () => {
    const { renderDiagnostic } = await import("../../lib/adaptive/diagnostic")
    const out = renderDiagnostic(
      { question: "Que figura aparece?", anchorIndex: 0, skill: "x" },
      "pt",
      [],
    )
    expect(out).not.toContain(">")
  })
})

describe("'sim' reapresenta a MESMA questão, sem chamar o modelo", () => {
  it("devolve a pergunta pendente e não gera outra", async () => {
    cachedAnalysis = ANALYSIS
    const res = await call([
      T1(),
      botMsg("a1", "Qual parte?"),
      T2(),
      botMsg("a2", "Que figura de linguagem aparece em 'dormia como um bicho velho'?"),
      userMsg("m3", "sim"),
    ])
    expect(res.headers.get("x-atenis-phase")).toBe("diagnostic-repeat")
    expect(objectCalls, "não pode gastar chamada ao modelo").toHaveLength(0)
    expect(captured).toHaveLength(0)
  })

  it("se não havia questão pendente, volta a gerar normalmente", async () => {
    cachedAnalysis = ANALYSIS
    const res = await call([
      T1(), botMsg("a1", "Qual parte?"), T2(), botMsg("a2", "Beleza."), userMsg("m3", "sim"),
    ])
    expect(res.headers.get("x-atenis-phase")).toBe("diagnostic-structured")
  })
})

describe("persistência sobrevive ao serverless", () => {
  it("o cache do material é AGUARDADO antes do stream fechar", async () => {
    // Em serverless uma promise solta morre quando o handler devolve. Medido:
    // com `void`, o cache não persistia em produção (4/10 de ancoragem) e
    // funcionava local (10/10), onde o processo continua vivo.
    const src = readFileSync(
      join(import.meta.dirname, "..", "..", "app/api/chat/route.ts"),
      "utf8",
    )
    expect(src).toMatch(/await saveMaterialAnalysis\(/)
    expect(src).not.toMatch(/void saveMaterialAnalysis\(/)
  })

  it("as mensagens do assistente também são aguardadas dentro do stream", async () => {
    const src = readFileSync(
      join(import.meta.dirname, "..", "..", "app/api/chat/route.ts"),
      "utf8",
    )
    // Dentro dos streams, nada de fire-and-forget. A escrita da mensagem do
    // assistente passou para o helper `saveAssistant`, que AGUARDA a
    // persistência — então o guarda é: (a) o helper aguarda, (b) os três
    // caminhos de resposta aguardam o helper.
    const helper = src.slice(
      src.indexOf("const saveAssistant = async"),
      src.indexOf("const writeText ="),
    )
    expect(helper).toMatch(/await persistenceTask/)
    expect(src).not.toMatch(/void persistenceTask/)
    const scopeBlock = src.slice(
      src.indexOf('material_analysis" && threadId'),
      src.indexOf("CAMINHO 3"),
    )
    expect(scopeBlock).toMatch(/await saveAssistant\(/)
    const freeText = src.slice(src.indexOf("CAMINHO 3"))
    expect(freeText).toMatch(/await saveAssistant\(full\)/)
    expect(freeText).toMatch(/await persistThreadState\(nextPending\)/)
  })
})

describe("robustez da análise do material", () => {
  it("o schema degrada com campo vazio em vez de estourar", async () => {
    const { materialAnalysisSchema } = await import("../../lib/adaptive/material")
    // Objeto mínimo: antes isto era rejeitado por min(1)/min(10) e o aluno
    // recebia "Não consegui ler esse arquivo".
    const r = materialAnalysisSchema.safeParse({})
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.concepts).toEqual([])
      expect(r.data.excerpts).toEqual([])
    }
  })

  it("sem trechos literais, o PDF continua indo para o diagnóstico", async () => {
    cachedAnalysis = { ...ANALYSIS, excerpts: [] }
    await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    expect(filePartsIn(objectCalls[0]?.prompt).length).toBeGreaterThan(0)
  })

  it("com trechos literais, o PDF é deixado de fora", async () => {
    cachedAnalysis = ANALYSIS
    await call([T1(), botMsg("a1", "Qual parte?"), T2()])
    expect(filePartsIn(objectCalls[0]?.prompt)).toHaveLength(0)
  })
})

describe("evidência: continuidade e confusão não contam", () => {
  it("só uma RESPOSTA é avaliada — 'sim', 'ok' e 'não entendi' nunca viram evidência", async () => {
    // A tool `record_mastery` saiu: ela dependia de o modelo decidir chamá-la
    // e escrevia o nome da habilidade em texto livre. Hoje a única escrita de
    // evidência é a avaliação do servidor, e ela é guardada por `isAnswerTurn`.
    const src = readFileSync(
      join(import.meta.dirname, "..", "..", "app/api/chat/route.ts"),
      "utf8",
    )
    // (a palavra aparece em comentários que explicam a remoção; o que não
    // pode existir é a tool registrada)
    expect(src).not.toMatch(/record_mastery\s*:/)
    expect(src).not.toMatch(/const masteryTool/)
    expect(src).not.toMatch(/^\s*tools:\s*(?:isFast|\{|undefined)/m)
    const bloco = src.slice(src.indexOf("const isAnswerTurn ="), src.indexOf("// ── FASE com a evidência nova"))
    // a avaliação só roda em turno de resposta...
    expect(bloco).toMatch(/turnKind === "answer"/)
    expect(bloco).toMatch(/&& isAnswerTurn\)/)
    // ...e é a única chamada de recordEvidence na rota
    expect(src.match(/recordEvidence\(/g)?.length).toBe(1)
    expect(bloco).toMatch(/recordEvidence\(/)
    // e "sim" só conta contra uma questão de sim/não
    expect(bloco).toMatch(/turnKind === "yes_no" && !!pending && isYesNoQuestion/)
  })
})
