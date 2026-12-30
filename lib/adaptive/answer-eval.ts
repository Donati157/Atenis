// lib/adaptive/answer-eval.ts
//
// VEREDITO SOBRE A RESPOSTA DO ALUNO, decidido com schema.
//
// HISTÓRICO
// 1. Nasceu para quebrar o DEADLOCK do diagnóstico: evidência só era escrita
//    pela tool `record_mastery`, que só existia no `streamText`, e a fase de
//    diagnóstico retornava antes dele. O aluno ficava preso em perguntas.
// 2. Agora é a fonte ÚNICA de evidência em TODAS as fases. A tool
//    `record_mastery` saiu: ela dependia de o modelo decidir chamá-la, e
//    escrevia o nome da habilidade em texto livre a cada vez — a origem dos
//    tópicos duplicados que impediam a evidência de somar.
//
// O modelo preenche um VEREDITO estruturado (nenhum campo de texto livre). O
// servidor grava a evidência, recalcula a fase e decide o próximo passo.
//
// MÚLTIPLOS ITENS: um simulado devolvido traz várias respostas numa mensagem
// só. Cada item é corrigido individualmente e vira a sua própria evidência,
// na sua própria habilidade (princípio 21).

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel } from "ai"
import { ERROR_TYPES } from "@/lib/adaptive/error-types"

export const answerItemSchema = z.object({
  /**
   * O que o aluno disse comparado com a solução — escrito ANTES do veredito,
   * para o veredito sair da comparação, não de uma impressão.
   */
  comparison: z.string().max(300).default(""),
  /**
   * Regras 6 e 24. Trecho COPIADO da resposta do aluno onde está o (primeiro)
   * erro ou imprecisão ("2x = 11 + 3", "mais leve"). O servidor confere que
   * ele está literalmente na resposta; o que não confere vira "".
   */
  wrongPart: z.string().max(160).default(""),
  /**
   * Regra 24. Palavras COPIADAS da pergunta com o que ela pediu e o aluno não
   * fez ("diga se foi aprovado", "Justifique com o texto"). O servidor confere
   * que estão literalmente na pergunta.
   */
  missingPart: z.string().max(160).default(""),
  /**
   * ÍNDICE da habilidade na lista HABILIDADES. O modelo ESCOLHE, não
   * escreve — é o que mantém o identificador estável entre turnos.
   */
  skillIndex: z.number().int().min(0).nullable().default(null),
  verdict: z.enum(["correct", "partial", "incorrect"]).default("incorrect"),
  // `nullable`: o modelo manda null quando não houve erro, e null não
  // satisfaz optional() — mesma armadilha do anchorIndex do diagnóstico.
  errorType: z.enum(ERROR_TYPES).nullable().default(null),
})

export const answerVerdictSchema = z.object({
  /**
   * A SOLUÇÃO do que estava pedido, feita pelo próprio avaliador ANTES de
   * julgar. Medido (dez/2026): sem este campo, o gpt-4o-mini marcou
   * "16 reais, porque cada maçã custa 2" (5 maçãs = R$ 10; 8 maçãs = ?) como
   * ERRADO em 8 de 8 chamadas — julgava sem resolver. A ordem dos campos é a
   * ordem de geração: a solução vem primeiro, o veredito depois.
   */
  solution: z.string().max(800).default(""),
  /** Resposta final da solução acima, curta ("R$ 16", "x = 3", "metáfora"). */
  finalAnswer: z.string().max(120).default(""),
  /**
   * `answered` só quando o aluno de fato tentou responder ao que estava
   * pedido. Mudar de assunto, pedir outra coisa, devolver pergunta, dizer
   * "entendi" → `not_an_answer`. Nesses casos NÃO há tentativa para medir, e
   * inventar evidência envenena o modelo do aluno.
   */
  kind: z.enum(["answered", "not_an_answer"]).default("not_an_answer"),
  /** Um item por questão respondida. Diagnóstico e exercício: em geral 1. */
  items: z.array(answerItemSchema).max(12).default([]),
  /**
   * A resposta do aluno é AMBÍGUA demais para julgar (ex.: nomeou duas
   * figuras diferentes, ou a frase admite duas leituras opostas). Não é a
   * "confiança" do modelo: é o pedido de uma pergunta de esclarecimento.
   * Usado só na direção conservadora — segura a evidência, nunca a cria.
   */
  needsClarification: z.boolean().default(false),
  clarifyingQuestion: z.string().max(300).default(""),
})

/**
 * Esquema ENVIADO ao modelo: saída estrita (todos os campos obrigatórios, sem
 * limites que o modo estrito rejeita). Medido (dez/2026): sem `strict`, o
 * `@ai-sdk/openai` 2.x trata o esquema como sugestão — campo faltando ou JSON
 * quebrado. Os limites são aplicados DEPOIS, por `answerVerdictSchema`.
 */
export const judgeModelSchema = z.object({
  solution: z.string(),
  finalAnswer: z.string(),
  kind: z.enum(["answered", "not_an_answer"]),
  items: z.array(
    z.object({
      comparison: z.string(),
      wrongPart: z.string(),
      missingPart: z.string(),
      skillIndex: z.number().int().nullable(),
      verdict: z.enum(["correct", "partial", "incorrect"]),
      errorType: z.enum(ERROR_TYPES).nullable(),
    }),
  ),
  needsClarification: z.boolean(),
  clarifyingQuestion: z.string(),
})

/** Saída do modelo → veredito dentro dos limites (corta, nunca rejeita). */
export function normalizeJudgeOutput(raw: z.infer<typeof judgeModelSchema>): AnswerVerdict {
  return answerVerdictSchema.parse({
    solution: raw.solution.slice(0, 800),
    finalAnswer: raw.finalAnswer.slice(0, 120),
    kind: raw.kind,
    items: raw.items.slice(0, 12).map((it) => ({
      comparison: it.comparison.slice(0, 300),
      wrongPart: it.verdict === "correct" ? "" : (it.wrongPart ?? "").slice(0, 160),
      missingPart: it.verdict === "partial" ? (it.missingPart ?? "").slice(0, 160) : "",
      skillIndex: it.skillIndex != null && it.skillIndex >= 0 ? it.skillIndex : null,
      verdict: it.verdict,
      errorType: it.verdict === "correct" ? null : it.errorType,
    })),
    needsClarification: raw.needsClarification,
    clarifyingQuestion: raw.clarifyingQuestion.slice(0, 300),
  })
}

export type AnswerItem = z.infer<typeof answerItemSchema>
export type AnswerVerdict = z.infer<typeof answerVerdictSchema>

// ─── GABARITO CEGO ────────────────────────────────────────────────────────
//
// Medido (dez/2026, conjunto de referência): o avaliador é ANCORADO pela
// resposta do aluno. Diante de "A chuva caiu a tarde inteira sobre a cidade"
// (frase literal) e da resposta "personificação", o gpt-4.1 escreveu na
// própria solução "o recurso é a personificação" e aceitou — 3 de 3 vezes; o
// gpt-4o-mini também. Ele lê a resposta antes de resolver. A correção é
// estrutural: o gabarito é resolvido SEM a resposta do aluno, logo depois que
// a pergunta é exibida (fora do caminho crítico), e o julgamento compara com
// ele. O gabarito é interno: nunca é exibido ao aluno.

/** Limites por chamada — com a nova tentativa, cabem no maxDuration de 60 s. */
export const JUDGE_TIMEOUT_MS = 15_000
export const KEY_TIMEOUT_MS = 25_000

export const answerKeyModelSchema = z.object({
  items: z.array(
    z.object({ requirements: z.array(z.string()), solution: z.string(), finalAnswer: z.string(), notEnough: z.string() }),
  ),
})
export const answerKeySchema = z.object({
  items: z
    .array(
      z.object({
        /** Cada coisa que a pergunta pede (identificar, justificar, dar exemplo…). */
        requirements: z.array(z.string().max(160)).max(6).default([]),
        solution: z.string().max(800).default(""),
        finalAnswer: z.string().max(160).default(""),
        /** Respostas comuns que parecem certas mas trocam o conceito (princípio 24). */
        notEnough: z.string().max(300).default(""),
      }),
    )
    .max(12)
    .default([]),
})
export type AnswerKey = z.infer<typeof answerKeySchema>

export async function solveReference(args: {
  model: LanguageModel
  providerOptions?: Record<string, Record<string, unknown>>
  question: string
  excerpts?: string[]
  onUsage?: (u: { inputTokens: number; outputTokens: number; reasoningTokens: number }) => void
}): Promise<AnswerKey | null> {
  const asked = citedExcerpts(args.question, args.excerpts ?? [])
  const material =
    asked.length > 0 ? `\n\nTrecho(s) do material citados na pergunta:\n${asked.map((e) => `- "${e}"`).join("\n")}` : ""
  const attempt = async () => {
    const { object, usage } = await generateObject({
      model: args.model,
      schema: answerKeyModelSchema,
      // Roda fora do caminho crítico, mas não pode pendurar a função.
      abortSignal: AbortSignal.timeout(KEY_TIMEOUT_MS),
      providerOptions: {
        ...(args.providerOptions ?? {}),
        openai: { ...(args.providerOptions?.openai ?? {}), strictJsonSchema: true },
      },
      system: `Você é um professor resolvendo a questão abaixo para montar o GABARITO. Não há resposta de aluno: resolva você mesmo, com rigor.

QUESTÃO (é o final do texto abaixo; se houver várias questões numeradas, resolva cada uma, na ordem):
${args.question.slice(-4000)}${material}

Regras:
- "requirements": leia o ENUNCIADO palavra por palavra e liste CADA coisa que ele pede, uma por item ("citar os três estados", "dar um exemplo de cada", "calcular a média", "dizer se foi aprovado", "identificar o recurso", "justificar"). Pergunta de uma coisa só → um item.
- "solution": a resolução em poucas linhas, conferindo as contas.
- "finalAnswer": só a resposta final, curta ("x = 4", "R$ 55", "2 mol", "metáfora", "ironia").
- Recurso/figura de linguagem: leia o trecho LITERALMENTE antes de procurar figura. Se o trecho está em sentido literal (uma ação comum, descrita como acontece), finalAnswer = "nenhuma figura (sentido literal)". Não atribua figura a verbo de uso comum ("a chuva caiu", "o sol nasceu").
- Pergunta aberta (definição, explicação, interpretação): finalAnswer é o MÍNIMO ESSENCIAL que uma resposta de aluno precisa ter para estar certa — não a resposta mais completa possível. Detalhes extras (exemplos, nomes técnicos que a pergunta não pediu) não entram no mínimo.
- "notEnough": respostas curtas comuns que PARECEM certas mas trocam o conceito por um termo do dia a dia que faria o aluno errar a prova (ex.: "porque é mais leve" quando o conceito é densidade, não peso; "o calor sobe" quando é a convecção do ar quente). Só imprecisão que muda o conceito — diferença de palavra que não muda nada NÃO entra. Vazio ("") se não houver.
- Se a pergunta pede mais de uma coisa (calcular E concluir, identificar E justificar), liste todas no finalAnswer SEPARADAS POR ";" (ex.: "média 8; aprovado").`,
      prompt: "Resolva.",
    })
    args.onUsage?.({
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? 0,
    })
    const key = answerKeySchema.parse({
      items: (object as z.infer<typeof answerKeyModelSchema>).items.slice(0, 12).map((i) => ({
        requirements: i.requirements.slice(0, 6).map((r) => r.slice(0, 160)),
        solution: i.solution.slice(0, 800),
        finalAnswer: i.finalAnswer.slice(0, 160),
        notEnough: i.notEnough.slice(0, 300),
      })),
    })
    return key.items.length > 0 ? key : null
  }
  try {
    return await attempt()
  } catch {
    try {
      return await attempt()
    } catch {
      return null
    }
  }
}

/** O gabarito como texto para o avaliador. */
export function answerKeyPrompt(key: AnswerKey | null | undefined): string {
  if (!key || key.items.length === 0) return ""
  const lines = key.items.map((it, i) => {
    const req = it.requirements.length > 1 ? ` [A PERGUNTA PEDE ${it.requirements.length} COISAS: ${it.requirements.map((r, j) => `(${j + 1}) ${r}`).join("; ")} — faltou alguma → partial]` : ""
    const base = `${it.finalAnswer} — ${it.solution}${req}${it.notEnough ? ` [NÃO BASTA (troca o conceito → partial ou incorrect): ${it.notEnough}]` : ""}`
    return key.items.length > 1 ? `Q${i + 1}: ${base}` : base
  })
  return `\n\nGABARITO DE REFERÊNCIA (resolvido por um professor SEM ver a resposta do aluno):\n${lines.join("\n")}\nJulgue a resposta do aluno CONTRA este gabarito. Não reescreva a solução a partir do que o aluno disse. Só divirja do gabarito se ele estiver claramente errado — e então explique em "solution".
O gabarito diz o ESSENCIAL, não as palavras exigidas: resposta com outras palavras, mais simples ou informal, que contém o essencial é correct — não partial por faltar detalhe que a pergunta não pediu.`
}

export interface EvaluateAnswerArgs {
  model: LanguageModel
  /** O que estava pedido. Vem do estado da thread, não do modelo. */
  question: string
  /** A fala do aluno. */
  answer: string
  /** Lista canônica de habilidades. O avaliador escolhe índices dela. */
  skills?: string[]
  /** Habilidade que a questão mirava, quando conhecida. */
  expectedSkillIndex?: number | null
  /** Trechos literais do material, para julgar com base nele. */
  excerpts?: string[]
  /**
   * REAVALIAÇÃO (princípio 7): o aluno contestou a correção. Aqui vai o
   * argumento dele e o veredito anterior.
   */
  contest?: { argument: string; previous: string }
  /** Imagens da resposta (lousa), como data URL PNG. */
  images?: string[]
  /** Gabarito resolvido sem ver a resposta do aluno (quando disponível). */
  answerKey?: AnswerKey | null
  /** Opções do provedor (esforço de raciocínio etc.) — vêm da config do servidor. */
  providerOptions?: Record<string, Record<string, unknown>>
  /**
   * Conferência numérica que PROMOVE incorrect→correct. Desligada quando há
   * um segundo avaliador: aí número igual + "incorrect" é contradição e
   * escala, em vez de virar acerto (a solução do próprio avaliador pode
   * estar errada — e o aluno, igualmente errado, ganharia domínio falso).
   */
  reconcile?: boolean
  /** Medição: tokens gastos em cada chamada (relatório de custo). */
  onUsage?: (u: { inputTokens: number; outputTokens: number; reasoningTokens: number }) => void
}

const foldText = (t: string) =>
  t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim()

/** Trechos que aparecem (literalmente, a menos de acento/espaço) na pergunta. */
export function citedExcerpts(question: string, excerpts: string[]): string[] {
  const q = foldText(question)
  return excerpts.filter((e) => {
    const k = foldText(e).replace(/^["“«]|["”»]$/g, "")
    return k.length >= 12 && q.includes(k.slice(0, 80))
  })
}

// ───────────────────────────────────────────────────────────────────────────
// REGRA 24 — "parcial" só com lacuna que o servidor consegue conferir
// ───────────────────────────────────────────────────────────────────────────
//
// Medido com modelo real (28/12/2026, avaliador rápido, configuração de
// produção): "é o tanto de matéria que cabe num espaço, tipo massa por volume"
// para "Explique o que é densidade" → partial 6/6 ("falta a justificativa",
// que a pergunta não pediu); "55 reais, porque 10% de 50 é 5" → partial.
// Partial vira evidência NEGATIVA: o aluno era penalizado por erro do tutor.
//
// O próprio avaliador define partial como "acertou o essencial, mas faltou
// parte". Em pergunta de UM pedido não existe "parte que faltou": o partial
// só se sustenta com um trecho errado copiado da resposta e conferido; sem
// ele, resta "acertou o essencial" → correct. Em pergunta de VÁRIOS pedidos o
// servidor não promove nada (domínio falso é o erro mais grave).

const fold = (t: string) =>
  (t ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[×*]/g, "x")
    .replace(/[−–—]/g, "-")
    .replace(/[«»"“”'‘’`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
const words = (t: string) => fold(t).match(/[a-z0-9]+/g) ?? []
const stripEdge = (t: string) => fold(t).replace(/^[\s.,;:!?()]+|[\s.,;:!?()]+$/g, "")

/** Verbos que toda pergunta aberta tem: sozinhos não provam pedido extra. */
const GENERIC = new Set(
  "explique explica explicar responda responder resposta descreva descrever diga dizer fale falar escreva escrever comente comentar suas palavras proprias com sem que o a os as um uma de do da dos das e ou por para em no na se mais menos bem melhor detalhe detalhes detalhadamente completo completa".split(" "),
)
/** Pedidos de uma palavra que são exigência real quando estão na pergunta. */
const DEMANDS = /^(justifique|justifica|justificar|compare|exemplifique|cite|calcule|conclua|classifique|mostre|demonstre|interprete)$/

/** O trecho errado está mesmo na resposta (e é só parte dela, ou a resposta toda curta). */
export function groundedWrongPart(answer: string, wrongPart: string): string {
  const w = stripEdge(wrongPart)
  if (w.length < 2) return ""
  return fold(answer).includes(w) ? wrongPart.trim() : ""
}

/**
 * Quantas coisas a pergunta pede: verbos de comando distintos + frases
 * interrogativas. "Explique o que é densidade." → 1; "Calcule a média e diga
 * se foi aprovada." → 2; "O que Joana revela? Justifique." → 2.
 */
export function demandCount(question: string): number {
  const q = fold(question)
  const verbs = new Set(
    (q.match(/\b(calcule|diga|justifique|explique|cite|de um exemplo|de exemplos?|identifique|classifique|compare|determine|encontre|resolva|mostre|indique|conclua|escreva|descreva|responda|interprete|demonstre|exemplifique)\b/g) ?? []).map((v) => v.replace(/s$/, "")),
  )
  // Pedido como substantivo depois de "e": "Cite os três estados e UM EXEMPLO de cada."
  const nouns = (q.match(/\be (um |uma )?(exemplos?|justificativa|explicacao|conclusao)\b/g) ?? []).length
  const asks = (question.match(/\?/g) ?? []).length
  return verbs.size + nouns + asks
}

const stem = (w: string) => w.slice(0, 5)

/**
 * O pedido não atendido está mesmo na pergunta: cópia literal OU todas as
 * palavras de conteúdo (radical de 5 letras) presentes nela. Medido (30/12):
 * o avaliador escreve "dizer se foi aprovada" para "diga se ela foi
 * aprovada" — a cópia literal sozinha recusava uma lacuna verdadeira.
 */
export function groundedMissingPart(question: string, missingPart: string): string {
  const m = stripEdge(missingPart)
  if (m.length < 3) return ""
  const qWords = words(question)
  const mw = words(missingPart)
  // A pergunta inteira "faltando" contradiz "acertou o essencial".
  if (qWords.length > 0 && mw.length / qWords.length >= 0.8) return ""
  if (mw.length === 1) return DEMANDS.test(mw[0]) && fold(question).includes(m) ? missingPart.trim() : ""
  const content = mw.filter((w) => w.length >= 4 && !GENERIC.has(w))
  if (content.length === 0) return ""
  if (fold(question).includes(m)) return missingPart.trim()
  const qStems = new Set(qWords.map(stem))
  return content.every((w) => qStems.has(stem(w))) ? missingPart.trim() : ""
}

export type GroundedItem = AnswerItem & { grounding?: "partial_sem_lacuna" }

/**
 * Confere o que o avaliador escreveu contra a pergunta e a resposta reais.
 * Nunca rebaixa nada. Só promove a correct o partial que não tem como ser
 * partial: pergunta de UM pedido (não há "parte que faltou") e nenhum trecho
 * errado conferido na resposta. Em pergunta de vários pedidos, partial sem
 * lacuna conferível FICA partial — medido (30/12): "a média é 8" para
 * "calcule a média e diga se foi aprovada" teria virado domínio falso.
 */
export function groundItem(question: string, answer: string, it: AnswerItem, requirements = 0): GroundedItem {
  const wrongPart = it.verdict === "correct" ? "" : groundedWrongPart(answer, it.wrongPart ?? "")
  // Gabarito cego (quando existe) lista as exigências do enunciado: vale mais que a heurística.
  const multi = requirements > 1 || demandCount(question) >= 2
  const missingPart = it.verdict === "partial" && multi ? groundedMissingPart(question, it.missingPart ?? "") : ""
  // Promove só quando o PRÓPRIO avaliador não apontou nada errado na resposta.
  // Apontou algo que não confere literalmente → fica partial (sem mostrar o
  // trecho): na dúvida, nunca domínio falso.
  const saidNothingWrong = !(it.wrongPart ?? "").trim()
  if (it.verdict === "partial" && saidNothingWrong && !multi) {
    console.info("[atenis] regra 24: parcial sem lacuna (pergunta de um pedido, nada errado apontado) promovido a correto")
    return { ...it, verdict: "correct", errorType: null, wrongPart: "", missingPart: "", grounding: "partial_sem_lacuna" }
  }
  return { ...it, wrongPart, missingPart }
}

/** A pergunta mostra algum trecho (bloco "> " ou citação longa entre aspas)? */
export function quotesSomething(question: string): boolean {
  return /^>\s*\S/m.test(question) || /["“«][^"”»]{20,}["”»]/.test(question)
}

const RULES = `Antes de julgar: em "solution", resolva VOCÊ MESMO o que estava pedido (conta, identificação, interpretação), em poucas linhas e conferindo os cálculos; em "finalAnswer", só a resposta final dela. Em cada item, escreva em "comparison" o que o aluno disse frente à sua solução — e só então o veredito. Resultado igual ao da sua solução, com raciocínio coerente, é correct. Não exija um MÉTODO que a pergunta não pediu: outro caminho correto (ex.: achar o preço de uma unidade em vez de montar a regra de três) é correct, não partial.

Regras de julgamento:
- Avalie o RACIOCÍNIO demonstrado, não a forma. Resposta semanticamente equivalente ao esperado é CORRECT, mesmo com outras palavras.
- NÃO penalize linguagem informal, mistura de português e inglês, gírias ou pequenos erros de escrita que não alteram o conceito.
- "partial" = acertou o essencial mas faltou parte QUE A PERGUNTA PEDIU (ex.: identificou e não justificou quando a pergunta dizia "justifique"; a pergunta pedia DUAS coisas — calcular E concluir — e o aluno fez só uma), ou disse algo impreciso que faria perder ponto na prova. Detalhe, justificativa ou passo que a pergunta NÃO pediu não faz partial: é correct.
- "wrongPart" (quando não for correct): COPIE, letra por letra, da RESPOSTA DO ALUNO, só o PRIMEIRO passo ou expressão errada — curto (ex.: de "3y - 2 = 10, 3y = 10 - 2, 3y = 8" copie "3y = 10 - 2"; de "v = d x t = 100 x 20 = 2000 m/s" copie "v = d x t"; de "a planta só respira à noite" copie "só respira à noite"). Se a resposta tem vários passos, NUNCA copie a resposta inteira. Vazio se nada do que ele escreveu está errado.
- "missingPart" (só em partial por falta): COPIE, letra por letra, as palavras da PERGUNTA com o que foi pedido e ele não fez (ex.: "classifique o triângulo", "cite o autor do poema"). Vazio se não falta nada que a pergunta pediu. Partial sem wrongPart e sem missingPart é contradição: nesse caso o veredito é correct.
- "incorrect" = errou o essencial.
- errorType (só quando não for correct): CONCEPTUAL (não entendeu o conceito), CALCULATION (conta/álgebra), READING (leu errado o enunciado), VOCABULARY (travou no termo), DISTRACTION (sabia e escorregou), INCOMPLETE (começou certo e parou).
- TENTATIVA ERRADA É RESPOSTA. Se o aluno tentou responder — mesmo nomeando o conceito errado, mesmo vago, mesmo com justificativa que não serve para ESTE caso — kind = "answered" e verdict = "incorrect". Exemplo: o aluno nomeia um recurso que NÃO está no trecho, com uma justificativa genérica → answered, incorrect (ele tentou; errou). Mas confira SEMPRE contra o trecho: se o que ele nomeou de fato está lá, a resposta está certa, mesmo que você esperasse outro recurso. Resposta errada é justamente a evidência que mostra a lacuna: descartá-la deixaria o aluno sem correção.
- Questão deixada em branco ou com "não sei" (num simulado, por exemplo): verdict "incorrect" e errorType null — não houve tentativa, então não há tipo de erro para diagnosticar. Nunca invente um tipo de erro (como CALCULATION) para quem não tentou.
- Uma resposta só "sim"/"não" é "answered" APENAS se a pergunta for de sim/não.
- "not_an_answer" SOMENTE quando o aluno claramente NÃO tentou responder: mudou de assunto, pediu outra coisa ("me dá um simulado"), fez uma pergunta ao tutor, ou só disse "ok"/"entendi"/"vamos". Na dúvida entre tentativa errada e não-resposta, é tentativa errada.
- needsClarification = true SOMENTE quando a resposta é AMBÍGUA a ponto de não dar para julgar com justiça (ex.: nomeou dois recursos diferentes sem escolher um; a frase admite duas leituras opostas). Aí escreva em clarifyingQuestion UMA pergunta curta e específica que resolva a ambiguidade, sem dar a resposta. Resposta simplesmente errada NÃO é ambígua. Nos demais casos: false e clarifyingQuestion vazio.`

export async function evaluateAnswer(args: EvaluateAnswerArgs): Promise<AnswerVerdict | null> {
  const skills = args.skills ?? []
  const skillList =
    skills.length > 0
      ? `\n\nHABILIDADES (escolha o ÍNDICE em skillIndex; não escreva nomes):\n${skills
          .map((s, i) => `[${i}] ${s}`)
          .join("\n")}${
          args.expectedSkillIndex != null
            ? `\nA questão mirava a habilidade [${args.expectedSkillIndex}], mas use outro índice se o item avaliar outra.`
            : ""
        }`
      : "\n\nNão há lista de habilidades: use skillIndex null."
  // Só os trechos que a pergunta CITA. Medido no livro real (dez/2026,
  // auditoria com juiz externo): numa pergunta aberta ("me explica o que você
  // já sabe sobre personificação"), o avaliador recebia todos os trechos do
  // material e julgava a definição CERTA do aluno como se ele tivesse que
  // identificar a figura de um trecho — 7 de 29 vereditos injustos, todos
  // "incorrect". Errar por causa da pergunta é erro do tutor, não do aluno.
  const asked = citedExcerpts(args.question, args.excerpts ?? [])
  const material =
    asked.length > 0
      ? `\n\nTrecho(s) do material que a pergunta cita (julgue com base neles):\n${asked
          .map((e) => `- "${e}"`)
          .join("\n")}`
      : quotesSomething(args.question)
        ? "" // cita um trecho que está na própria pergunta: julgue por ele
        : `\n\nA pergunta NÃO cita trecho do material: é aberta (o que o aluno sabe, uma definição, um exemplo dele, um efeito). Julgue se o que ele disse está CORRETO sobre o conceito — uma definição certa, mesmo simples, informal ou com outras palavras, é correct; partial só se a pergunta pediu explicitamente algo a mais que ele não fez, ou se ele disse algo impreciso. Não exija identificar nada num texto que a pergunta não mostrou.`
  const contest = args.contest
    ? `\n\nREAVALIAÇÃO: o aluno CONTESTA a correção anterior (veredito anterior: ${args.contest.previous}).
Argumento dele: "${args.contest.argument.slice(0, 600)}"
Reavalie a RESPOSTA ORIGINAL com rigor e honestidade. Se ela estava correta — inclusive com palavras diferentes —, o veredito é correct: o tutor errou e isso é normal. Não mantenha a correção anterior só para defendê-la. Mas também não mude o veredito só porque o aluno insistiu: julgue a resposta.`
    : ""

  const attempt = async () => {
    const { object: raw, usage } = await generateObject({
      model: args.model,
      schema: judgeModelSchema,
      // Medido (dez/2026): sem limite, uma chamada pendurada segurava o turno
      // do aluno até o maxDuration (60 s) da função matar a resposta.
      abortSignal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
      providerOptions: {
        ...(args.providerOptions ?? {}),
        openai: { ...(args.providerOptions?.openai ?? {}), strictJsonSchema: true },
      },
      system: `Você julga a resposta de um aluno. Você NÃO ensina, NÃO explica e NÃO corrige — apenas classifica.

O QUE ESTAVA PEDIDO AO ALUNO:
${args.question.slice(-4000)}

RESPOSTA DO ALUNO:
${args.answer.slice(0, 2000)}${skillList}${material}${answerKeyPrompt(args.answerKey)}${contest}

${RULES}
- Se o pedido tinha VÁRIAS questões numeradas (simulado), devolva UM item por questão que o aluno respondeu, na ordem.`,
      // Resposta desenhada na lousa (skill v1.8, regra 30.4): a imagem vai
      // junto, e o avaliador julga o traço — não a descrição em texto.
      ...(args.images && args.images.length > 0
        ? {
            messages: [
              {
                role: "user" as const,
                content: [
                  { type: "text" as const, text: "Classifique conforme as regras. A resposta do aluno é o desenho na imagem." },
                  ...args.images.slice(0, 2).map((image) => ({ type: "image" as const, image })),
                ],
              },
            ],
          }
        : { prompt: "Classifique conforme as regras." }),
    })
    args.onUsage?.({
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? 0,
    })
    const object = normalizeJudgeOutput(raw as z.infer<typeof judgeModelSchema>)
    // Índice fora da lista vira null — nunca um tópico inventado.
    const out = {
        ...object,
        items: object.items.map((it) => ({
          ...it,
          skillIndex:
            it.skillIndex != null && it.skillIndex >= 0 && it.skillIndex < skills.length
              ? it.skillIndex
              : (args.expectedSkillIndex ?? null),
        })),
      }
    // Regra 24: trechos conferidos contra a pergunta e a resposta reais;
    // partial sem lacuna conferível é correct. Vale também com reconcile off.
    const reqs = args.answerKey?.items.length === 1 ? args.answerKey.items[0].requirements.length : 0
    const grounded = { ...out, items: out.items.map((it) => groundItem(args.question, args.answer, it, reqs)) }
    if (args.reconcile === false) return grounded
    return reconcileSymbol(reconcileNumeric(grounded, args.answer), args.answer, args.answerKey ?? null)
  }

  try {
    return await attempt()
  } catch {
    try {
      return await attempt()
    } catch {
      return null
    }
  }
}

// ─── CONFERÊNCIA NUMÉRICA DO SERVIDOR ─────────────────────────────────────
//
// Medido (dez/2026), mesmo com a solução escrita antes do veredito: em ~1 de
// 6 chamadas o gpt-4o-mini resolvia "8 maçãs = R$ 16", lia o aluno dizer
// "16 reais" e marcava INCORRECT ("16 está errado… totalizando 16"). Isso é
// contradição com a PRÓPRIA solução — erro do avaliador, não do aluno, e o
// aluno não pode ser penalizado por ele (princípio 7). Quando a resposta
// final do aluno é o MESMO número da solução, "incorrect" vira "correct".
// Só nessa direção, e só para uma questão: o servidor nunca rebaixa por conta
// própria, e simulado (várias questões) segue item a item do avaliador.

function parseNumber(raw: string): number | null {
  const frac = raw.match(/^(-?\d+)\s*\/\s*(\d+)$/)
  if (frac) return Number(frac[2]) === 0 ? null : Number(frac[1]) / Number(frac[2])
  let t = raw
  if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(t)) t = t.replace(/\./g, "") // 1.500,00
  t = t.replace(",", ".")
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

const NUMBER_RE = /-?\d+\s*\/\s*\d+|-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?/g

function numbersIn(text: string): number[] {
  return (text.match(NUMBER_RE) ?? []).map((m) => parseNumber(m.replace(/\s+/g, ""))).filter((n): n is number => n != null)
}

/**
 * O número que o aluno deu como RESPOSTA: se ele começa pela resposta
 * ("16 reais, porque cada uma custa 2"), é o primeiro; senão ("cada uma custa
 * 2, então 16"), o último.
 */
export function studentFinalNumber(answer: string): number | null {
  const nums = numbersIn(answer)
  if (nums.length === 0) return null
  return /^\s*(?:r\$\s*)?-?\d/i.test(answer) ? nums[0] : nums[nums.length - 1]
}

export function reconcileNumeric<T extends { kind: string; finalAnswer?: string; items: Array<{ verdict: string; errorType?: unknown }> }>(
  verdict: T,
  answer: string,
): T {
  if (verdict.kind !== "answered" || verdict.items.length !== 1) return verdict
  const expected = numbersIn(verdict.finalAnswer ?? "")
  if (expected.length !== 1) return verdict
  const given = studentFinalNumber(answer)
  if (given == null) return verdict
  const same = Math.abs(given - expected[0]) <= 1e-9 * Math.max(1, Math.abs(expected[0]))
  if (!same || verdict.items[0].verdict !== "incorrect") return verdict
  return { ...verdict, items: [{ ...verdict.items[0], verdict: "correct", errorType: null }] }
}

// ─── GLIFO EXATO (regra 31, passagem 1) ───────────────────────────────────
//
// "Confirmar o gabarito exato do item anterior (sem confundir glifos
// visualmente semelhantes, como ン/ソ ou シ/ツ)." Deixado só ao juiz (LLM),
// ソ "parece" ン. Quando a resposta esperada é um símbolo curto de escrita
// não latina (kana, kanji, hangul, grego, cirílico…), a comparação é EXATA,
// pelo código do caractere:
//   - o gabarito cego e a solução do juiz concordam no símbolo, e o aluno
//     escreveu OUTRO símbolo da mesma escrita ⇒ não é acerto, diga o juiz o
//     que disser;
//   - o aluno escreveu exatamente o símbolo ⇒ acerto (como no numérico).
// Sem gabarito cego que concorde, o juiz decide (nunca se penaliza o aluno
// por um gabarito que o próprio servidor não confirmou).

const SYMBOL_SCRIPT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Thai}]/u

/** O símbolo esperado, se a resposta é um símbolo curto de escrita não latina. */
export function expectedSymbol(final: string): string | null {
  const t = (final ?? "")
    .normalize("NFC")
    .replace(/^[\s"'“”‘’«»「」『』()（）\[\].,:;!?。、]+|[\s"'“”‘’«»「」『』()（）\[\].,:;!?。、]+$/gu, "")
  const chars = [...t]
  if (chars.length < 1 || chars.length > 4) return null
  return chars.every((c) => SYMBOL_SCRIPT.test(c)) ? t : null
}

export function reconcileSymbol<T extends { kind: string; finalAnswer?: string; items: Array<{ verdict: string; errorType?: unknown }> }>(
  verdict: T,
  answer: string,
  key: AnswerKey | null,
): T {
  if (verdict.kind !== "answered" || verdict.items.length !== 1) return verdict
  const fromJudge = expectedSymbol(verdict.finalAnswer ?? "")
  const fromKey = key?.items.length === 1 ? expectedSymbol(key.items[0].finalAnswer) : null
  if (!fromJudge || !fromKey || fromJudge !== fromKey) return verdict
  const given = [...(answer ?? "").normalize("NFC")].filter((c) => SYMBOL_SCRIPT.test(c)).join("")
  if (!given) return verdict
  const item = verdict.items[0]
  if (given === fromKey) {
    return item.verdict === "correct" ? verdict : { ...verdict, items: [{ ...item, verdict: "correct", errorType: null }] }
  }
  // Resposta longa na mesma escrita (uma frase em japonês): o juiz decide.
  if ([...given].length > 4 || item.verdict === "incorrect") return verdict
  return { ...verdict, items: [{ ...item, verdict: "incorrect", errorType: "READING" }] }
}

/** Confiança do veredito. Juízo de LLM nunca vale 1. */
export function confidenceOf(item: Pick<AnswerItem, "verdict">): number {
  return item.verdict === "partial" ? 0.6 : 0.8
}

/** Veredito agregado do turno, para o reconhecimento exibido ao aluno. */
export function overallVerdict(items: Array<Pick<AnswerItem, "verdict">>): "correct" | "partial" | "incorrect" | null {
  if (items.length === 0) return null
  if (items.every((i) => i.verdict === "correct")) return "correct"
  if (items.some((i) => i.verdict !== "incorrect")) return "partial"
  return "incorrect"
}
