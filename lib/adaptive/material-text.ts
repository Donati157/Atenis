// lib/adaptive/material-text.ts
//
// O TEXTO do material do aluno, extraído pelo SERVIDOR.
//
// POR QUE EXISTE — medido com o material real (dez/2026)
// O aluno anexou o livro "A Cabeça do Santo" (159 páginas). O PDF ia cru ao
// modelo em todo turno. Perguntado diretamente "copie a primeira frase do
// capítulo 1", o modelo respondeu "NAO LI" — depois de consumir 112.047 tokens
// de entrada e 13 s. Consequências observadas no fluxo real:
//   • a análise do material voltou VAZIA ("Ele cobre:" e nada);
//   • o diagnóstico caiu no fallback genérico;
//   • o tutor INVENTOU citações do livro ("Samuel era uma sombra") e as
//     apresentou como trechos da obra — inclusive no simulado;
//   • 20 s até o primeiro conteúdo visível.
// O prompt já dizia "NUNCA invente citação". Não adiantou: o modelo não tinha
// o texto. Regra sem o insumo é só pedido.
//
// Agora o servidor extrai o texto (unpdf, ~0,7 s para 159 páginas) e:
//   • na ANÁLISE do material, manda o texto inteiro (uma vez por conversa);
//   • nos turnos de ENSINO, manda só os TRECHOS RELEVANTES ao alvo do turno;
//   • depois de cada resposta, CONFERE as citações do tutor contra o texto
//     real (princípio 1: não inventar).
//
// PDF pequeno continua indo como arquivo: layout e imagens importam, e o
// custo é baixo.

import type { UIMessage } from "ai"

/** Acima disto o PDF vira texto: o arquivo cru não é lido de forma confiável. */
export const LARGE_PDF_PAGES = 20
export const LARGE_PDF_CHARS = 40_000
/** Teto do texto completo mandado à análise (~60k tokens). */
export const ANALYSIS_MAX_CHARS = 240_000
/** Teto dos trechos mandados num turno de ensino (~4k tokens). */
export const PASSAGES_MAX_CHARS = 16_000

export interface MaterialText {
  filename: string
  pages: number
  text: string
  /** true quando o PDF deve ir como TEXTO, não como arquivo. */
  large: boolean
}

type FilePart = { type: "file"; mediaType?: string; url?: string; filename?: string }

function isPdfPart(p: unknown): p is FilePart {
  const f = p as FilePart
  return f?.type === "file" && f.mediaType === "application/pdf" && typeof f.url === "string"
}

function base64OfDataUrl(url: string): string | null {
  const i = url.indexOf("base64,")
  return i >= 0 ? url.slice(i + 7) : null
}

/** Extrai o texto de um PDF em data URL. Nunca lança: falha vira `null`. */
export async function extractPdfText(url: string, filename = "material.pdf"): Promise<MaterialText | null> {
  const b64 = base64OfDataUrl(url)
  if (!b64) return null
  try {
    const { extractText, getDocumentProxy } = await import("unpdf")
    const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(b64, "base64")))
    const { totalPages, text } = await extractText(pdf, { mergePages: true })
    const clean = String(text ?? "").replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").trim()
    return {
      filename,
      pages: totalPages,
      text: clean,
      large: totalPages > LARGE_PDF_PAGES || clean.length > LARGE_PDF_CHARS,
    }
  } catch {
    return null
  }
}

/** Extrai TODOS os PDFs anexados na conversa (em paralelo). */
export async function extractMaterialTexts(messages: UIMessage[]): Promise<MaterialText[]> {
  const parts = messages.flatMap((m) => m.parts.filter(isPdfPart)) as FilePart[]
  const seen = new Set<string>()
  const unique = parts.filter((p) => {
    const key = `${p.filename ?? ""}:${(p.url ?? "").length}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const out = await Promise.all(unique.map((p) => extractPdfText(p.url!, p.filename ?? "material.pdf")))
  return out.filter((x): x is MaterialText => x !== null && x.text.length > 0)
}

// ── TRECHOS RELEVANTES ───────────────────────────────────────────────────

const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")

const STOP = new Set(
  "a o as os um uma de da do das dos e em no na nos nas que para por com se como mais mas ao aos sua seu sobre isso esse essa este esta ele ela eles elas eu voce me te nao sim ja muito tem ter foi ser era sao the and of to in is it".split(
    " ",
  ),
)

/** Parágrafos de tamanho razoável (o texto de PDF vem com quebras ruins). */
export function chunkPassages(text: string, target = 700): string[] {
  const paras = text.split(/\n{2,}|\n(?=[A-ZÀ-Ú—–-])/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean)
  const out: string[] = []
  let cur = ""
  for (const p of paras) {
    if ((cur + " " + p).length > target && cur) {
      out.push(cur)
      cur = p
    } else {
      cur = cur ? `${cur} ${p}` : p
    }
  }
  if (cur) out.push(cur)
  return out
}

/**
 * Seleciona os trechos do material que mais têm a ver com o turno.
 *
 * Pontuação simples por termos (sem acento, sem palavras vazias). É o
 * suficiente para o propósito: dar ao modelo TEXTO REAL para citar e
 * ensinar, em vez do livro inteiro (caro e lento) ou de nada (o que leva a
 * inventar). Mantém a ordem original dos trechos escolhidos.
 */
export function relevantPassages(text: string, terms: string[], maxChars = PASSAGES_MAX_CHARS): string {
  const chunks = chunkPassages(text)
  const keys = [
    ...new Set(
      terms
        .flatMap((t) => norm(t).split(/[^a-z0-9]+/))
        .filter((w) => w.length >= 4 && !STOP.has(w)),
    ),
  ]
  if (keys.length === 0 || chunks.length === 0) return text.slice(0, maxChars)
  const scored = chunks.map((c, i) => {
    const n = norm(c)
    let s = 0
    for (const k of keys) {
      const hits = n.split(k).length - 1
      if (hits) s += 1 + Math.min(3, hits - 1) * 0.25
    }
    // Trecho com aspas/diálogo e linguagem figurada tende a ser útil como exemplo.
    if (/[“"«]/.test(c)) s += 0.2
    return { i, c, s }
  })
  const picked: typeof scored = []
  let size = 0
  for (const x of [...scored].sort((a, b) => b.s - a.s)) {
    if (x.s <= 0) break
    if (size + x.c.length > maxChars) continue
    picked.push(x)
    size += x.c.length
  }
  // Sem nenhum termo casando: o começo do material, que pelo menos é real.
  if (picked.length === 0) return text.slice(0, maxChars)
  return picked
    .sort((a, b) => a.i - b.i)
    .map((x) => x.c)
    .join("\n\n")
}

// ── MENSAGENS PARA O MODELO ──────────────────────────────────────────────

/**
 * Troca os PDFs GRANDES das mensagens por texto. `mode`:
 *   • "full"     → texto completo (análise do material);
 *   • "passages" → só os trechos relevantes aos `terms`.
 * PDFs pequenos continuam como arquivo.
 */
export function withMaterialAsText(
  messages: UIMessage[],
  materials: MaterialText[],
  mode: "full" | "passages",
  terms: string[] = [],
): UIMessage[] {
  if (!materials.some((m) => m.large)) return messages
  const byName = new Map(materials.map((m) => [m.filename, m]))
  return messages.map((m) => ({
    ...m,
    parts: m.parts.map((p) => {
      if (!isPdfPart(p)) return p
      const mat = byName.get((p as FilePart).filename ?? "material.pdf")
      if (!mat || !mat.large) return p
      const body =
        mode === "full"
          ? sampleForAnalysis(mat.text)
          : relevantPassages(mat.text, terms)
      const head =
        mode === "full"
          ? `[MATERIAL ANEXADO PELO ALUNO: "${mat.filename}", ${mat.pages} páginas — texto extraído pelo servidor${
              mat.text.length > ANALYSIS_SAMPLE_CHARS ? "; AMOSTRA espalhada do começo ao fim, partes separadas por […]" : ""
            }]`
          : `[TRECHOS DO MATERIAL ANEXADO PELO ALUNO: "${mat.filename}", ${mat.pages} páginas — selecionados pelo servidor para este turno. Cite SOMENTE o que está aqui, copiado exatamente. Se precisar de algo que não está nestes trechos, diga que não encontrou no material.]`
      return { type: "text", text: `${head}\n\n${body}` } as (typeof m.parts)[number]
    }),
  }))
}

// ── VALIDAÇÃO DE CITAÇÕES (princípio 1) ──────────────────────────────────

export const squash = (s: string) => norm(s).replace(/[^a-z0-9]/g, "")

/** Trechos entre aspas com pelo menos `minWords` palavras. */
export function quotedSpans(text: string, minWords = 4): Array<{ quote: string; index: number }> {
  const out: Array<{ quote: string; index: number }> = []
  const re = /[“"«]([^”"»\n]{8,400})[”"»]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const q = m[1].trim()
    if (q.split(/\s+/).length >= minWords) out.push({ quote: q, index: m.index })
  }
  return out
}

/** O contexto antes da citação a atribui ao material? */
export const ATTRIBUTION =
  /\b(?:livro|obra|trecho|texto|material|autora?|narrador|cap[íi]tulo|p[áa]gina|romance|conto|poema|verso|estrofe|personagem|diz|afirma|escreve|descreve|narra|lemos|aparece)\b/i

/**
 * Citações do tutor que NÃO estão no material, embora apresentadas como se
 * estivessem. Só conta como inventada a citação ATRIBUÍDA ao material pelo
 * contexto (exemplo criado e declarado como tal é legítimo).
 */
export function fabricatedQuotes(modelText: string, materialText: string): string[] {
  if (!materialText) return []
  const hay = squash(materialText)
  const out: string[] = []
  // CITAÇÃO EM BLOCO ("> ...") é apresentada como trecho por definição — no
  // chat ela aparece destacada como citação, com ou sem aspas. Medido no
  // livro real: o modelo escreveu "> A dor dele era uma tempestade em seu
  // coração." numa explicação, e não está na obra.
  for (const m of modelText.matchAll(/^>\s*(.+)$/gm)) {
    const q = m[1].replace(/^["“«]|["”»]$/g, "").trim()
    if (q.split(/\s+/).length < 4) continue
    const sq = squash(q)
    if (sq.length >= 12 && !hay.includes(sq)) out.push(q)
  }
  for (const { quote, index } of quotedSpans(modelText)) {
    const before = modelText.slice(Math.max(0, index - 140), index)
    const declaredExample = /\b(?:exemplo\s+(?:criado|inventado|meu|nosso|ilustrativo)|por\s+exemplo,\s+uma\s+frase\s+como|imagine)\b/i.test(before)
    if (declaredExample) continue
    if (!ATTRIBUTION.test(before)) continue
    const sq = squash(quote)
    if (sq.length < 12) continue
    if (!hay.includes(sq)) out.push(quote)
  }
  return [...new Set(out)]
}

/** Nota escrita pelo SERVIDOR quando o tutor citou algo que não está no material. */
export function fabricatedQuoteNote(rawQuotes: string[], language: string | null): string {
  // A mesma citação aparece em bloco e entre aspas: uma vez só na nota.
  // Medido (dez/2026): "não encontrei “X…”; “X…”".
  const seen = new Set<string>()
  const quotes: string[] = []
  for (const q of rawQuotes) {
    const clean = q.trim().replace(/^[“"«]+|[”"»]+$/g, "").trim()
    const k = squash(clean)
    if (!k || seen.has(k)) continue
    seen.add(k)
    quotes.push(clean)
  }
  const list = quotes.map((q) => `“${q.length > 90 ? q.slice(0, 87) + "…" : q}”`).join("; ")
  if (language === "en") {
    return `**Correction from Atenis:** I couldn't find ${list} in your material. Treat ${quotes.length > 1 ? "them" : "it"} as an illustrative example, not a quote from the text.`
  }
  if (language === "es") {
    return `**Corrección de Atenis:** no encontré ${list} en tu material. Tómal${quotes.length > 1 ? "os" : "o"} como ejemplo ilustrativo, no como cita del texto.`
  }
  return `**Correção do Atenis:** não encontrei ${list} no seu material. Considere ${quotes.length > 1 ? "esses trechos" : "esse trecho"} como exemplo ilustrativo, não como citação do texto.`
}

// ── AMOSTRA PARA A ANÁLISE ───────────────────────────────────────────────

/** Teto da amostra mandada à análise do material (~16k tokens). */
export const ANALYSIS_SAMPLE_CHARS = 45_000

/**
 * Amostra do material ESPALHADA do começo ao fim, para a análise.
 *
 * Medido: mandar o livro inteiro (~55 mil tokens) à análise levava 20 s no
 * caso bom e 167 s no ruim — e a rota tem limite de 30 s em produção, então o
 * turno seria cortado no meio. A análise precisa saber O QUE o material cobre
 * e achar trechos-âncora; não precisa ler cada página. Os turnos de ensino
 * continuam buscando trechos no texto COMPLETO.
 */
export function sampleForAnalysis(text: string, maxChars = ANALYSIS_SAMPLE_CHARS): string {
  if (text.length <= maxChars) return text
  const windows = 12
  const size = Math.floor(maxChars / windows)
  const step = Math.floor((text.length - size) / (windows - 1))
  const parts: string[] = []
  for (let w = 0; w < windows; w++) {
    let start = w * step
    // Alinha no começo de um parágrafo, se houver um perto.
    const nl = text.indexOf("\n", start)
    if (nl >= 0 && nl - start < 300) start = nl + 1
    parts.push(text.slice(start, start + size).trim())
  }
  return parts.join("\n\n[…]\n\n")
}

/**
 * Mantém só os trechos que estão LITERALMENTE no material.
 *
 * O prompt da análise pede cópia literal, e o modelo às vezes parafraseia —
 * medido no livro real: 2 das 3 âncoras exibidas não estavam no texto. Como
 * a âncora é exibida ao aluno como citação, paráfrase aqui é citação
 * inventada. Comparação sem acento, sem pontuação e sem espaços, porque o
 * texto de PDF vem com espaçamentos quebrados.
 */
export function verifyExcerpts(excerpts: string[], materialText: string): string[] {
  if (!materialText) return []
  const hay = squash(materialText)
  return excerpts.filter((e) => {
    const sq = squash(e)
    return sq.length >= 12 && hay.includes(sq)
  })
}
