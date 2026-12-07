// lib/adaptive/representation.ts
//
// REPRESENTAÇÃO ESTRUTURADA NA CONFUSÃO — princípios 9, 10, 11 e 12.
//
// POR QUE EXISTE — medido no cenário real (dez/2026)
// Na confusão, o servidor já escolhia a representação (tabela de contraste,
// depois analogia com mapeamento…) e mandava a ordem ao modelo como diretiva.
// O gpt-4o-mini ignorava: pedida a TABELA, escreveu "Vamos simplificar!" e a
// mesma explicação em tópicos; pedida a ANALOGIA, escreveu "passo a passo".
// Trocar de representação era, na prática, repetir a explicação com outras
// palavras — exatamente o que o princípio 10 proíbe.
//
// Aqui vale o padrão do diagnóstico e do simulado: o modelo PREENCHE os
// campos da representação escolhida (linhas da tabela, analogia + pares do
// mapeamento, passos…) e o SERVIDOR monta o formato. Não existe campo para
// "explicação livre": uma tabela não tem como voltar como parágrafo.

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel, ModelMessage } from "ai"
import type { RepresentationId } from "@/lib/adaptive/turn-engine"

// Forma NORMALIZADA (o que o render consome). Não vai ao modelo: o modelo
// recebe o esquema SÓ da representação escolhida (ver SCHEMAS). Medido
// (dez/2026): com um esquema único cheio de campos opcionais, o gpt-4o-mini
// devolvia a analogia com TODOS os campos vazios em 5 de 8 — "deixe vazios
// os que não são desta representação" virava "deixe tudo vazio". Sem
// limites de tamanho no zod: estourar um .max() derrubava a geração inteira.
export const representationSchema = z.object({
  /** Termo acadêmico exato do conceito (princípio 23). */
  concept: z.string().default(""),
  /** TABELA: com o que o aluno está confundindo. */
  contrastWith: z.string().default(""),
  rows: z.array(z.object({ aspect: z.string(), a: z.string(), b: z.string() })).default([]),
  /** ANALOGIA: a situação do cotidiano. */
  analogy: z.string().default(""),
  /** ANALOGIA: pares "parte da analogia → parte do conceito real". */
  mapping: z.array(z.object({ from: z.string(), to: z.string() })).default([]),
  /** EXEMPLO: o enunciado do exemplo concreto. */
  example: z.string().default(""),
  /** EXEMPLO / PASSO A PASSO: passos curtos, um por item. */
  steps: z.array(z.string()).default([]),
  /** DESENHO: esquema em texto (setas, colunas, blocos). */
  diagram: z.string().default(""),
  /** LINGUAGEM SIMPLES: frases curtas, uma ideia por frase. */
  sentences: z.array(z.string()).default([]),
  /** Uma frase que volta ao termo acadêmico (a analogia é ponte, não substituto). */
  takeaway: z.string().default(""),
  /** UMA pergunta curta que exige APLICAR — nunca "entendeu?". */
  check: z.string().default(""),
})

export type RepresentationObject = z.infer<typeof representationSchema>

const d = (s: string) => z.string().describe(s)
const CONCEPT = d("termo acadêmico exato do conceito")
const TAKEAWAY = d("uma frase que volta ao conceito usando o termo acadêmico")
const CHECK = d("UMA pergunta curta que exige APLICAR o conceito; não dê a resposta")

/** O esquema que o MODELO recebe: só os campos da representação escolhida, todos obrigatórios. */
export const SCHEMAS: Record<RepresentationId, z.ZodTypeAny> = {
  tabela: z.object({
    concept: CONCEPT,
    contrastWith: d("o conceito com que o aluno está confundindo"),
    rows: z.array(z.object({ aspect: z.string(), a: d("para concept"), b: d("para contrastWith") })).describe("3 a 5 linhas"),
    check: CHECK,
  }),
  analogia: z.object({
    analogy: d("uma situação do cotidiano"),
    mapping: z.array(z.object({ from: d("parte da analogia"), to: d("parte do conceito real") })).describe("2 a 4 pares"),
    concept: CONCEPT,
    takeaway: TAKEAWAY,
    check: CHECK,
  }),
  exemplo: z.object({
    concept: CONCEPT,
    example: d("um exemplo concreto, de preferência do material"),
    steps: z.array(z.string()).describe("2 a 6 passos curtos resolvendo o exemplo"),
    takeaway: TAKEAWAY,
    check: CHECK,
  }),
  passo: z.object({
    concept: CONCEPT,
    steps: z.array(z.string()).describe("3 a 7 passos curtos do raciocínio, um por item"),
    takeaway: TAKEAWAY,
    check: CHECK,
  }),
  desenho: z.object({
    concept: CONCEPT,
    diagram: d("esquema em texto puro — setas, colunas, blocos — até 12 linhas"),
    takeaway: TAKEAWAY,
    check: CHECK,
  }),
  simples: z.object({
    concept: CONCEPT,
    sentences: z.array(z.string()).describe("3 a 6 frases curtas, sem jargão"),
    takeaway: d("uma frase reintroduzindo o termo técnico"),
    check: CHECK,
  }),
}

const FIELDS: Record<RepresentationId, string> = {
  tabela:
    "Preencha concept (o conceito), contrastWith (o conceito com que ele está sendo confundido) e rows: 3 a 5 linhas com aspect (ex.: Compara, Significa, Responde, Sinal, Erro comum), a (para concept) e b (para contrastWith). SEMPRE preencha também check.",
  analogia:
    "Preencha analogy (uma situação do cotidiano), mapping (2 a 4 pares from → to: cada parte da analogia e a parte do conceito real a que corresponde), concept (o termo acadêmico exato) e takeaway (uma frase que volta ao conceito usando o termo acadêmico). SEMPRE preencha também check.",
  exemplo:
    "Preencha example (um exemplo concreto, de preferência do material), steps (2 a 6 passos curtos resolvendo-o, mostrando onde o conceito aparece) e takeaway. SEMPRE preencha também check.",
  passo: "Preencha steps (3 a 7 passos curtos e numeráveis do raciocínio, um por item, sem parágrafo corrido) e takeaway. SEMPRE preencha também check.",
  desenho:
    "Preencha diagram (um esquema em texto puro — setas, colunas, blocos — que dê para 'ver' a ideia, até 12 linhas) e takeaway. SEMPRE preencha também check.",
  simples:
    "Preencha sentences (3 a 6 frases curtas, sem jargão, uma ideia por frase) e takeaway (reintroduzindo o termo técnico). SEMPRE preencha também check.",
}

/**
 * A representação veio completa? Incompleta → a rota cai no texto livre.
 *
 * "check" vazio NÃO derruba: medido (dez/2026) — a analogia vinha com
 * analogia + mapeamento + conceito perfeitos e check vazio em 5 de 6, e a
 * rota jogava tudo fora e caía no texto livre (que repetia a explicação).
 * Sem check, o servidor põe a pergunta de aplicação (ver fallbackCheck).
 */
export function isComplete(id: RepresentationId, o: RepresentationObject): boolean {
  const filled = (s: string) => s.trim().length >= 3
  switch (id) {
    case "tabela":
      return filled(o.concept) && filled(o.contrastWith) && o.rows.filter((r) => filled(r.a) && filled(r.b)).length >= 3
    case "analogia":
      return filled(o.analogy) && filled(o.concept) && o.mapping.filter((m) => filled(m.from) && filled(m.to)).length >= 2
    case "exemplo":
      return filled(o.example) && o.steps.filter(filled).length >= 2
    case "passo":
      return o.steps.filter(filled).length >= 3
    case "desenho":
      return o.diagram.trim().split("\n").length >= 2
    case "simples":
      return o.sentences.filter(filled).length >= 3
  }
}

export interface GenerateRepresentationArgs {
  model: LanguageModel
  id: RepresentationId
  instruction: string
  skill: string | null
  objective: string
  gradeLabel: string
  language: string | null
  materialSummary?: string | null
  messages: ModelMessage[]
}

/**
 * Até 2 tentativas: medido (dez/2026), 1 em 8 vinha fora do esquema. O
 * tempo total fica dentro do maxDuration da rota (20 s cada, só repete na
 * falha).
 */
export async function generateRepresentation(
  args: GenerateRepresentationArgs,
): Promise<RepresentationObject | null> {
  return (await attemptRepresentation(args)) ?? (await attemptRepresentation(args))
}

async function attemptRepresentation(args: GenerateRepresentationArgs): Promise<RepresentationObject | null> {
  try {
    const { object } = await generateObject({
      model: args.model,
      schema: SCHEMAS[args.id],
      // Sem strict, o @ai-sdk/openai 2.x só SUGERE o esquema ao modelo
      // (strictJsonSchema=false por padrão) — medido: tabela fora do esquema.
      providerOptions: { openai: { strictJsonSchema: true } },
      abortSignal: AbortSignal.timeout(20_000),
      system: `O aluno (${args.gradeLabel}) disse que NÃO ENTENDEU a explicação anterior. Você reexplica com OUTRA representação — não a mesma explicação com mais palavras.

Objetivo da sessão: ${args.objective || "(não informado)"}.${args.skill ? `\nConceito em foco: ${args.skill}.` : ""}${args.materialSummary ? `\n\nMaterial do aluno (use os termos e exemplos dele):\n${args.materialSummary}` : ""}

REPRESENTAÇÃO DECIDIDA: ${args.instruction}
${FIELDS[args.id]}

check (OBRIGATÓRIO em toda representação): UMA pergunta curta que exige APLICAR o conceito (não "entendeu?", não "quer outro exemplo?"). Não dê a resposta dela.
Seja curto — é uma reexplicação focada, não uma aula. Escreva no idioma do aluno (${args.language ?? "português"}). Não cite trechos entre aspas atribuídos ao material.`,
      messages: args.messages,
    })
    const normalized = representationSchema.parse(object ?? {})
    if (isComplete(args.id, normalized)) return normalized
    console.warn("[atenis] representação incompleta", args.id, JSON.stringify(object).slice(0, 300))
    return null
  } catch (e) {
    const err = e as { name?: string; message?: string }
    console.warn("[atenis] representação falhou", args.id, err?.name, String(err?.message ?? "").slice(0, 300))
    return null
  }
}

const L: Record<string, { opener: string; analogy: string; mapping: string; real: string; example: string; turn: string }> = {
  pt: { opener: "Vou explicar de outro jeito.", analogy: "Analogia", mapping: "Mapeamento", real: "No conceito real", example: "Exemplo", turn: "Sua vez" },
  en: { opener: "Let me explain it another way.", analogy: "Analogy", mapping: "Mapping", real: "In the real concept", example: "Example", turn: "Your turn" },
  es: { opener: "Te lo explico de otra manera.", analogy: "Analogía", mapping: "Correspondencia", real: "En el concepto real", example: "Ejemplo", turn: "Tu turno" },
}

const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim()

/** Pergunta de aplicação do servidor quando o modelo não escreveu "check". */
export function fallbackCheck(concept: string, language: string | null): string {
  const c = concept.trim()
  if (language === "en") return c ? `Make up your own example of ${c} and explain why it fits — what is it?` : "Make up your own example and explain why it fits — what is it?"
  if (language === "es") return c ? `Inventa un ejemplo propio de ${c} y explica por qué encaja — ¿cuál es?` : "Inventa un ejemplo propio y explica por qué encaja — ¿cuál es?"
  return c ? `Monte um exemplo seu de ${c} e explique por que ele se encaixa — qual é?` : "Monte um exemplo seu e explique por que ele se encaixa — qual é?"
}

export function representationOpener(language: string | null): string {
  return (L[language ?? "pt"] ?? L.pt).opener
}

/** Monta a reexplicação que o aluno vê. 100% servidor. */
export function renderRepresentation(id: RepresentationId, o: RepresentationObject, language: string | null): string {
  const t = L[language ?? "pt"] ?? L.pt
  const parts: string[] = []
  switch (id) {
    case "tabela": {
      const rows = o.rows.filter((r) => r.a.trim() && r.b.trim())
      parts.push(
        [`| | ${cell(o.concept)} | ${cell(o.contrastWith)} |`, "|---|---|---|", ...rows.map((r) => `| **${cell(r.aspect)}** | ${cell(r.a)} | ${cell(r.b)} |`)].join("\n"),
      )
      break
    }
    case "analogia":
      parts.push(`**${t.analogy}:** ${o.analogy.trim()}`)
      parts.push(`**${t.mapping}:**\n${o.mapping.filter((m) => m.from.trim() && m.to.trim()).map((m) => `- ${m.from.trim()} → ${m.to.trim()}`).join("\n")}`)
      if (o.takeaway.trim()) parts.push(`**${t.real} (${o.concept.trim()}):** ${o.takeaway.trim()}`)
      break
    case "exemplo":
      parts.push(`**${t.example}:** ${o.example.trim()}`)
      parts.push(o.steps.filter((s) => s.trim()).map((s, i) => `${i + 1}. ${s.trim()}`).join("\n"))
      break
    case "passo":
      parts.push(o.steps.filter((s) => s.trim()).map((s, i) => `${i + 1}. ${s.trim()}`).join("\n"))
      break
    case "desenho":
      parts.push("```\n" + o.diagram.replace(/```/g, "").trim() + "\n```")
      break
    case "simples":
      parts.push(o.sentences.filter((s) => s.trim()).map((s) => s.trim()).join("\n\n"))
      break
  }
  if (id !== "analogia" && o.takeaway.trim()) parts.push(o.takeaway.trim())
  const check = o.check.trim().length >= 3 ? o.check.trim() : fallbackCheck(o.concept, language)
  parts.push(`**${t.turn}:** ${check}`)
  return parts.join("\n\n")
}
