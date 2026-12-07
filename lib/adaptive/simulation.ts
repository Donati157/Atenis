// lib/adaptive/simulation.ts
//
// SIMULADO ESTRUTURADO — princípios 19, 20 e 21.
//
// POR QUE EXISTE — medido com o livro real (dez/2026)
// O simulado era texto livre. O modelo escrevia "No trecho 'A cidade estava
// coberta de um manto de silêncio', identifique a figura..." — trechos que
// NÃO estão no livro, apresentados como se estivessem. Numa execução, 5
// citações inventadas num único simulado. O servidor já corrigia depois
// (nota "não encontrei no seu material"), mas um simulado com cinco trechos
// falsos e uma nota dizendo que são falsos não serve para estudar.
//
// Aqui vale o mesmo padrão do diagnóstico: o modelo ESCOLHE um trecho por
// índice, de uma lista de trechos VERIFICADOS no material, e escreve só o
// enunciado. O SERVIDOR monta o simulado e exibe o trecho. A citação é
// literal por construção.

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel } from "ai"
import { containsDefinition, namesTargetConcept } from "@/lib/adaptive/diagnostic"
import { chunkPassages, fabricatedQuotes } from "@/lib/adaptive/material-text"

export const simulationSchema = z.object({
  questions: z
    .array(
      z.object({
        /** Índice na lista TRECHOS. O servidor exibe o trecho. */
        excerptIndex: z.number().int().min(0).nullable().default(null),
        /** Enunciado. Refere-se ao trecho exibido; não o recopia. */
        question: z.string().max(600).default(""),
        /** Habilidade que a questão avalia (índice na lista HABILIDADES). */
        skillIndex: z.number().int().min(0).nullable().default(null),
      }),
    )
    .max(8)
    .default([]),
})

export type SimulationQuestion = z.infer<typeof simulationSchema>["questions"][number]

/**
 * O esquema que o MODELO recebe, em saída ESTRITA (todo obrigatório, sem
 * limites — os limites são conferidos aqui no servidor). Medido (dez/2026,
 * livro real): sem strict, 3 de 10 simulados caíam no texto livre, que
 * escrevia "Encontre a hipérbole…" — exatamente o que o portão proíbe.
 */
export const simulationModelSchema = z.object({
  questions: z.array(
    z.object({
      excerptIndex: z.number().int().nullable(),
      question: z.string(),
      skillIndex: z.number().int().nullable(),
    }),
  ),
})

/**
 * Banco de trechos para o simulado: primeiro os trechos JÁ VERIFICADOS da
 * análise do material, depois frases dos trechos relevantes deste turno.
 * Tudo vem do texto real — nada aqui é escrito por modelo.
 */
/**
 * Texto do ARQUIVO, não da obra: marca d'água de site, URL, ficha técnica.
 * Medido (dez/2026, livro real): um simulado ancorou uma questão em
 * "ddLivrosLivros { Baixe Livros de forma Rápida e Gratuita }" — é literal
 * (está no PDF), mas não é o livro.
 */
export function isBoilerplate(s: string): boolean {
  return (
    /https?:\/\/|www\.|\.(?:com|net|org)(?:\.br)?\b|[{}]|\bbaixe\b|\bdownload\b|todos os direitos|direitos reservados|\bisbn\b|copyright|©/i.test(s) ||
    /\b(\p{L}{4,})\1\b/iu.test(s)
  )
}

export function quoteBank(verifiedExcerpts: string[], passages: string, max = 24): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (s: string) => {
    const t = s.replace(/\s+/g, " ").trim()
    const k = t.toLowerCase()
    if (t.length < 25 || t.length > 320 || seen.has(k) || isBoilerplate(t)) return
    seen.add(k)
    out.push(t)
  }
  for (const e of verifiedExcerpts) push(e)
  for (const chunk of chunkPassages(passages)) {
    for (const sentence of chunk.split(/(?<=[.!?…])\s+/)) {
      const words = sentence.split(/\s+/).length
      if (words >= 8 && words <= 45) push(sentence)
      if (out.length >= max) return out
    }
  }
  return out.slice(0, max)
}

export interface GenerateSimulationArgs {
  model: LanguageModel
  objective: string
  gradeLabel: string
  language: string | null
  skills: string[]
  bank: string[]
  questionStyle?: string | null
  count?: number
  materialText: string
  /** Nomes dos conceitos: a questão não pode dizer qual está no trecho. */
  concepts?: string[]
  /** Conceitos (sem vocabulário geral) para a regra larga da pergunta cega. */
  broadConcepts?: string[]
}

/**
 * Gera o simulado. Devolve só questões que passaram pelos portões; menos de
 * duas → `null`, e a rota cai no texto livre (com a conferência de citação).
 */
export async function generateSimulation(
  args: GenerateSimulationArgs,
): Promise<SimulationQuestion[] | null> {
  if (args.bank.length < 2) return null
  const count = Math.min(args.count ?? 5, args.bank.length, 8)
  // Até 2 tentativas; cada descarte é registrado com o motivo.
  return (await attemptSimulation(args, count)) ?? (await attemptSimulation(args, count))
}

async function attemptSimulation(args: GenerateSimulationArgs, count: number): Promise<SimulationQuestion[] | null> {
  try {
    const { object: raw } = await generateObject({
      model: args.model,
      schema: simulationModelSchema,
      providerOptions: { openai: { strictJsonSchema: true } },
      abortSignal: AbortSignal.timeout(20_000),
      system: `Você monta um SIMULADO de ${count} questões NOVAS para um aluno do ${args.gradeLabel}, no estilo da prova.

Objetivo: ${args.objective}.${args.questionStyle ? `\nEstilo das questões no material: ${args.questionStyle}` : ""}

TRECHOS (cada questão se apoia em UM, pelo índice em excerptIndex; use trechos diferentes):
${args.bank.map((b, i) => `[${i}] ${b}`).join("\n")}

HABILIDADES (informe em skillIndex a que a questão avalia; misture habilidades):
${args.skills.map((s, i) => `[${i}] ${s}`).join("\n") || "(nenhuma)"}

Regras:
- O SERVIDOR exibe o trecho acima de cada questão. No enunciado, refira-se a ele ("no trecho acima") — NÃO recopie o trecho e NÃO cite nenhum outro trecho entre aspas.
- Use SOMENTE trechos em que algo avaliável de fato ocorre (um recurso, um conceito aplicado). Frase neutra, sem nada a reconhecer, NÃO serve. Se faltarem trechos bons, faça menos questões.
- NÃO diga qual conceito a questão exige nem nomeie o recurso do trecho ("identifique a metáfora" é proibido; "que recurso aparece?" é o certo).
- NÃO dê a resposta, dicas que a entreguem, nem definições.
- Peça identificação + justificativa ou interpretação, como numa prova real.
- Escreva no idioma do aluno (${args.language ?? "português"}).`,
      prompt: "Monte o simulado.",
    })
    // Limites conferidos POR QUESTÃO: uma questão longa demais sai sozinha,
    // não derruba o simulado inteiro.
    const nonNeg = (n: number | null) => (n != null && Number.isInteger(n) && n >= 0 ? n : null)
    const object: { questions: SimulationQuestion[] } = {
      questions: (raw?.questions ?? [])
        .slice(0, 8)
        .filter((q) => typeof q.question === "string" && q.question.length <= 600)
        .map((q) => ({ excerptIndex: nonNeg(q.excerptIndex), question: q.question, skillIndex: nonNeg(q.skillIndex) })),
    }
    const valid = object.questions.filter((q) => {
      if (q.question.trim().length < 15) return false
      if (q.excerptIndex == null || q.excerptIndex < 0 || q.excerptIndex >= args.bank.length) return false
      if (containsDefinition(q.question)) return false
      if (
        namesTargetConcept(
          q.question,
          args.concepts ?? [],
          args.bank[q.excerptIndex],
          args.broadConcepts ?? args.concepts ?? [],
        )
      )
        return false
      if (fabricatedQuotes(q.question, args.materialText).length > 0) return false
      return true
    })
    // Um trecho por questão.
    const used = new Set<number>()
    const unique = valid.filter((q) => {
      if (used.has(q.excerptIndex!)) return false
      used.add(q.excerptIndex!)
      return true
    })
    if (unique.length >= 2) return unique.slice(0, count)
    console.warn("[atenis] simulado: questões válidas insuficientes", `${object.questions.length} geradas, ${valid.length} passaram nos portões, ${unique.length} com trecho distinto`)
    return null
  } catch (e) {
    const err = e as { name?: string; message?: string }
    console.warn("[atenis] simulado: falha na geração", err?.name, String(err?.message ?? "").slice(0, 200))
    return null
  }
}

const HEAD: Record<string, string> = {
  pt: "**Simulado** — responda numerando (1, 2, 3…). Sem consultar a explicação: é para medir o que você já faz sozinho.",
  en: "**Mock test** — answer by number (1, 2, 3…). Don't look back at the explanations: this measures what you can do on your own.",
  es: "**Simulacro** — responde numerando (1, 2, 3…). Sin consultar la explicación: mide lo que ya haces solo.",
}

/** Monta o simulado que o aluno vê. 100% servidor. */
export function renderSimulation(
  questions: SimulationQuestion[],
  bank: string[],
  language: string | null,
): string {
  const lang = language && HEAD[language] ? language : "pt"
  const label = lang === "en" ? "Question" : lang === "es" ? "Pregunta" : "Questão"
  const parts = [HEAD[lang]]
  questions.forEach((q, i) => {
    parts.push(`**${label} ${i + 1}**\n> ${bank[q.excerptIndex!]}\n\n${q.question.trim()}`)
  })
  return parts.join("\n\n")
}
