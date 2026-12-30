// lib/adaptive/evaluator.ts
//
// AVALIAÇÃO ACADÊMICA EM CAMADAS — separada da geração pedagógica.
//
// Uma avaliação errada contamina tudo o que vem depois: knowledge state,
// evidência, prontidão, escolha da próxima habilidade, mini-lição e simulado.
// Por isso o veredito não sai de uma chamada só a um modelo barato:
//
//   1. DETERMINÍSTICO primeiro: "não sei"/em branco não precisa de modelo.
//   2. ROTEAMENTO pelo tipo de pergunta (decidido pelo servidor, não pelo
//      modelo): interpretação de trecho/figura de linguagem vai DIRETO ao
//      avaliador mais capaz — uma chamada só, sem avaliação dupla. Medido
//      (dez/2026): o gpt-4o-mini aceitou "metáfora" numa frase literal em 5
//      de 8 chamadas.
//   3. Perguntas objetivas (conta, definição, química) vão ao avaliador
//      rápido. O servidor CONFERE o veredito contra a solução do próprio
//      avaliador (número final, rótulo da figura). Contradição, veredito
//      parcial ou pedido de esclarecimento → escala ao avaliador mais capaz.
//   4. CONTESTAÇÃO do aluno → sempre o avaliador mais capaz.
//   5. INCONCLUSIVO: o avaliador mais capaz também se contradiz, ou a
//      resposta do aluno é ambígua. Nenhuma evidência é gravada; o tutor faz
//      uma pergunta de esclarecimento acadêmico específica.
//
// A "confiança" declarada por um modelo nunca é usada como prova de
// correção. O que conta é a coerência entre o veredito e a solução que o
// próprio avaliador escreveu, conferida pelo servidor.

import type { LanguageModel } from "ai"
import {
  evaluateAnswer,
  citedExcerpts,
  quotesSomething,
  studentFinalNumber,
  type AnswerVerdict,
  type AnswerKey,
  type EvaluateAnswerArgs,
} from "@/lib/adaptive/answer-eval"

export interface JudgeHandle {
  model: LanguageModel
  providerOptions?: Record<string, Record<string, unknown>>
  /** Rótulo para medição de custo (id do modelo). */
  label?: string
}

export interface AssessArgs extends Omit<EvaluateAnswerArgs, "model" | "providerOptions" | "reconcile" | "onUsage"> {
  onUsage?: (label: string, u: { inputTokens: number; outputTokens: number; reasoningTokens: number }) => void
  models: { primary: JudgeHandle; escalation: JudgeHandle | null }
  /** Idioma das mensagens do servidor (esclarecimento). */
  language?: string | null
}

export type AssessRoute = "deterministic" | "primary" | "escalated" | "direct-escalation" | "failed"

export interface Assessment {
  status: "decided" | "inconclusive"
  verdict: AnswerVerdict | null
  route: AssessRoute
  /** Por que escalou / por que ficou inconclusivo (log e auditoria). */
  reasons: string[]
  /** Pergunta de esclarecimento acadêmico, quando inconclusivo. */
  clarification: string | null
  /** Quantas chamadas a modelo foram feitas. */
  calls: number
}

// ─── 1. DETERMINÍSTICO ────────────────────────────────────────────────────

const NO_ATTEMPT =
  /^(?:n[aã]o\s+sei|sei\s+l[aá]|n[aã]o\s+fa[cç]o\s+(?:a\s+)?(?:menor\s+)?ideia|n[aã]o\s+lembro|n[aã]o\s+tenho\s+ideia|idk|i\s+don'?t\s+know|no\s+idea|\?+)[\s.!…]*$/i

/** Mais de uma questão numerada no pedido (simulado): o modelo separa os itens. */
export function isMultiQuestion(question: string): boolean {
  return (question.match(/(?:^|\n)\s*(?:\*\*)?(?:quest[aã]o|question)\s*\d+/gi) ?? []).length >= 2
}

export function noAttemptVerdict(question: string, answer: string): AnswerVerdict | null {
  if (isMultiQuestion(question)) return null
  if (!NO_ATTEMPT.test(answer.trim())) return null
  return {
    solution: "",
    finalAnswer: "",
    kind: "answered",
    items: [{ comparison: "O aluno disse que não sabe.", wrongPart: "", missingPart: "", skillIndex: null, verdict: "incorrect", errorType: null }],
    needsClarification: false,
    clarifyingQuestion: "",
  }
}

// ─── 2. ROTEAMENTO ────────────────────────────────────────────────────────

/**
 * A pergunta exige INTERPRETAÇÃO (trecho, figura, sentido, inferência)? Aí o
 * avaliador rápido é o elo fraco medido; vai direto ao mais capaz.
 */
export function needsInterpretation(question: string, excerpts: string[] = []): boolean {
  if (citedExcerpts(question, excerpts).length > 0 || quotesSomething(question)) return true
  return /\b(?:figuras?\s+de\s+linguagem|recursos?\s+(?:de\s+linguagem|expressivos?|estil[ií]sticos?|liter[aá]rios?)|figure\s+of\s+speech|literary\s+device|interpret|sugere|sugerem|cr[ií]tica|sentido\s+(?:da|do|de)|infer|ironia|met[aá]fora|personifica|hip[ée]rbole|meton[ií]mia|eu\s+l[ií]rico|narrador)/i.test(
    question,
  )
}

// ─── 3. CONFERÊNCIA DO VEREDITO ───────────────────────────────────────────

const FIGURES: Array<[string, RegExp]> = [
  ["metáfora", /\bmet[aá]foras?\b|\bmetaphors?\b|compara[cç][aã]o\s+(?:impl[ií]cita|sem\s+(?:o\s+)?(?:conectivo|como))/i],
  ["comparação", /\bcompara[cç][aã]o\b|\bcompara[cç][oõ]es\b|\bs[ií]miles?\b|\bsimile\b|\bcomparison\b/i],
  ["personificação", /\bpersonifica[cç][aã]o\b|\bprosopop[eé]ia\b|\banimiza[cç][aã]o\b|\bpersonification\b/i],
  ["hipérbole", /\bhip[eé]rboles?\b|\bhyperbole\b/i],
  ["metonímia", /\bmeton[ií]mias?\b|\bsin[eé]doque\b|\bmetonymy\b/i],
  ["antítese", /\bant[ií]teses?\b|\bantithesis\b/i],
  ["paradoxo", /\bparadoxos?\b|\box[ií]moros?\b|\bparadox\b|\boxymoron\b/i],
  ["ironia", /\bironias?\b|\birony\b/i],
  ["eufemismo", /\beufemismos?\b|\beuphemism\b/i],
  ["gradação", /\bgrada[cç][aã]o\b|\bcl[ií]max\b/i],
  ["sinestesia", /\bsinestesias?\b|\bsynesthesia\b/i],
  ["onomatopeia", /\bonomatop[eé]ias?\b|\bonomatopoeia\b/i],
  ["aliteração", /\balitera[cç][aã]o\b|\balliteration\b/i],
  ["assonância", /\basson[aâ]ncia\b|\bassonance\b/i],
  ["anáfora", /\ban[aá]foras?\b|\banaphora\b/i],
  ["pleonasmo", /\bpleonasmos?\b/i],
  ["elipse", /\belipses?\b|\bzeugmas?\b/i],
  ["hipérbato", /\bhip[eé]rbato\b|\binvers[aã]o\b/i],
  ["polissíndeto", /\bpoliss[ií]ndeto\b/i],
  ["assíndeto", /\bass[ií]ndeto\b/i],
  ["catacrese", /\bcatacreses?\b/i],
  ["apóstrofe", /\bap[oó]strofe\b/i],
  ["perífrase", /\bper[ií]frase\b|\bantonom[aá]sia\b/i],
]

const LITERAL =
  /\b(?:nenhum[a]?\s+(?:figura|recurso)|n[aã]o\s+h[aá]\s+(?:figura|recurso)|sem\s+figura|(?:frase|sentido|linguagem|trecho)\s+(?:literal|denotativ[oa])|literal(?:mente)?|denotativ[oa]|no\s+figure|literal\s+sentence)\b/i

/** Rótulos de figura citados, na ordem em que aparecem. */
export function figureLabels(text: string): string[] {
  const found: Array<{ label: string; at: number }> = []
  for (const [label, re] of FIGURES) {
    const m = re.exec(text)
    if (m) found.push({ label, at: m.index })
  }
  // "comparação implícita" é metáfora: não conta também como comparação.
  const sorted = found.sort((a, b) => a.at - b.at)
  const labels = sorted.map((f) => f.label)
  if (labels.includes("metáfora") && /compara[cç][aã]o\s+(?:impl[ií]cita|sem)/i.test(text)) {
    return labels.filter((l) => l !== "comparação")
  }
  return labels
}

/** A solução do avaliador diz que o trecho é literal (sem figura)? */
export function judgeSaysLiteral(finalAnswer: string): boolean {
  return LITERAL.test(finalAnswer) && figureLabels(finalAnswer).length === 0
}

function numbersInFinal(text: string): number[] {
  const re = /-?\d+\s*\/\s*\d+|-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?/g
  return (text.match(re) ?? [])
    .map((m) => {
      const t = m.replace(/\s+/g, "")
      const frac = t.match(/^(-?\d+)\/(\d+)$/)
      if (frac) return Number(frac[2]) === 0 ? NaN : Number(frac[1]) / Number(frac[2])
      return Number((/^-?\d{1,3}(?:\.\d{3})+/.test(t) ? t.replace(/\./g, "") : t).replace(",", "."))
    })
    .filter((n) => Number.isFinite(n))
}

/**
 * O veredito contradiz a solução que o PRÓPRIO avaliador escreveu?
 * Só para uma questão (simulado segue item a item do avaliador).
 */
/** Palavras/números da resposta do aluno (ignora pontuação e "R$"). */
export function answerWords(answer: string): number {
  return (answer.toLowerCase().match(/[\p{L}\p{N}]+(?:[.,][\p{N}]+)*/gu) ?? []).filter((w) => w !== "r").length
}

/** Pergunta só a parte que faltou, a partir das exigências do gabarito cego. */
export function missingPartQuestion(key: AnswerKey, language: string | null): string {
  const rest = key.items[0].requirements.slice(1).join("; ")
  if (language === "en") return `You answered part of it. The question also asks: ${rest}. What is your answer to that part?`
  if (language === "es") return `Respondiste una parte. La pregunta también pide: ${rest}. ¿Cuál es tu respuesta a esa parte?`
  return `Você respondeu uma parte. A pergunta também pede: ${rest}. Qual é a sua resposta para essa parte?`
}

export function contradictions(
  verdict: AnswerVerdict,
  question: string,
  answer: string,
  key?: AnswerKey | null,
): string[] {
  if (verdict.kind !== "answered" || verdict.items.length !== 1) return []
  const v = verdict.items[0].verdict
  const out: string[] = []
  // Referência: o gabarito cego, quando há (uma questão só); senão, a
  // solução que o próprio avaliador escreveu.
  const ref = key && key.items.length === 1 ? key.items[0].finalAnswer : verdict.finalAnswer

  // Número final.
  const expected = numbersInFinal(ref)
  const given = studentFinalNumber(answer)
  if (expected.length === 1 && given != null) {
    const same = Math.abs(given - expected[0]) <= 1e-9 * Math.max(1, Math.abs(expected[0]))
    if (same && v === "incorrect") out.push("numero_igual_julgado_errado")
    if (!same && v === "correct") out.push("numero_diferente_julgado_certo")
  }

  // Rótulo da figura de linguagem (só se a pergunta é sobre recurso/figura).
  const isFigure = /recurso|figura|figure|device/i.test(question)
  if (isFigure) {
    const student = figureLabels(answer)
    const claimed = student[0] ?? null
    const refLabels = figureLabels(ref)
    if (claimed) {
      if (judgeSaysLiteral(ref) && v === "correct") out.push("trecho_literal_julgado_certo")
      if (refLabels.length > 0 && !refLabels.includes(claimed) && v === "correct") out.push("rotulo_diferente_julgado_certo")
      if (refLabels.length > 0 && refLabels.includes(claimed) && student.every((l) => refLabels.includes(l)) && v === "incorrect")
        out.push("rotulo_igual_julgado_errado")
    }
  }

  // Pergunta de várias partes (gabarito cego) e resposta de uma ou duas
  // palavras aceita como completa. Medido: "8" para "qual a média E foi
  // aprovado?" passou até pelo avaliador mais capaz, 1 em 3. Uma resposta
  // desse tamanho não cobre duas exigências — não vira domínio; o servidor
  // pergunta a parte que faltou.
  if (
    key &&
    key.items.length === 1 &&
    key.items[0].requirements.length > 1 &&
    v === "correct" &&
    answerWords(answer) <= 2
  )
    out.push("resposta_curta_para_pergunta_multiparte")

  // O avaliador ACEITOU e a resposta dele diverge do gabarito cego. Só o
  // aceite contamina evidência; quando ele rejeita, a solução dele cita
  // rótulos em negação ("não há personificação") — medido: virava falso
  // "inconclusivo" em frase literal julgada certo como incorreta. Rejeição
  // de resposta que bate com o gabarito já é pega por rotulo_igual/numero_igual.
  if (key && key.items.length === 1 && v === "correct") {
    const kn = numbersInFinal(key.items[0].finalAnswer)
    const jn = numbersInFinal(verdict.finalAnswer)
    if (kn.length === 1 && jn.length === 1 && Math.abs(kn[0] - jn[0]) > 1e-9 * Math.max(1, Math.abs(kn[0])))
      out.push("avaliador_diverge_do_gabarito")
    if (isFigure) {
      const kl = figureLabels(key.items[0].finalAnswer)
      const jl = judgeSaysLiteral(verdict.finalAnswer) ? [] : figureLabels(verdict.finalAnswer)
      const kLit = judgeSaysLiteral(key.items[0].finalAnswer)
      if ((kLit && jl.length > 0) || (kl.length > 0 && jl.length > 0 && !jl.some((l) => kl.includes(l))))
        out.push("avaliador_diverge_do_gabarito")
    }
  }
  return [...new Set(out)]
}

// ─── 4. ESCLARECIMENTO ────────────────────────────────────────────────────

export function clarificationFor(question: string, answer: string, language: string | null, fromJudge: string): string {
  const own = fromJudge.trim()
  if (own.length >= 12 && own.length <= 300 && /\?\s*$/.test(own)) return own
  const isFigure = /recurso|figura|figure|device/i.test(question)
  const hasNumber = studentFinalNumber(answer) != null
  if (language === "en") {
    if (isFigure) return "Before I record this: which word or expression in the excerpt shows the device you named — and why?"
    if (hasNumber) return "Before I record this: show me the steps you used to get that number."
    return "Before I record this: explain in one sentence how you got to your answer."
  }
  if (language === "es") {
    if (isFigure) return "Antes de registrarlo: ¿qué palabra o expresión del fragmento muestra el recurso que nombraste, y por qué?"
    if (hasNumber) return "Antes de registrarlo: muéstrame los pasos que usaste para llegar a ese número."
    return "Antes de registrarlo: explícame en una frase cómo llegaste a tu respuesta."
  }
  if (isFigure) return "Antes de eu registrar: qual palavra ou expressão do trecho mostra o recurso que você citou — e por quê?"
  if (hasNumber) return "Antes de eu registrar: me mostra a conta que você fez para chegar nesse número."
  return "Antes de eu registrar: me explica em uma frase como você chegou à sua resposta."
}

// ─── PIPELINE ─────────────────────────────────────────────────────────────

export async function assessAnswer(args: AssessArgs): Promise<Assessment> {
  const { models, language = null, onUsage, ...rest } = args
  const strong = models.escalation
  const reasons: string[] = []
  let calls = 0

  const judge = async (h: JudgeHandle, reconcile: boolean) => {
    calls++
    return evaluateAnswer({
      ...rest,
      model: h.model,
      providerOptions: h.providerOptions,
      reconcile,
      onUsage: onUsage ? (u) => onUsage(h.label ?? "?", u) : undefined,
    })
  }

  const finish = (verdict: AnswerVerdict | null, route: AssessRoute, final: boolean): Assessment => {
    if (!verdict) return { status: "decided", verdict: null, route: "failed", reasons, clarification: null, calls }
    if (verdict.kind === "answered") {
      const c = contradictions(verdict, rest.question, rest.answer, rest.answerKey)
      if (final && c.length > 0) {
        reasons.push(...c.map((x) => `final:${x}`))
        return {
          status: "inconclusive",
          verdict,
          route,
          reasons,
          clarification:
            c.includes("resposta_curta_para_pergunta_multiparte") && rest.answerKey
              ? missingPartQuestion(rest.answerKey, language)
              : clarificationFor(rest.question, rest.answer, language, ""),
          calls,
        }
      }
      if (verdict.needsClarification) {
        reasons.push("resposta_ambigua")
        return {
          status: "inconclusive",
          verdict,
          route,
          reasons,
          clarification: clarificationFor(rest.question, rest.answer, language, verdict.clarifyingQuestion),
          calls,
        }
      }
    }
    return { status: "decided", verdict, route, reasons, clarification: null, calls }
  }

  // 1. Sem tentativa: nada para um modelo decidir.
  if (!rest.contest) {
    const det = noAttemptVerdict(rest.question, rest.answer)
    if (det) return { status: "decided", verdict: det, route: "deterministic", reasons: ["sem_tentativa"], clarification: null, calls }
  }

  // 2. Contestação ou interpretação → avaliador mais capaz, uma chamada.
  const interpretive = needsInterpretation(rest.question, rest.excerpts ?? [])
  // Interpretação (trecho, figura, sentido) é onde o avaliador rápido foi
  // medido como elo fraco — com ou sem gabarito, vai ao mais capaz.
  if (strong && (rest.contest || interpretive)) {
    reasons.push(rest.contest ? "contestacao" : "interpretacao")
    const v = await judge(strong, false)
    return finish(v, "direct-escalation", true)
  }

  // 3. Avaliador rápido. Sem avaliador mais capaz: comportamento anterior
  //    (conferência numérica que promove), mas ambiguidade ainda segura.
  const first = await judge(models.primary, !strong)
  if (!strong) return finish(first, "primary", false)

  const triggers: string[] = []
  if (!first) triggers.push("falha_primario")
  else if (first.kind === "answered") {
    triggers.push(...contradictions(first, rest.question, rest.answer, rest.answerKey))
    if (first.items.length === 1 && first.items[0].verdict === "partial") triggers.push("parcial")
    // Aceito como correto pelo avaliador rápido onde o gabarito cego aponta
    // risco: pergunta de várias partes (a resposta incompleta se esconde ali
    // — medido: "8" aceito sem "aprovado"; os três estados sem os exemplos)
    // ou imprecisão conhecida que troca o conceito ("mais leve" × densidade).
    // Confirma com o avaliador mais capaz.
    const k = rest.answerKey?.items.length === 1 ? rest.answerKey.items[0] : null
    if (k && first.items.length === 1 && first.items[0].verdict === "correct") {
      if (k.requirements.length > 1 || k.finalAnswer.includes(";")) triggers.push("gabarito_multiparte")
      if (k.notEnough.trim()) triggers.push("imprecisao_conhecida")
    }
    if (first.needsClarification) triggers.push("ambiguidade_primario")
  }
  if (triggers.length === 0) return finish(first, "primary", true)

  reasons.push(...triggers)
  const second = await judge(strong, false)
  return finish(second ?? null, "escalated", true)
}
