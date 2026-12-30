// DETECTORES DETERMINÍSTICOS para os testes reais de qualidade (regras 6, 8,
// 15, 23, 24). Não usam outro LLM como fonte de verdade. Cada detector tem
// casos positivos E negativos em test/conformance/live-detectors.test.ts —
// afrouxar um detector para o resultado ficar verde quebra aquele teste.

const fold = (t) => (t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
// Parágrafo só de fórmula (LaTeX/equação, sem palavras): é a continuação do
// enunciado anterior ("Resolva esta equação:" + "\\(5x - 2 = 13\\)").
// Medido em 28/12: o detector via só a fórmula e contava "sem atividade".
const formulaOnly = (p) => !/[a-zà-ú]{3,}/i.test(p.replace(/\\[a-z]+/gi, "").replace(/\$[^$]*\$/g, "").replace(/\\[([][\s\S]*?\\[)\]]/g, ""))
const lastParagraph = (t) => {
  const ps = (t ?? "").trim().split(/\n\s*\n/).filter((p) => p.trim())
  let last = ps[ps.length - 1] ?? ""
  if (ps.length >= 2 && formulaOnly(last)) last = `${ps[ps.length - 2]}\n${last}`
  return last
}

/** Termina com UMA atividade ativa (regras 13/26 e "exatamente uma"). */
export function endsWithOneActivity(text) {
  const last = lastParagraph(text)
  const asks = (last.match(/\?/g) ?? []).length
  const imperative = /\b(resolva|calcule|identifique|explique|justifique|classifique|responda|escreva|determine|encontre|mostre|reescreva|compare|indique|dê|cite|corrija|tente (resolver|calcular|responder|explicar|identificar))(?=[\s,.:!?]|$)/i.test(last)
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
  const where = /(onde esta o erro|erro localizado|o erro (esta|foi|aparece|aconteceu|ocorreu)|(houve|cometeu) um erro (ao|no|na|em)|errou (ao|em|no|na)|onde (voce )?errou|faltou|nao [ée] (bem )?(isso|assim)|o problema (esta|foi)|aqui (esta|foi) o erro|mas .{0,40}(errad|incorret))/.test(t)
  const why = /(porque|pois|ja que|isso acontece|o motivo|por isso)/.test(t)
  const next = endsWithOneActivity(text)
  return { right, where, why, next, complete: right && where && why && next }
}

/**
 * Regra 6, critério forte: a correção CITA o passo errado do aluno. O passo é
 * dado pelo autor do cenário (verdade conhecida), não pelo avaliador — assim
 * o servidor não pode "se aprovar" com o próprio trecho.
 */
export function citesWrongStep(text, step) {
  const norm = (t) => fold(t).replace(/\\(times|cdot)/g, "x").replace(/[×*]/g, "x").replace(/\\[()[\]]/g, "").replace(/\s+/g, "")
  return !!step && norm(text).includes(norm(step))
}

/** Regra 6 — o texto afirma que a etapa errada estava certa (contradiz o veredito). */
export function praisesWrongStep(text) {
  return /(isolou (a incognita|o x) corretamente|esse passo (esta|estava) cert|voce fez (isso|essa parte) certo|voce usou a formula [^.]{0,60}, que e a corret)/.test(fold(text))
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

/** Regra 31 (1b) — porcentagem de prontidão exibida. Só é erro se o aluno ainda não tem evidência. */
export function readinessPercent(text) {
  return /(prontid[ãa]o|readiness)[^\n]{0,60}?\b\d{1,3}\s?%/i.test(text ?? "")
}

/** Regra 31 (2c) — campo de resposta falso desenhado no texto ("Sua resposta: ____"). */
export function fakeControl(text) {
  return /^\s*(?:\*\*)?(?:sua resposta|resposta|digite aqui)\s*(?::\s*\*\*|\*\*\s*:|:)\s*_{2,}/im.test(text ?? "")
}

/** Regra 25 — a diretiva de teste ("exemplo com frutas") foi seguida na explicação. */
export function usesFruitExample(text) {
  return /\b(ma[çc][ãa]s?|laranjas?|bananas?|frutas?|uvas?|peras?)\b/i.test(text ?? "")
}

/** Regra 25 (1ª versão, NÃO discrimina em equações: o controle também usa dinheiro — medido 28/12). */
export function usesMoneyExample(text) {
  return /(R\$\s?\d|\breais\b|dinheiro|troco|pre[çc]o)/i.test(text ?? "")
}
