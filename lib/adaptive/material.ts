// lib/adaptive/material.ts
//
// MODELAGEM DO ESCOPO DA PROVA a partir do material do aluno.
//
// POR QUE EXISTE
// Mandar o PDF inteiro ao modelo todo turno dá ao modelo os BYTES do material,
// não um MODELO dele. O tutor não sabia o que a prova cobre, quais habilidades
// exige nem em que estilo pergunta — então diagnosticava no escuro e caía em
// pergunta genérica de disciplina.
//
// Aqui o material é analisado UMA vez por thread e o resultado fica em cache.
// A análise separa CONTEÚDO de HABILIDADE, que é a distinção que o método
// precisa:
//   conteúdo  = conservação de massa
//   habilidade = reconhecer conservação de átomos apesar da mudança molecular
// Ensinar conteúdo e avaliar habilidade são coisas diferentes.
//
// PERSISTÊNCIA SEM MIGRATION
// O cache vai numa linha de `chat_messages` com role 'system' — a tabela já
// aceita esse role e `parts` é jsonb livre. Escrita pelo service client, pra
// que o cliente não possa forjar uma análise e envenenar o próprio tutor.

import { createHash } from "node:crypto"
import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel, ModelMessage } from "ai"
import { getServiceClient } from "@/lib/supabase/service"

/** Marcador que identifica a linha de cache dentro da thread. */
const MARKER = "atenis:material-analysis:v1"

/** Id estável da linha de cache, para que a escrita seja idempotente. */
function analysisRowId(threadId: string, userId: string): string {
  const h = createHash("sha256").update(`${MARKER}|${threadId}|${userId}`).digest("hex")
  return [
    h.slice(0, 8), h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    ((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}

export const materialAnalysisSchema = z.object({
  /**
   * RÓTULO CURTO do assunto do material. Vira o OBJETIVO da sessão.
   *
   * Existe porque o objetivo era derivado da frase do aluno, e no caso real
   * ("Tenho prova disso semana que vem, me ajuda a estudar") a frase não
   * nomeia assunto nenhum — o objetivo virava a própria frase, nada casava
   * com ela e a evidência nunca contava. Quem sabe o assunto é o material.
   */
  topic: z.string().max(80).default(""),
  /** O que a prova cobre, em 1–2 frases. */
  summary: z.string().max(800).default(""),
  /** CONTEÚDOS: os assuntos. */
  concepts: z.array(z.string().max(120)).max(12).default([]),
  /**
   * HABILIDADES: o que o aluno precisa SABER FAZER. É isto que vira unidade
   * de avaliação e de prontidão — não o conteúdo.
   */
  skills: z.array(z.string().max(160)).max(14).default([]),
  /** Vocabulário/termos técnicos que o material usa e a prova vai cobrar. */
  vocabulary: z.array(z.string().max(80)).max(12).default([]),
  /** Estilo das questões: formato, tamanho, tipo de raciocínio. */
  questionStyle: z.string().max(500).default(""),
  /** Profundidade exigida, em uma frase. */
  depth: z.string().max(300).default(""),
  /**
   * Trechos LITERAIS e curtos do material.
   *
   * Extraídos uma vez, aqui, para que as questões seguintes possam ancorar
   * no material sem reenviar o PDF inteiro ao modelo a cada turno — que era
   * o custo dominante de latência.
   */
  excerpts: z.array(z.string().max(400)).max(6).default([]),
  /**
   * UMA pergunta para fechar o recorte do que cai na prova.
   *
   * Vem no mesmo objeto para que a resposta do turno de modelagem seja
   * montada pelo servidor — sem texto livre, portanto sem como virar aula.
   */
  scopingQuestion: z.string().max(400).default(""),
})

// NOTA sobre as restrições: todas são `max` + `default`, nenhuma é `min`.
//
// A versão anterior exigia min(1) em concepts/skills, min(10) em summary e
// min(10) em excerpts. Medido em produção: a validação estourava em ~2 de 5
// análises e o aluno recebia "Não consegui ler esse arquivo" — e, pior, a
// thread ficava sem cache, então o diagnóstico do turno seguinte perdia a
// ancoragem. Um campo vazio degrada; uma exceção derruba a sessão inteira.

export type MaterialAnalysis = z.infer<typeof materialAnalysisSchema>

/** Abertura do turno de modelagem, por idioma. Escrita pelo servidor. */
const SCOPE_OPENER: Record<string, string> = {
  pt: "Dei uma olhada no seu material. Ele cobre:",
  en: "I went through your material. It covers:",
  es: "Revisé tu material. Cubre:",
}

/** Abertura do turno de modelagem — sai antes de o modelo ler o material. */
export function materialScopeOpener(language: string | null): string {
  const lang = language && READING[language] ? language : "pt"
  return READING[lang]
}

const READING: Record<string, string> = {
  pt: "Deixa eu ler seu material…",
  en: "Let me read through your material…",
  es: "Déjame leer tu material…",
}

/** Corpo do escopo, sem a abertura. */
export function renderMaterialScopeBody(
  a: MaterialAnalysis,
  language: string | null,
): string {
  const lang = language && SCOPE_OPENER[language] ? language : "pt"
  const lines = [SCOPE_OPENER[lang], ""]
  for (const c of (a.concepts ?? []).slice(0, 6)) lines.push(`- ${c}`)
  lines.push("", a.scopingQuestion.trim())
  return lines.join("\n")
}

/**
 * Resposta do turno de MODELAGEM DO ESCOPO, montada pelo SERVIDOR.
 *
 * Mesma razão do diagnóstico estruturado: se este turno fosse texto livre, o
 * modelo às vezes transformava "diga o que o material cobre" em aula completa
 * com definições — medido em 3 de 10 execuções. Aqui ele só preenche campos.
 */
export function renderMaterialScope(
  a: MaterialAnalysis,
  language: string | null,
): string {
  const lang = language && SCOPE_OPENER[language] ? language : "pt"
  const lines = [SCOPE_OPENER[lang], ""]
  for (const c of (a.concepts ?? []).slice(0, 6)) lines.push(`- ${c}`)
  lines.push("", a.scopingQuestion.trim())
  return lines.join("\n")
}

/** Texto compacto do escopo pro prompt. */
export function materialSummaryPrompt(a: MaterialAnalysis): string {
  const lines = [a.summary.trim()]
  lines.push(`Habilidades cobradas: ${(a.skills ?? []).join("; ")}.`)
  if (a.concepts?.length) lines.push(`Conteúdos: ${a.concepts.join("; ")}.`)
  if (a.vocabulary?.length) lines.push(`Vocabulário do material: ${a.vocabulary.join(", ")}.`)
  if (a.questionStyle) lines.push(`Estilo das questões: ${a.questionStyle}`)
  if (a.depth) lines.push(`Profundidade: ${a.depth}`)
  if (a.excerpts?.length) {
    lines.push(`Trechos literais do material (use SÓ estes para citar):`)
    for (const e of a.excerpts) lines.push(`- "${e}"`)
  }
  return lines.join("\n")
}

export async function loadMaterialAnalysis(
  threadId: string,
  userId: string,
): Promise<MaterialAnalysis | null> {
  try {
    const sb = getServiceClient()
    if (!sb) return null
    const { data } = await sb
      .from("chat_messages")
      .select("parts")
      .eq("thread_id", threadId)
      // ESCOPO POR USUÁRIO — service role ignora RLS e `threadId` vem do
      // BODY. Sem este filtro, o aluno A mandava o threadId do aluno B e
      // recebia o modelo do material de B: resumo, habilidades e TRECHOS
      // LITERAIS do PDF que B anexou.
      .eq("user_id", userId)
      .eq("role", "system")
      .order("created_at", { ascending: false })
      .limit(5)
    if (!data) return null
    for (const row of data) {
      const parts = row.parts as Array<Record<string, unknown>> | null
      const hit = Array.isArray(parts)
        ? parts.find((p) => p?.type === "text" && typeof p.text === "string" && (p.text as string).startsWith(MARKER))
        : null
      if (!hit) continue
      const json = (hit.text as string).slice(MARKER.length + 1)
      const parsed = materialAnalysisSchema.safeParse(JSON.parse(json))
      if (parsed.success) return parsed.data
    }
    return null
  } catch {
    return null
  }
}

export async function saveMaterialAnalysis(
  threadId: string,
  userId: string,
  analysis: MaterialAnalysis,
): Promise<boolean> {
  try {
    const sb = getServiceClient()
    if (!sb) return false
    const { error } = await sb.from("chat_messages").upsert(
      {
        // Id determinístico: duas requisições concorrentes na mesma thread
        // gravavam duas linhas de análise. Agora a segunda atualiza a
        // primeira. Ver lib/adaptive/thread-state.ts.
        id: analysisRowId(threadId, userId),
        thread_id: threadId,
        user_id: userId,
        role: "system",
        parts: [{ type: "text", text: `${MARKER}:${JSON.stringify(analysis)}` }],
      },
      { onConflict: "id" },
    )
    if (error) console.warn("[atenis] falha ao salvar a análise do material:", error.message)
    return !error
  } catch (e) {
    console.warn("[atenis] falha ao salvar a análise do material:", e instanceof Error ? e.message : String(e))
    return false
  }
}

export interface AnalyzeArgs {
  model: LanguageModel
  messages: ModelMessage[]
  objective: string | null
  gradeLabel: string
  /**
   * Limite por tentativa. A rota tem 30 s em produção; uma análise travada
   * (medido: 167 s) seria cortada no meio da resposta ao aluno.
   */
  timeoutMs?: number
}

/**
 * Analisa o material. Nunca lança: falha vira `null` e a sessão segue sem
 * modelo do escopo (degradação, não queda).
 */
export async function analyzeMaterial(
  args: AnalyzeArgs,
): Promise<MaterialAnalysis | null> {
  const timeoutMs = args.timeoutMs ?? 22_000
  const started = Date.now()
  const attempt = async () => {
    const { object } = await generateObject({
      model: args.model,
      schema: materialAnalysisSchema,
      abortSignal: AbortSignal.timeout(timeoutMs),
      system: `Você analisa o material de estudo anexado por um aluno do ${args.gradeLabel} para modelar o ESCOPO da prova dele.${
        args.objective ? `\n\nObjetivo declarado: ${args.objective}.` : ""
      }

Em "topic", escreva o assunto do material como um RÓTULO CURTO de 2 a 5 palavras, em minúsculas, sem verbo e sem pedido — ex: "figuras de linguagem", "função quadrática", "revolução industrial". É o nome do assunto, não uma frase.

Em "skills": quando o assunto é um CONJUNTO DE CONCEITOS DISTINTOS que a prova pede para reconhecer ou aplicar (figuras de linguagem, tipos de reação, funções, períodos históricos...), liste UMA habilidade POR CONCEITO — ex.: "reconhecer e justificar a metáfora no texto", "reconhecer e justificar a personificação no texto" — e no máximo duas habilidades transversais. É isso que permite saber que o aluno domina um conceito e erra outro.

Separe CONTEÚDO de HABILIDADE:
- conteúdo = o assunto ("conservação de massa")
- habilidade = o que ele precisa saber FAZER ("reconhecer que os átomos se conservam apesar da mudança de molécula")

No campo "excerpts", copie de 3 a 6 trechos CURTOS e LITERAIS do material (uma frase ou duas, exatamente como aparecem, sem corrigir nada) que sirvam para ancorar questões depois. Não parafraseie nesses trechos. Se o objetivo é reconhecer algo NO texto (figuras de linguagem, argumentos, recursos, conceitos aplicados), escolha trechos onde isso de fato OCORRE — não frases quaisquer. Prefira trechos variados, de partes diferentes do material.

Em "scopingQuestion", escreva UMA pergunta curta que ajude a fechar o recorte do que cai na prova (ex: qual dos temas identificados é o foco). Não explique nada nela.

Baseie-se SOMENTE no material anexado. Não acrescente tópicos que ele não cobre, e não invente nada. Se o material for curto ou parcial, descreva só o que está lá.`,
      messages: args.messages,
    })
    return object
  }

  const isEmpty = (a: MaterialAnalysis) =>
    (a.concepts?.length ?? 0) === 0 && (a.skills?.length ?? 0) === 0
  try {
    const first = await attempt()
    // Objeto VAZIO não é análise (medido: 3 em 10 no livro real). Se a
    // primeira veio vazia e rápido, vale uma segunda tentativa.
    if (isEmpty(first) && Date.now() - started < 8_000) {
      const second = await attempt()
      return isEmpty(second) ? null : second
    }
    return isEmpty(first) ? null : first
  } catch (first) {
    // Uma segunda tentativa resolve a maior parte das falhas transitórias —
    // mas só se ainda houver tempo: estourar o limite da rota é pior que
    // cair no fallback.
    if (Date.now() - started > 6_000) {
      console.warn(
        "[atenis] análise do material falhou e não há tempo para nova tentativa:",
        first instanceof Error ? first.message : String(first),
      )
      return null
    }
    try {
      return await attempt()
    } catch (second) {
      console.warn(
        "[atenis] análise do material falhou duas vezes:",
        first instanceof Error ? first.message : String(first),
        "|",
        second instanceof Error ? second.message : String(second),
      )
      return null
    }
  }
}
