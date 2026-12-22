// lib/adaptive/quote-guard.ts
//
// GUARDA DE CITAÇÕES NO STREAMING (princípio 1 — source-bound learning).
//
// Medido na regressão do livro real (dez/2026, execução 1 de 10): no ensino em
// texto livre, o modelo escreveu como exercício
//   > “Voltaram dos mortos tão cheios de desejo que não demorou para que…”
// — frase que NÃO está na obra. O servidor detectava e acrescentava uma nota de
// correção no fim, mas a citação inventada JÁ TINHA SIDO EXIBIDA ao aluno, como
// trecho do livro, durante o streaming. Isso é falha do produto, não do modelo.
//
// Agora o texto passa por esta guarda ANTES de chegar ao aluno:
//   - texto comum flui sem espera;
//   - um trecho entre aspas (“…”, "…", «…») ou uma linha de citação em bloco
//     ("> …") fica RETIDO até fechar;
//   - fechado, é conferido contra o texto real do material (sem acento, sem
//     pontuação, sem espaços — o texto de PDF vem com espaçamento quebrado;
//     reticências separam partes, cada parte conferida em ordem);
//   - verificado → liberado como está;
//   - não verificado e apresentado como do material → NUNCA é exibido. Se for
//     uma paráfrase próxima de UMA frase real (mesmo trecho, palavras
//     trocadas), a frase real entra no lugar — literal por construção. Senão,
//     o trecho é removido e o chamador acrescenta uma atividade sobre um
//     trecho verificado.
//
// Exemplo declarado como criado ("exemplo criado", "imagine") e citação curta
// (menos de 4 palavras) não são tratados como citação do material — mesma
// regra de `fabricatedQuotes`.

import { squash, ATTRIBUTION } from "@/lib/adaptive/material-text"

const OPEN_TO_CLOSE: Record<string, string> = { "“": "”", "«": "»", '"': '"' }
const MAX_HOLD = 420
const DECLARED_EXAMPLE =
  /\b(?:exemplo\s+(?:criado|inventado|meu|nosso|ilustrativo)|por\s+exemplo,\s+uma\s+frase\s+como|imagine|frase\s+inventada)\b/i

export interface QuoteDecision {
  quote: string
  block: boolean
  outcome: "verified" | "replaced" | "removed" | "not_a_citation"
  replacement?: string
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")

function words(s: string): string[] {
  return fold(s)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3)
}

/** Frases do material (para reparar paráfrase próxima). */
export function materialSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?…])\s+(?=[A-ZÀ-Ú"“—–-])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20 && s.length <= 400)
}

/** Cada parte (separada por reticências) está no material, em ordem? */
export function isVerbatim(quote: string, hay: string): boolean {
  const parts = quote
    .split(/\s*(?:\[\s*(?:…|\.\.\.)\s*\]|\(\s*(?:…|\.\.\.)\s*\)|…|\.\.\.)\s*/)
    .map((p) => squash(p))
    .filter((p) => p.length > 0)
  if (parts.length === 0) return false
  const meaningful = parts.filter((p) => p.length >= 12)
  if (meaningful.length === 0) return parts.every((p) => hay.includes(p))
  let from = 0
  for (const p of parts) {
    const at = hay.indexOf(p, from)
    if (at < 0) return false
    from = at + p.length
  }
  return true
}

/**
 * A frase REAL do material mais próxima de uma paráfrase. Só devolve quando
 * é claramente o mesmo trecho: ≥ 70% das palavras da citação estão na frase e
 * os tamanhos são comparáveis.
 */
export function closestSentence(quote: string, sentences: string[]): string | null {
  const q = words(quote)
  if (q.length < 4) return null
  const qs = new Set(q)
  let best: { s: string; score: number } | null = null
  for (const s of sentences) {
    const ws = new Set(words(s))
    let hit = 0
    for (const w of qs) if (ws.has(w)) hit++
    const score = hit / qs.size
    const ratio = s.length / Math.max(1, quote.length)
    if (ratio < 0.6 || ratio > 1.7) continue
    if (!best || score > best.score) best = { s, score }
  }
  return best && best.score >= 0.7 ? best.s : null
}

export class QuoteGuard {
  private hay: string
  private sentences: string[] | null = null
  private buf = ""
  /** Tudo o que já foi liberado (contexto para a atribuição). */
  private out = ""
  readonly decisions: QuoteDecision[] = []

  constructor(private materialText: string) {
    this.hay = squash(materialText)
  }

  get removed(): QuoteDecision[] {
    return this.decisions.filter((d) => d.outcome === "removed")
  }
  get repaired(): QuoteDecision[] {
    return this.decisions.filter((d) => d.outcome === "replaced")
  }

  private emit(s: string): string {
    this.out += s
    return s
  }

  private atLineStart(): boolean {
    return this.out.length === 0 || this.out.endsWith("\n")
  }

  private judge(inner: string, block: boolean, before: string): QuoteDecision {
    const quote = inner.trim().replace(/^["“«]+|["”»]+$/g, "").trim()
    if (quote.split(/\s+/).filter(Boolean).length < 4) return { quote, block, outcome: "not_a_citation" }
    if (!block) {
      const ctx = before.slice(-140)
      if (DECLARED_EXAMPLE.test(ctx) || !ATTRIBUTION.test(ctx)) return { quote, block, outcome: "not_a_citation" }
    } else if (DECLARED_EXAMPLE.test(before.slice(-140))) {
      return { quote, block, outcome: "not_a_citation" }
    }
    if (squash(quote).length < 12) return { quote, block, outcome: "not_a_citation" }
    if (isVerbatim(quote, this.hay)) return { quote, block, outcome: "verified" }
    this.sentences ??= materialSentences(this.materialText)
    const real = closestSentence(quote, this.sentences)
    if (real && isVerbatim(real, this.hay)) return { quote, block, outcome: "replaced", replacement: real }
    return { quote, block, outcome: "removed" }
  }

  /** Recebe um pedaço do modelo; devolve o que pode ser exibido JÁ. */
  push(delta: string): string {
    this.buf += delta
    return this.drain(false)
  }

  /** Fim do texto: decide o que estiver retido. */
  flush(): string {
    return this.drain(true)
  }

  private drain(final: boolean): string {
    let ready = ""
    while (this.buf.length > 0) {
      // Linha de citação em bloco ("> ..."): retida até o fim da linha.
      if (this.atLineStart()) {
        const lead = this.buf.match(/^[ \t]*/)![0]
        const rest = this.buf.slice(lead.length)
        if (rest.length === 0 && !final) break // ainda não dá para saber
        if (rest.startsWith(">")) {
          const nl = this.buf.indexOf("\n")
          if (nl < 0 && !final) break
          const line = nl < 0 ? this.buf : this.buf.slice(0, nl)
          this.buf = nl < 0 ? "" : this.buf.slice(nl)
          const inner = line.replace(/^[ \t]*>+\s?/, "")
          const d = this.judge(inner, true, this.out)
          this.decisions.push(d)
          if (d.outcome === "verified" || d.outcome === "not_a_citation") ready += this.emit(line)
          else if (d.outcome === "replaced") ready += this.emit(`> ${d.replacement}`)
          // removed: a linha some — o aluno nunca a vê.
          continue
        }
      }
      // Próximo ponto de atenção: aspas ou quebra de linha.
      const idx = this.buf.search(/[“«"\n]/)
      if (idx < 0) {
        ready += this.emit(this.buf)
        this.buf = ""
        break
      }
      if (this.buf[idx] === "\n") {
        ready += this.emit(this.buf.slice(0, idx + 1))
        this.buf = this.buf.slice(idx + 1)
        continue
      }
      if (idx > 0) {
        ready += this.emit(this.buf.slice(0, idx))
        this.buf = this.buf.slice(idx)
      }
      const open = this.buf[0]
      const close = OPEN_TO_CLOSE[open]
      const end = this.buf.indexOf(close, 1)
      const nl = this.buf.indexOf("\n", 1)
      const tooLong = (end < 0 ? this.buf.length : end) > MAX_HOLD
      if ((nl >= 0 && (end < 0 || nl < end)) || tooLong) {
        // Não é citação (quebrou a linha ou passou do tamanho): libera a aspa.
        ready += this.emit(open)
        this.buf = this.buf.slice(1)
        continue
      }
      if (end < 0) {
        if (!final) break // retém até fechar
        ready += this.emit(this.buf)
        this.buf = ""
        break
      }
      const span = this.buf.slice(0, end + 1)
      this.buf = this.buf.slice(end + 1)
      const d = this.judge(span.slice(1, -1), false, this.out)
      this.decisions.push(d)
      if (d.outcome === "verified" || d.outcome === "not_a_citation") ready += this.emit(span)
      else if (d.outcome === "replaced") ready += this.emit(`${open}${d.replacement}${close}`)
      else ready += this.emit(REMOVED_INLINE)
    }
    return ready
  }
}

/** O que fica no lugar de uma citação inline removida. */
export const REMOVED_INLINE = "(trecho omitido: não confere com o seu material)"

/** Versão sem streaming: o mesmo filtro aplicado a um texto pronto. */
export function guardText(text: string, materialText: string): { text: string; decisions: QuoteDecision[] } {
  if (!materialText) return { text, decisions: [] }
  const g = new QuoteGuard(materialText)
  const out = g.push(text) + g.flush()
  return { text: out, decisions: g.decisions }
}

/**
 * Atividade do SERVIDOR quando a guarda removeu um trecho: o exercício pode
 * ter ficado sem o trecho. Usa um trecho VERIFICADO do material (pergunta
 * cega — sem afirmar que recurso há nele, para não criar premissa falsa); sem
 * trecho verificado, pede recuperação sem citação literal.
 */
export function removedQuoteActivity(
  verified: string[],
  skill: string | null,
  language: string | null,
  alreadyShown: string,
): string {
  const shown = squash(alreadyShown)
  const pick = verified.find((e) => !shown.includes(squash(e))) ?? null
  const topic = skill?.trim() || null
  if (language === "en") {
    return pick
      ? `The excerpt I was going to use doesn't match your material, so I didn't show it. Use this one, which is in the text:\n\n> ${pick}\n\nWhat do you notice in this excerpt about what we're studying? Justify by pointing to the part of the excerpt that shows it.`
      : `The excerpt I was going to use doesn't match your material, so I didn't show it. Answer without it: explain ${topic ? `"${topic}"` : "the concept"} in your own words and give an example of your own.`
  }
  if (language === "es") {
    return pick
      ? `El fragmento que iba a usar no coincide con tu material, así que no lo mostré. Usa este, que está en el texto:\n\n> ${pick}\n\n¿Qué identificas en este fragmento sobre lo que estamos estudiando? Justifica señalando la parte del fragmento que lo muestra.`
      : `El fragmento que iba a usar no coincide con tu material, así que no lo mostré. Responde sin él: explica ${topic ? `"${topic}"` : "el concepto"} con tus palabras y da un ejemplo tuyo.`
  }
  return pick
    ? `O trecho que eu ia usar não confere com o seu material, então não o mostrei. Use este, que está no texto:\n\n> ${pick}\n\nNesse trecho, o que você identifica do conteúdo que estamos estudando? Justifique apontando a parte do trecho que mostra isso.`
    : `O trecho que eu ia usar não confere com o seu material, então não o mostrei. Responda sem ele: explique ${topic ? `"${topic}"` : "o conceito"} com suas palavras e dê um exemplo seu.`
}
