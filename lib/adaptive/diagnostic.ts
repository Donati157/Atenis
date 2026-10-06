// lib/adaptive/diagnostic.ts
//
// DIAGNÓSTICO ESTRUTURAL.
//
// POR QUE EXISTE
// A versão anterior pedia ao modelo, em texto, que NÃO explicasse antes de
// avaliar. Medido em produção: 10 execuções do mesmo caso, com o mesmo
// prompt, davam resultados diferentes — na maioria delas o tutor listava as
// figuras de linguagem com definição antes de perguntar. Contaminava a
// medição e era o bug relatado.
//
// Instrução de prompt é um pedido. Aqui o contrato é ESTRUTURAL: o modelo
// devolve um objeto cujo schema não tem campo nenhum onde caiba explicação,
// definição, gabarito ou feedback. O servidor monta o texto que chega ao
// aluno a partir desses campos. Não existe caminho pelo qual uma aula vaze
// nesta fase — não é questão de obediência.
//
// Custo aceito: este turno não é streaming do modelo. A questão é curta e o
// servidor a transmite assim que o objeto fecha.

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel } from "ai"

/**
 * O QUE O MODELO PODE DEVOLVER.
 *
 * Qualquer campo acrescentado aqui é uma porta por onde pré-ensino volta.
 * Antes de adicionar um, pergunte: "isto pode conter a resposta?".
 *
 * Deliberadamente AUSENTES: explanation, lesson, definition, concept,
 * correctAnswer, answer, feedback, hint, options.
 */
export const diagnosticQuestionSchema = z.object({
  /**
   * A pergunta. Uma só, respondível, sem conter a resposta.
   */
  question: z
    .string()
    .min(10)
    .max(400)
    .describe(
      "UMA pergunta avaliativa, no idioma do aluno. Não defina nem explique nenhum conceito dentro dela. Não dê alternativas que entreguem a resposta.",
    ),
  /**
   * ÍNDICE do trecho do material em que a pergunta se apoia.
   *
   * Índice, não texto: assim a citação exibida é sempre um trecho literal já
   * extraído do material. O modelo ESCOLHE, não ESCREVE — então é
   * estruturalmente impossível apresentar paráfrase como citação, que era o
   * que acontecia quando este campo era texto livre.
   */
  anchorIndex: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Índice (0-based) do trecho da lista TRECHOS DISPONÍVEIS em que a pergunta se ancora. Omita se nenhum servir. Não escreva texto aqui.",
    ),
  /** Habilidade avaliada — vira chave de evidência. Interno. */
  skill: z
    .string()
    .min(2)
    .max(80)
    .describe(
      "Nome curto da habilidade avaliada, em minúsculas, ex: 'identificar metáfora'. Uso interno, não aparece pro aluno.",
    ),
})

export type DiagnosticQuestion = z.infer<typeof diagnosticQuestionSchema>

/** Frases de abertura por idioma. O servidor escolhe — o modelo não escreve. */
const OPENER: Record<string, string> = {
  pt: "Antes de explicar qualquer coisa, quero ver o que você já reconhece.",
  en: "Before explaining anything, I want to see what you already recognize.",
  es: "Antes de explicar nada, quiero ver qué reconoces ya.",
}

/**
 * Monta o texto que chega ao aluno. 100% servidor.
 *
 * O modelo só preencheu campos; a composição é nossa, então o formato é
 * previsível e não há espaço para aula.
 */
function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

/**
 * A âncora só é exibida se for MESMO do material.
 *
 * Observado em teste: o modelo preenchia `materialAnchor` com um RESUMO
 * ("O texto narra a chegada de Samuel a Candeia...") e nós renderizávamos
 * aquilo como citação. Apresentar paráfrase entre aspas é inventar citação —
 * exatamente o que as regras de fonte proíbem.
 *
 * Aqui a âncora é verificada contra os trechos literais extraídos do
 * material. Não bateu, não aparece. A pergunta continua valendo sem ela.
 */
/** Abertura, escrita pelo servidor. Sai antes de o modelo responder. */
export function diagnosticOpener(language: string | null): string {
  const lang = language && OPENER[language] ? language : "pt"
  return OPENER[lang]
}

/** Corpo (citação opcional + questão), sem a abertura. */
export function renderDiagnosticBody(
  q: DiagnosticQuestion,
  allowedExcerpts: string[] = [],
): string {
  const lines: string[] = []
  const i = q.anchorIndex
  if (typeof i === "number" && i >= 0 && i < allowedExcerpts.length) {
    lines.push(`> ${allowedExcerpts[i].trim()}`, "")
  }
  lines.push(q.question.trim())
  return lines.join("\n")
}

/** Corpo do fallback, sem a abertura. */
export function fallbackDiagnosticBody(objective: string, language: string | null): string {
  const lang = language && FALLBACK_BODY[language] ? language : "pt"
  return FALLBACK_BODY[lang](objective)
}

const FALLBACK_BODY: Record<string, (o: string) => string> = {
  pt: (o) =>
    `Me explica com suas palavras o que você já sabe sobre ${o}. Pode ser um palpite — quero ver seu ponto de partida.`,
  en: (o) =>
    `In your own words, tell me what you already know about ${o}. A guess is fine — I want to see your starting point.`,
  es: (o) =>
    `Explícame con tus palabras lo que ya sabes sobre ${o}. Puede ser una suposición — quiero ver tu punto de partida.`,
}

export function renderDiagnostic(
  q: DiagnosticQuestion,
  language: string | null,
  allowedExcerpts: string[] = [],
): string {
  const lang = language && OPENER[language] ? language : "pt"
  const lines = [OPENER[lang], ""]
  // A citação só pode ser um trecho da lista — o modelo escolheu um índice.
  const i = q.anchorIndex
  if (typeof i === "number" && i >= 0 && i < allowedExcerpts.length) {
    lines.push(`> ${allowedExcerpts[i].trim()}`, "")
  }
  lines.push(q.question.trim())
  return lines.join("\n")
}

/**
 * Questão mínima montada pelo SERVIDOR, sem modelo.
 *
 * Usada quando `generateObject` falha nas duas tentativas. É genérica, mas é
 * uma PERGUNTA — e nunca uma aula. Cair em texto livre aqui reabriria o
 * buraco que esta fase existe para fechar (medido: nas falhas, o modelo dava
 * a aula completa com definições).
 */
const FALLBACK: Record<string, (o: string) => string> = {
  pt: (o) =>
    `Antes de explicar qualquer coisa, quero ver o que você já reconhece.\n\nMe explica com suas palavras o que você já sabe sobre ${o}. Pode ser um palpite — quero ver seu ponto de partida.`,
  en: (o) =>
    `Before explaining anything, I want to see what you already recognize.\n\nIn your own words, tell me what you already know about ${o}. A guess is fine — I want to see your starting point.`,
  es: (o) =>
    `Antes de explicar nada, quiero ver qué reconoces ya.\n\nExplícame con tus palabras lo que ya sabes sobre ${o}. Puede ser una suposición — quiero ver tu punto de partida.`,
}

export function fallbackDiagnostic(objective: string, language: string | null): string {
  const lang = language && FALLBACK[language] ? language : "pt"
  return FALLBACK[lang](objective)
}

/** Nudge por idioma quando o aluno respondeu só "sim"/"ok". */
const NUDGE: Record<string, string> = {
  pt: "Essa é a questão que está de pé — me dá o seu palpite. Errar aqui não tem problema; quero ver como você pensa.",
  en: "That's the question still open — give me your best guess. Getting it wrong is fine; I want to see how you think.",
  es: "Esa es la pregunta que sigue abierta — dame tu intento. Equivocarte está bien; quiero ver cómo piensas.",
}

/**
 * Reapresenta a questão pendente sem chamar o modelo.
 *
 * Quando o aluno responde só "sim"/"vamos", a questão anterior continua de
 * pé. Gerar outra questão desperdiça uma chamada, muda o alvo da medição no
 * meio e deixa a conversa repetitiva. Aqui o servidor devolve a MESMA
 * pergunta — e de quebra o turno fica instantâneo.
 */
export function repeatPendingQuestion(
  previousAssistantText: string,
  language: string | null,
): string | null {
  const text = previousAssistantText.trim()
  if (text.length === 0) return null
  const lang = language && NUDGE[language] ? language : "pt"
  // Só reaproveita se a mensagem anterior de fato continha uma questão.
  const hasQuestion = /\?/.test(text) || /^>/m.test(text)
  if (!hasQuestion) return null
  return `${text}\n\n${NUDGE[lang]}`
}

export interface GenerateDiagnosticArgs {
  model: LanguageModel
  /** Objetivo da sessão — delimita o escopo da pergunta. */
  objective: string
  gradeLabel: string
  language: string | null
  /** Habilidades já dominadas: não reavalie o que já está medido. */
  skipSkills: string[]
  /** Resumo do material, quando houver. */
  materialSummary?: string | null
  /** Trechos literais do material. O modelo escolhe um pelo índice. */
  excerpts?: string[]
  /** Mensagens do aluno, pro modelo ter contexto (inclui o PDF). */
  messages: Parameters<typeof generateObject>[0] extends { messages?: infer M }
    ? M
    : never
}

export interface DiagnosticResult {
  ok: boolean
  question: DiagnosticQuestion | null
  error?: string
}

/**
 * Gera a questão diagnóstica. Nunca lança — falha vira `ok: false` e a rota
 * cai no caminho de texto normal.
 */
export async function generateDiagnostic(
  args: GenerateDiagnosticArgs,
): Promise<DiagnosticResult> {
  const skip =
    args.skipSkills.length > 0
      ? `\nJá foi medido (NÃO reavalie): ${args.skipSkills.join(", ")}.`
      : ""
  const excerpts = args.excerpts ?? []
  const excerptList =
    excerpts.length > 0
      ? `\n\nTRECHOS DISPONÍVEIS (escolha UM pelo índice em anchorIndex, ou omita):\n${excerpts
          .map((e, i) => `[${i}] ${e}`)
          .join("\n")}`
      : "\n\nNão há trechos disponíveis: omita anchorIndex e faça uma pergunta conceitual."
  const material = args.materialSummary
    ? `\n\nO aluno anexou material. Modelo do que ele cobre:\n${args.materialSummary}${excerptList}`
    : "\n\nNão há modelo do material utilizável: faça uma pergunta conceitual do objetivo e omita anchorIndex."

  const attempt = async (strict: boolean) => {
    const extra = strict
      ? "\n\nATENÇÃO: a tentativa anterior falhou a validação. Responda APENAS com os campos pedidos, curtos, e sem citação se não tiver certeza."
      : ""
    const { object } = await generateObject({
      model: args.model,
      schema: diagnosticQuestionSchema,
      system: `${extra}Você monta UMA questão diagnóstica para medir o que um aluno do ${args.gradeLabel} já sabe.

Objetivo da sessão: ${args.objective}.${skip}${material}

A pergunta serve para MEDIR, não para ensinar. Ela não pode conter definição,
explicação nem a própria resposta — se contiver, a medição não vale nada.

Escreva o campo \`question\` no idioma do aluno (${args.language ?? "português"}).`,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: args.messages as any,
    })
    return object
  }

  try {
    return { ok: true, question: await attempt(false) }
  } catch (first) {
    // Uma segunda tentativa resolve a maior parte das falhas de validação de
    // schema. Se também falhar, quem decide é o fallback do servidor — nunca
    // texto livre do modelo.
    try {
      return { ok: true, question: await attempt(true) }
    } catch (second) {
      return {
        ok: false,
        question: null,
        error: `${first instanceof Error ? first.message : String(first)} | retry: ${
          second instanceof Error ? second.message : String(second)
        }`,
      }
    }
  }
}
