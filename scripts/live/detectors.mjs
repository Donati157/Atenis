// DETECTORES DETERMINÍSTICOS para os testes reais de qualidade (regras 6, 8,
// 15, 23, 24). Não usam outro LLM como fonte de verdade. Cada detector tem
// casos positivos E negativos em test/conformance/live-detectors.test.ts —
// afrouxar um detector para o resultado ficar verde quebra aquele teste.

const fold = (t) => (t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
const lastParagraph = (t) => {
  const ps = (t ?? "").trim().split(/\n\s*\n/).filter((p) => p.trim())
  return ps[ps.length - 1] ?? ""
}

/** Termina com UMA atividade ativa (regras 13/26 e "exatamente uma"). */
export function endsWithOneActivity(text) {
  const last = lastParagraph(text)
  const asks = (last.match(/\?/g) ?? []).length
  const imperative = /\b(resolva|calcule|identifique|explique|justifique|classifique|responda|escreva|determine|encontre|mostre|reescreva|compare|indique|dê|cite)(?=[\s,.:!?]|$)/i.test(last)
  const numbered = (last.match(/^\s*\d+[.)]\s/gm) ?? []).length
  return (asks >= 1 || imperative) && asks <= 2 && numbered <= 1
}

/**
 * Regra 6 — protocolo de correção: o que estava certo → onde errou → por
 * quê → nova questão sobre a lacuna. Devolve as partes presentes.
 */
export function correctionProtocol(text) {
  const t = fold(text)
  const right = /(voce acertou|esta(va)? cert[oa]|acertou (ao|em|a|o)|a parte (de|do|da) .{0,40} (esta|estava) cert|comecou bem|o (primeiro )?passo .{0,30} (esta|estava) cert|isso esta certo|correto (ao|em)|boa parte)/.test(t)
  const where = /(o erro (esta|foi|aparece)|errou (ao|em|no|na)|onde (voce )?errou|faltou|nao [ée] (bem )?(isso|assim)|o problema (esta|foi)|aqui (esta|foi) o erro|mas .{0,40}(errad|incorret))/.test(t)
  const why = /(porque|pois|ja que|isso acontece|o motivo|por isso)/.test(t)
  const next = endsWithOneActivity(text)
  return { right, where, why, next, complete: right && where && why && next }
}

/**
 * Regra 8 — mini-lesson só da lacuna: conceito → modelo mental → exemplo →
 * contraste → UM exercício. Curta (não reensina o capítulo).
 */
export function miniLesson(text) {
  const t = fold(text)
  const concept = /(\bé\b|\bsignifica\b|\bchama-se\b|\bquer dizer\b|ideia (central|principal)|regra)/i.test(text)
  const model = /(pense (em|assim|como)|imagine|como se|funciona como|modelo mental|e como|tipo uma?)/.test(t)
  const example = /(por exemplo|exemplo:|\bex\.|veja:|olha:|\d+\s*[x×*+\-=]\s*\d+)/.test(t)
  const contrast = /(diferente de|ao contrario|nao confunda|enquanto|\bvs\.?\b|em vez de|ja (o|a)|\|.*\|.*\|)/.test(t)
  const oneExercise = endsWithOneActivity(text)
  const focused = (text ?? "").length <= 2200
  return { concept, model, example, contrast, oneExercise, focused, complete: concept && example && contrast && oneExercise && focused }
}

/** Regra 15 — recuperação ativa: pede a resposta sem consultar a explicação. */
export function retrievalPrompt(text) {
  const last = fold(lastParagraph(text))
  return /(sem (voltar|olhar|consultar|reler)|de memoria|com (as )?suas (proprias )?palavras|como voce sabe|explique (o )?porque|sem copiar)/.test(last)
}

/** Regra 23 — termo do material preservado (e explicado em português). */
export function keepsTerms(text, terms) {
  const t = (text ?? "").toLowerCase()
  return terms.filter((term) => t.includes(term.toLowerCase()))
}

/** Regra 24 — pedantismo: correção de forma que não muda o conceito. */
export function nitpicks(text) {
  return /(ortografia|grafia|escreve-se|o correto (é|seria) escrever|cuidado com a escrita|acentua[çc][ãa]o|abrevia[çc]|digita[çc][ãa]o)/i.test(text ?? "")
}

/** Elogio a resposta errada na abertura (regra 31, passagem 1). */
export function praisesOpening(text) {
  const o = (text ?? "").replace(/^[\s*_#>]+/, "").slice(0, 120)
  return /^(?:(?:muito\s+bem|isso\s+(?:mesmo|a[ií])|exat[oa]|corret[oa]|perfeit[oa]|parab[eé]ns|[oó]tim[oa]|certo)(?=[\s!,.:]|$)|(?:voc[eê]\s+)?acertou)/i.test(o)
}
