// lib/skill/corrector-integrity.ts
//
// CORRETORES (ENEM / AP / GCD) e a constituição — regra 1 ("nunca invente
// citação") aplicada a quem cita a REDAÇÃO do aluno.
//
// Os corretores pedem ao modelo "cite passagens exatas" (justificativa,
// feedback). Nada conferia: uma frase que o aluno NÃO escreveu podia ser
// apresentada como dele, e a nota "justificada" por ela. Aqui, com a redação
// digitada, cada trecho entre aspas nesses campos é conferido contra o texto
// real (mesma guarda do chat, lib/adaptive/quote-guard.ts); o que não confere
// sai e é sinalizado. Redação só em imagem: não há texto para conferir — a
// resposta diz isso (`quotesVerified: false`), sem fingir que conferiu.
//
// Fora do escopo de propósito: `suggestions` e `revisionExample` são
// propostas do corretor (frases novas), não citações da redação.
//
// Soma, níveis e limites por critério já são do servidor
// (normalizeEnemAnalysis / normalizeApAnalysis / normalizeGcdAnalysis).

import { guardText } from "@/lib/adaptive/quote-guard"

const OMITTED_MATERIAL = /\(trecho omitido: não confere com o seu material\)/g

export interface CorrectionQuoteReport {
  quotesVerified: boolean
  removedQuotes: number
}

export function verifyCorrectionQuotes<T extends Record<string, unknown>>(
  items: T[],
  essay: string | null | undefined,
  fields: string[] = ["feedback", "justification"],
  language: "pt" | "en" = "pt",
): { items: T[]; report: CorrectionQuoteReport } {
  const text = typeof essay === "string" ? essay.trim() : ""
  if (!text) return { items, report: { quotesVerified: false, removedQuotes: 0 } }
  let removed = 0
  const marker = language === "en" ? "(excerpt omitted: not found in your essay)" : "(trecho omitido: não está na sua redação)"
  const out = items.map((it) => {
    const copy: Record<string, unknown> = { ...it }
    for (const f of fields) {
      const v = copy[f]
      if (typeof v !== "string" || !v) continue
      const g = guardText(v, text)
      const n = g.decisions.filter((d) => d.outcome === "removed").length
      if (n > 0) {
        removed += n
        copy[f] = g.text.replace(OMITTED_MATERIAL, marker)
      }
    }
    return copy as T
  })
  if (removed > 0) console.warn(`[atenis] corretor: ${removed} citação(ões) que não estão na redação foram removidas`)
  return { items: out, report: { quotesVerified: true, removedQuotes: removed } }
}
