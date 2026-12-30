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
import { adminDirectivesBlock, endsWithActivity } from "@/lib/adaptive/turn-engine"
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
    .max(400)
    .default("")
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
  // `nullable` além de `optional`: o modelo manda `anchorIndex: null` quando
  // nenhum trecho serve, e `null` NÃO satisfaz `optional()` — a validação
  // estourava, as duas tentativas falhavam e o turno caía no fallback
  // genérico. Medido no servidor: "No object generated: response did not
  // match schema" nas duas tentativas.
  anchorIndex: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .describe(
      "Índice (0-based) do trecho da lista TRECHOS DISPONÍVEIS em que a pergunta se ancora. Omita se nenhum servir. Não escreva texto aqui.",
    ),
  /** Habilidade avaliada — vira chave de evidência. Interno. */
  skill: z
    .string()
    .max(80)
    .default("")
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

/**
 * Rótulo do assunto para o fallback. Nunca a frase inteira do aluno: no caso
 * real, com a análise do material falhando, o tutor perguntava "o que você já
 * sabe sobre Tenho prova sobre as figuras de linguagem presentes no livro...".
 */
export function subjectLabel(label: string, language: string | null): string {
  const t = (label ?? "").trim()
  const looksLikeRequest =
    t.length > 60 || /\b(?:tenho\s+prova|me\s+ajud|preciso\s+(?:de|estudar)|help\s+me|i\s+have\s+a\s+test)\b/i.test(t)
  if (t && !looksLikeRequest) return t
  return language === "en" ? "the content of your test" : language === "es" ? "el contenido de tu examen" : "o conteúdo da sua prova"
}

// Os alvos são HABILIDADES canônicas, quase sempre frases verbais
// ("converter porcentagens em frações"). Template que pressupõe substantivo
// saía agramatical — "Tenta aplicar converter porcentagens…", medido no
// cenário real de simulado (dez/2026). "Sobre <alvo>:" funciona com os dois,
// e todo template TERMINA em pergunta: é a próxima ação do aluno.
const FALLBACK_BY_TYPE: Record<string, Record<DiagnosticQuestionType, (o: string) => string>> = {
  pt: {
    recognition: (o) => `Sobre ${o}: que exemplo você reconheceria — e como você o reconheceu?`,
    application: (o) => `Sobre ${o}, do seu jeito (pode ser um palpite): como você faria isso num caso concreto? Monte um exemplo e resolva — como fica?`,
    interpretation: (o) => `Sobre ${o}, com suas palavras: que efeito isso produz num texto ou numa situação concreta?`,
    explanation: (o) => `Sobre ${o}, com suas palavras — pode ser um palpite, quero ver seu ponto de partida: o que você já sabe?`,
  },
  en: {
    recognition: (o) => `About ${o}: what example would you recognize — and how did you recognize it?`,
    application: (o) => `About ${o}, your own way (a guess is fine): how would you do it in a concrete case? Build an example and solve it — how does it go?`,
    interpretation: (o) => `About ${o}, in your own words: what effect does it produce in a text or a concrete situation?`,
    explanation: (o) => `About ${o}, in your own words — a guess is fine, I want to see your starting point: what do you already know?`,
  },
  es: {
    recognition: (o) => `Sobre ${o}: ¿qué ejemplo reconocerías — y cómo lo reconociste?`,
    application: (o) => `Sobre ${o}, a tu manera (puede ser una suposición): ¿cómo lo harías en un caso concreto? Arma un ejemplo y resuélvelo — ¿cómo queda?`,
    interpretation: (o) => `Sobre ${o}, con tus palabras: ¿qué efecto produce en un texto o una situación concreta?`,
    explanation: (o) => `Sobre ${o}, con tus palabras — puede ser una suposición, quiero ver tu punto de partida: ¿qué sabes ya?`,
  },
}

/**
 * Pergunta CEGA escrita pelo servidor sobre um trecho que o modelo escolheu.
 *
 * Quando o modelo insiste em nomear o conceito (duas tentativas), o trecho
 * que ele escolheu continua bom — é literal, veio da lista. Descartá-lo e
 * cair na pergunta aberta ("me explica o que você sabe sobre X") trocava uma
 * questão de prova por uma pergunta fraca, e foi nela que o avaliador
 * penalizou definições certas (auditoria do livro real, dez/2026). Aqui o
 * servidor mantém o trecho e escreve o enunciado — cego por construção.
 */
const BLIND_ANCHORED: Record<string, Record<DiagnosticQuestionType, string>> = {
  pt: {
    recognition: "Que recurso ou conceito aparece no trecho acima? Justifique com palavras do próprio trecho.",
    application: "Que recurso ou conceito aparece no trecho acima? Justifique com palavras do próprio trecho.",
    interpretation: "Que recurso aparece no trecho acima e que efeito de sentido ele produz? Justifique.",
    explanation: "O que acontece no trecho acima? Nomeie o recurso ou conceito e explique como você o reconheceu.",
  },
  en: {
    recognition: "What device or concept appears in the excerpt above? Justify using words from the excerpt.",
    application: "What device or concept appears in the excerpt above? Justify using words from the excerpt.",
    interpretation: "What device appears in the excerpt above, and what effect does it create? Justify.",
    explanation: "What is happening in the excerpt above? Name the device or concept and explain how you recognized it.",
  },
  es: {
    recognition: "¿Qué recurso o concepto aparece en el fragmento de arriba? Justifica con palabras del fragmento.",
    application: "¿Qué recurso o concepto aparece en el fragmento de arriba? Justifica con palabras del fragmento.",
    interpretation: "¿Qué recurso aparece en el fragmento de arriba y qué efecto produce? Justifica.",
    explanation: "¿Qué ocurre en el fragmento de arriba? Nombra el recurso o concepto y explica cómo lo reconociste.",
  },
}

export function blindAnchoredQuestion(
  language: string | null,
  questionType: DiagnosticQuestionType = "recognition",
): string {
  const lang = language && BLIND_ANCHORED[language] ? language : "pt"
  return BLIND_ANCHORED[lang][questionType]
}

/** Corpo do fallback, sem a abertura. Varia por tipo de questão e por alvo. */
export function fallbackDiagnosticBody(
  label: string,
  language: string | null,
  questionType: DiagnosticQuestionType = "explanation",
): string {
  const lang = language && FALLBACK_BY_TYPE[language] ? language : "pt"
  return FALLBACK_BY_TYPE[lang][questionType](subjectLabel(label, lang))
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
  opts: { fromState?: boolean } = {},
): string | null {
  const text = previousAssistantText.trim()
  if (text.length === 0) return null
  const lang = language && NUDGE[language] ? language : "pt"
  // A questão PENDENTE do estado é uma questão por definição — o servidor a
  // gravou como tal. Medido com modelo real (28/12/2026): "Na equação
  // 2x - 4 = 10, identifique os coeficientes…" (imperativa, sem "?") não era
  // reapresentada; o aluno recebia "A missão atual é esta:" seguido de uma
  // questão NOVA. A heurística abaixo só vale para o fallback (última fala do
  // tutor, quando o estado não foi salvo).
  if (!opts.fromState) {
    const hasQuestion = /\?/.test(text) || /^>/m.test(text) || endsWithActivity(text)
    if (!hasQuestion) return null
  }
  return `${text}\n\n${NUDGE[lang]}`
}

/**
 * Tipos de questão diagnóstica, alternados pelo SERVIDOR.
 *
 * Princípio 3: o diagnóstico mistura definição, reconhecimento, aplicação,
 * interpretação e explicação. Deixado ao modelo, ele pergunta sempre do mesmo
 * jeito; aqui a rotação é determinística pelo número de evidências.
 */
export const DIAGNOSTIC_QUESTION_TYPES = [
  "recognition",
  "application",
  "interpretation",
  "explanation",
] as const
export type DiagnosticQuestionType = (typeof DIAGNOSTIC_QUESTION_TYPES)[number]

const QUESTION_TYPE_HINT: Record<DiagnosticQuestionType, string> = {
  recognition: "RECONHECIMENTO — o aluno identifica/reconhece o conceito num caso concreto.",
  application: "APLICAÇÃO — o aluno usa o conceito para resolver ou produzir algo.",
  interpretation: "INTERPRETAÇÃO — o aluno explica o efeito/sentido num caso concreto.",
  explanation: "EXPLICAÇÃO COM PALAVRAS PRÓPRIAS — o aluno explica como e por quê, sem decorar definição.",
}

export function questionTypeFor(evidenceCount: number): DiagnosticQuestionType {
  return DIAGNOSTIC_QUESTION_TYPES[Math.max(0, evidenceCount) % DIAGNOSTIC_QUESTION_TYPES.length]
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
  /**
   * Questão que acabou de ser avaliada. Medido: sem isto o turno seguinte
   * reapresentava a MESMA pergunta, com o mesmo trecho — o aluno respondia,
   * recebia o veredito e era perguntado de novo a mesma coisa.
   */
  avoidQuestion?: string | null
  /**
   * Habilidade que ESTA questão deve medir, decidida pelo servidor (a próxima
   * não testada, ou a maior lacuna). Sem isto o diagnóstico tendia a
   * perguntar sempre a mesma coisa e não cobria o objetivo.
   */
  targetSkill?: string | null
  /** Tipo da questão, alternado pelo servidor (princípio 3). */
  questionType?: DiagnosticQuestionType | null
  /** Correção para uma nova tentativa (ex.: a anterior nomeou o conceito). */
  extraRule?: string | null
  /** Ajustes do admin para esta conversa (regra 25) — nunca liberam definição na pergunta. */
  directives?: string[]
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
  const avoid = args.avoidQuestion
    ? `\n\nJÁ PERGUNTADO neste objetivo (NÃO repita, e escolha outro trecho):\n"${args.avoidQuestion.slice(0, 300)}"`
    : ""
  const target = args.targetSkill
    ? `\n\nHABILIDADE QUE ESTA QUESTÃO DEVE MEDIR: ${args.targetSkill}.`
    : ""
  const qtype = args.questionType
    ? `\nTIPO DE QUESTÃO: ${QUESTION_TYPE_HINT[args.questionType]}`
    : ""
  const anchorRule =
    (args.excerpts ?? []).length > 0
      ? "\n\nCom material disponível, a questão deve fazer o aluno INTERPRETAR, RECONHECER ou APLICAR algo num trecho da lista TRECHOS DISPONÍVEIS (informe o anchorIndex do trecho usado) — prefira isso a pedir uma definição abstrata. A pergunta tem de ser sobre O TRECHO ESCOLHIDO, não sobre outro. Escolha um trecho em que o que você quer medir REALMENTE ocorre; se nenhum servir, omita anchorIndex.\n\nPERGUNTA CEGA: NÃO diga qual conceito/figura/recurso está no trecho (nada de 'identifique a metáfora'). Pergunte 'que recurso/figura aparece' e peça justificativa. Dizer o nome entrega a resposta e, se o trecho não tiver aquilo, induz o aluno ao erro."
      : ""
  const material = args.materialSummary
    ? `\n\nO aluno anexou material. Modelo do que ele cobre:\n${args.materialSummary}${excerptList}`
    : "\n\nNão há modelo do material utilizável: faça uma pergunta conceitual do objetivo e omita anchorIndex."

  const attempt = async (strict: boolean, leaked = false) => {
    const extra = leaked
      ? "\n\nATENÇÃO: a tentativa anterior DEFINIU o conceito dentro da pergunta. A pergunta não pode dizer o que o conceito é, nem em aposto. Pergunte apenas.\n\n"
      : strict
        ? "\n\nATENÇÃO: a tentativa anterior falhou a validação. Responda APENAS com os campos pedidos, curtos, e sem citação se não tiver certeza.\n\n"
        : ""
    const { object } = await generateObject({
      model: args.model,
      schema: diagnosticQuestionSchema,
      system: `${extra}Você monta UMA questão diagnóstica para medir o que um aluno do ${args.gradeLabel} já sabe.

Objetivo da sessão: ${args.objective}.${target}${qtype}${skip}${material}${anchorRule}${avoid}${
        args.extraRule ? `\n\nATENÇÃO: ${args.extraRule}` : ""
      }

A pergunta serve para MEDIR, não para ensinar. Ela não pode conter definição,
explicação nem a própria resposta — se contiver, a medição não vale nada.

Escreva o campo \`question\` no idioma do aluno (${args.language ?? "português"}).${(() => {
        const b = adminDirectivesBlock(args.directives ?? [])
        return b ? `\n\n${b}\n(As regras acima de medição continuam valendo.)` : ""
      })()}`,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: args.messages as any,
    })
    return object
  }

  try {
    const q = await attempt(false)
    // PORTÃO: definição dentro da pergunta não vai pro aluno. Gera de novo
    // dizendo exatamente o que vazou; se insistir, o chamador usa o
    // fallback do servidor. Não é um pedido ao modelo — é uma barreira.
    if (containsDefinition(q.question)) {
      const retry = await attempt(false, true)
      if (containsDefinition(retry.question)) {
        return { ok: false, question: null, error: "definition_in_question" }
      }
      return { ok: true, question: retry }
    }
    return { ok: true, question: q }
  } catch (first) {
    // Uma segunda tentativa resolve a maior parte das falhas de validação de
    // schema. Se também falhar, quem decide é o fallback do servidor — nunca
    // texto livre do modelo.
    try {
      const q2 = await attempt(true)
      if (containsDefinition(q2.question)) {
        return { ok: false, question: null, error: "definition_in_question" }
      }
      return { ok: true, question: q2 }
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

/**
 * RECONHECIMENTO DO VEREDITO, escrito pelo SERVIDOR.
 *
 * Por que existe: no fluxo real o aluno respondia e recebia OUTRA pergunta,
 * sem uma palavra sobre a resposta que acabou de dar. Do lado dele, era um
 * interrogatório — e a sensação de loop vinha daí, não só do deadlock.
 *
 * É uma frase fixa escolhida por enum, não texto do modelo: reconhecer como
 * foi não pode virar a aula que esta fase existe pra impedir. Nenhuma das
 * variantes revela a resposta correta. A de "partial" dizia "falta a
 * justificativa" para QUALQUER lacuna — afirmava ao aluno uma falta que,
 * medido com modelo real (28/12), a pergunta muitas vezes nem pedia.
 */
const ACK: Record<string, Record<"correct" | "partial" | "incorrect", string>> = {
  pt: {
    correct: "Isso. Vamos para a próxima.",
    partial: "Você acertou uma parte, não tudo. Guardo isso e sigo.",
    incorrect: "Não é por aí — e errar aqui é informação útil pra mim. Próxima:",
  },
  en: {
    correct: "That's right. On to the next one.",
    partial: "You got part of it, not all of it. Noted — moving on.",
    incorrect: "Not quite — and getting it wrong here is useful information. Next:",
  },
  es: {
    correct: "Correcto. Vamos a la siguiente.",
    partial: "Acertaste una parte, no todo. Lo anoto y sigo.",
    incorrect: "No es por ahí — y equivocarte aquí me da información útil. Siguiente:",
  },
}

export function verdictAcknowledgement(
  verdict: "correct" | "partial" | "incorrect",
  language: string | null,
): string {
  const lang = language && ACK[language] ? language : "pt"
  return ACK[lang][verdict]
}

/**
 * GUARDA CONTRA DEFINIÇÃO DENTRO DA PRÓPRIA PERGUNTA.
 *
 * O schema fecha a porta óbvia: não existe campo `explanation`. Mas sobrou
 * uma fresta — a pergunta é texto livre, e o modelo escrevia a definição
 * DENTRO dela: "Como a hipérbole, que é um exagero intencional, pode
 * afetar a interpretação?". Medido no caso real: acontecia em parte das
 * execuções, e entrega de graça o que a questão deveria medir.
 *
 * Esta guarda roda no SERVIDOR, sobre o texto gerado, e é um PORTÃO — não
 * uma medição. Quem for pego não vai pro aluno: gera de novo, e se insistir,
 * cai na pergunta de fallback. Não depende de o modelo obedecer.
 *
 * Mira só em construções que AFIRMAM o que algo é (aposto explicativo,
 * "significa", "consiste em", "Definição:"). Uma pergunta legítima como
 * "como a personificação é utilizada neste trecho?" passa, porque depois do
 * verbo vem particípio, não a definição.
 */
const DEFINITION_PATTERNS: RegExp[] = [
  /\*\*\s*defini[çc][ãa]o/i,
  /,\s*(?:que|o\s+que)\s+(?:é|significa|quer\s+dizer)\s+(?:um|uma|o|a|os|as|quando)\b/i,
  /\b(?:significa|consiste\s+em|quer\s+dizer)\s+(?:um|uma|o|a|quando|atribuir|dizer|comparar|exagerar|substituir)\b/i,
  // Sem `\b` antes de `é`: em JS `\b` é ASCII, então não existe fronteira de
  // palavra entre um espaço e `é` — a alternativa com \b nunca casava.
  /(?:^|[\s(])é\s+(?:a|o)\s+(?:atribui[çc][ãa]o|substitui[çc][ãa]o|compara[çc][ãa]o|exagero|invers[ãa]o|figura)/i,
  // "Hipérbole é um exagero…" — com artigo indefinido só os substantivos
  // definitórios; "O que é uma figura de linguagem?" é pergunta legítima.
  /(?:^|[\s(])é\s+uma?\s+(?:atribui[çc][ãa]o|substitui[çc][ãa]o|compara[çc][ãa]o|exagero|invers[ãa]o)/i,
  /\bou\s+seja,\s/i,
  /\bisto\s+é,\s/i,
]

/**
 * A pergunta NOMEIA o conceito que o aluno deveria reconhecer?
 *
 * Medido no livro real: "Identifique a hipérbole no trecho 'O corpo pede e
 * pune'" — o trecho é personificação. A pergunta entregava a resposta (não
 * era reconhecimento) e afirmava a figura ERRADA; o aluno que seguia a
 * pergunta era corrigido como errado, e o que repetia a premissa falsa
 * ouvia "Exato, você acertou!". Princípio 18: não avisar qual conceito usar.
 *
 * Só vale para pergunta ANCORADA num trecho: "explique o que é metáfora"
 * precisa do nome; "identifique a metáfora neste trecho" não.
 */
const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Nome da CATEGORIA, não de um conceito: "que figura de linguagem aparece?" é pergunta cega. */
const CATEGORY_NAME =
  /^(?:figuras? de (?:linguagem|estilo)|linguagem figurada|recursos? (?:expressivos?|estilisticos?|de linguagem|linguisticos?))$/

/** "Comparação (símile)", "personificação ou prosopopeia" → nomes separados. */
function conceptNames(concept: string): string[] {
  return fold(concept)
    .split(/\s*[()/,;:]\s*|\s+(?:e|ou)\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4 && !CATEGORY_NAME.test(p))
}

/** Tira da pergunta o que está entre aspas e o próprio trecho: citar o trecho não é nomear. */
function withoutQuotes(question: string, excerpt: string): string {
  let q = fold(question)
  const e = fold(excerpt).replace(/^["“«]|["”»]$/g, "").trim()
  if (e.length >= 10) q = q.split(e).join(" ")
  return q.replace(/["“«][^"”»]{2,400}["”»]/g, " ")
}

export function namesTargetConcept(
  question: string,
  concepts: string[],
  /**
   * Trecho em que a pergunta se ancora. Com ele, vale a regra LARGA: citar o
   * nome de um conceito em qualquer lugar da pergunta entrega a resposta —
   * "que efeito a hipérbole provoca?", "que recurso caracteriza a
   * comparação?". Medido no livro real (dez/2026, auditoria com juiz
   * externo): a regra estreita deixou passar 5 de 77 perguntas assim, e uma
   * delas afirmava uma hipérbole que o trecho não tem. Exceção: a palavra
   * está NO PRÓPRIO TRECHO ("gêmeos paradoxos" é texto do livro).
   */
  excerpt?: string,
  /** Conceitos para a regra larga (sem o vocabulário geral do material). */
  broadConcepts: string[] = concepts,
): boolean {
  const q = fold(question)
  for (const c of concepts) {
    const name = fold(c).trim()
    if (name.length < 4) continue
    const re = new RegExp(
      `\\b(?:identifique|encontre|localize|reconheca|aponte|mostre|explique|analise|cite)\\s+(?:a|o|uma|um|as|os)?\\s*${escapeRe(name)}`,
    )
    if (re.test(q)) return true
    if (new RegExp(`\\b(?:a|o|uma|um)\\s+${escapeRe(name)}\\s+(?:presente|usad[ao]|utilizad[ao]|empregad[ao]|no\\s+trecho|neste\\s+trecho|nesse\\s+trecho)`).test(q)) return true
  }
  if (excerpt == null) return false
  const bare = withoutQuotes(question, excerpt)
  const inExcerpt = fold(excerpt)
  for (const c of broadConcepts) {
    for (const name of conceptNames(c)) {
      if (inExcerpt.includes(name)) continue
      if (new RegExp(`\\b${escapeRe(name)}(?:s|es)?\\b`).test(bare)) return true
    }
  }
  return false
}

export function containsDefinition(question: string): boolean {
  return DEFINITION_PATTERNS.some((re) => re.test(question))
}
