// lib/adaptive/objective.ts
//
// Resolve o OBJETIVO da sessão de forma estável entre turnos.
//
// POR QUE EXISTE (bug real de produção)
// A rota recalculava o objetivo a cada turno a partir da ÚLTIMA mensagem do
// aluno. Então esta conversa quebrava:
//
//   turno 1  "me ajuda a estudar sobre minha prova do livro"  → objetivo vago
//   turno 2  "sobre as figuras de linguagem presentes no livro" → específico
//   turno 3  "sim"            → objetivo virou "sim"  → fase DESCOBERTA
//   turno 4  "Ok, vamos começar" → idem               → fase DESCOBERTA
//
// Como a fase é derivada do objetivo, "sim" apagava o objetivo e jogava o
// tutor de volta pra descoberta — que é exatamente o sintoma relatado: ele
// pedia de novo um trecho/material que já tinha.
//
// Regra determinística aqui:
//   1. mensagem de CONTINUIDADE ("sim", "ok", "vamos", "yes", "continue")
//      nunca define objetivo;
//   2. o objetivo nunca REGRIDE: uma vez específico, só é trocado por outro
//      específico;
//   3. um objetivo vago PODE ser promovido quando o aluno especifica.
//
// Módulo PURO: sem DB e sem IO.

import { isObjectiveSpecific } from "@/lib/adaptive/pedagogical-phase"

function normalize(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

/**
 * Mensagens que só mandam o tutor seguir. Não carregam objetivo nenhum.
 *
 * Três idiomas porque o produto responde em PT/EN/ES e a continuidade tem
 * que funcionar igual nos três.
 */
const CONTINUATION = new Set([
  // português
  "sim", "s", "ok", "okay", "blz", "beleza", "claro", "bora", "vamos",
  "vamos la", "vamos comecar", "pode comecar", "pode ir", "comecar",
  "continua", "continuar", "segue", "seguir", "manda", "manda ver",
  "pode mandar", "quero", "quero sim", "isso", "isso mesmo", "certo",
  "ta bom", "tudo bem", "agora", "proxima", "proximo", "mais uma",
  "entendi", "uhum", "aham", "pode ser", "fechado", "show",
  // inglês
  "yes", "y", "yeah", "yep", "sure", "go", "go ahead", "lets go",
  "let s go", "let s start", "lets start", "start", "continue", "next",
  "ok lets go", "sounds good", "got it", "i see", "more",
  // espanhol
  "si", "claro que si", "vale", "dale", "vamos a empezar", "empezar",
  "continuar ahora", "siguiente", "listo", "de acuerdo", "entendido",
])

/**
 * Textos que o PRÓPRIO cliente gera quando o aluno manda só anexo, sem
 * escrever nada (ver components/chat-interface.tsx). Não são fala do aluno,
 * então não podem virar o objetivo da sessão.
 */
const CLIENT_PLACEHOLDERS = new Set([
  "arquivos anexados",
  "arquivo anexado",
  "files attached",
  "archivos adjuntos",
])

/** Até este tamanho, uma mensagem sem conteúdo novo é tratada como continuidade. */
const SHORT_MESSAGE_WORDS = 4

/**
 * `true` quando a mensagem só pede pro tutor prosseguir.
 *
 * Conservador de propósito: na dúvida devolve `false`, porque tratar um
 * objetivo real como continuidade seria pior (congelaria o escopo errado).
 */
export function isContinuationMessage(text: string | null | undefined): boolean {
  if (text == null) return false
  const n = normalize(text)
  // Texto vazio não carrega objetivo — tratar como continuidade impede que
  // uma mensagem só com anexo zere o escopo da sessão.
  if (n.length === 0) return true
  if (CONTINUATION.has(n)) return true
  if (CLIENT_PLACEHOLDERS.has(n)) return true

  // Frases curtas formadas só por palavras de continuidade ("ok, vamos").
  const words = n.split(" ").filter(Boolean)
  if (words.length <= SHORT_MESSAGE_WORDS) {
    const allContinuation = words.every(
      (w) => CONTINUATION.has(w) || w === "e" || w === "a" || w === "and",
    )
    if (allContinuation) return true
  }
  return false
}

export interface ResolveObjectiveArgs {
  /** Objetivo já gravado na thread (fonte de verdade entre turnos). */
  stored?: string | null
  /** Objetivo explícito mandado pelo cliente, se houver. */
  fromClient?: string | null
  /** Textos das mensagens do aluno, na ordem da conversa. */
  userTexts: string[]
}

export interface ResolvedObjective {
  objective: string | null
  /** De onde veio — para log e para teste. */
  source: "client" | "stored" | "message" | "none"
  /** `true` quando o objetivo foi promovido de vago para específico. */
  upgraded: boolean
}

const MAX_LEN = 200

/**
 * Objetivo efetivo do turno. Determinístico: mesma entrada, mesma saída.
 */
export function resolveObjective(args: ResolveObjectiveArgs): ResolvedObjective {
  const stored = args.stored?.trim() || null
  const fromClient = args.fromClient?.trim() || null

  // Cliente mandou explicitamente: respeita, desde que não seja continuidade.
  if (fromClient && !isContinuationMessage(fromClient)) {
    return { objective: fromClient.slice(0, MAX_LEN), source: "client", upgraded: false }
  }

  // Candidato: a mensagem mais RECENTE que carrega objetivo. Mensagens de
  // continuidade ficam de fora — eram elas que apagavam o escopo.
  let candidate: string | null = null
  for (let i = args.userTexts.length - 1; i >= 0; i--) {
    const t = args.userTexts[i]?.trim()
    if (!t || isContinuationMessage(t)) continue
    candidate = t.slice(0, MAX_LEN)
    break
  }

  if (!stored) {
    return candidate
      ? { objective: candidate, source: "message", upgraded: false }
      : { objective: null, source: "none", upgraded: false }
  }

  if (!candidate || candidate === stored) {
    return { objective: stored, source: "stored", upgraded: false }
  }

  const storedSpecific = isObjectiveSpecific(stored)
  const candidateSpecific = isObjectiveSpecific(candidate)

  // Uma vez ESPECÍFICO, o objetivo é fixo na thread.
  //
  // A maioria das mensagens numa sessão de tutoria são RESPOSTAS às questões
  // do tutor ("acho que é uma metáfora porque compara sem usar como"), não
  // objetivos novos. Deixar qualquer frase substantiva reescrever o escopo
  // sequestrava a sessão a cada resposta do aluno — e aí a fase era derivada
  // de um objetivo sem sentido.
  //
  // Objetivo novo, no produto, abre uma THREAD nova (botão "Novo objetivo").
  // Então "objetivo" e "thread" são a mesma unidade, e trocar de objetivo
  // dentro da thread não é um caso que precise ser adivinhado do texto.
  if (storedSpecific) {
    return { objective: stored, source: "stored", upgraded: false }
  }

  // Objetivo guardado ainda é vago: a especificação do aluno PROMOVE o escopo
  // ("prova do livro" → "figuras de linguagem no livro").
  if (candidateSpecific) {
    return { objective: candidate, source: "message", upgraded: true }
  }

  // Ambos vagos: a intenção mais recente vale.
  return { objective: candidate, source: "message", upgraded: false }
}

/**
 * CONFUSÃO: "não entendi", "como assim?", "tô perdido".
 *
 * Não é resposta acadêmica — não conta como erro (não gera evidência contra
 * o aluno) nem como deixa pra avançar. A conduta é trocar de REPRESENTAÇÃO,
 * e quem decide isso é a fase `remediation`.
 */
const CONFUSION_PATTERNS = [
  // português
  /\bn(ã|a)o\s+(entendi|compreendi|peguei|saquei)\b/i,
  /\bn(ã|a)o\s+faz\s+sentido\b/i,
  /\bcomo\s+assim\b/i,
  /\b(t(ô|o)|estou)\s+(confus[ao]|perdid[ao]|boiando)\b/i,
  /\bn(ã|a)o\s+entendo\b/i,
  /\bfiquei\s+(confus[ao]|perdid[ao])\b/i,
  /\bpode\s+(explicar|repetir)\s+de\s+novo\b/i,
  // "pera", "peraí", "pera aí" — citado literalmente no princípio 9. Só
  // quando é a fala inteira ou abre a frase: "pera" é também a fruta.
  /^\s*p[eê]ra+(?:[ií]|\s+a[ií])?\s*[,.!?…]*(?:\s|$)/i,
  /\bn(ã|a)o\s+(t(ô|o)|estou)\s+entendendo\b/i,
  // inglês
  /\b(i\s+)?do(n'?t|\s+not)\s+(understand|get\s+it|follow)\b/i,
  /\b(that|this)\s+do(esn'?t|es\s+not)\s+make\s+sense\b/i,
  /\b(i'?m|im)\s+(confused|lost)\b/i,
  /\bwhat\s+do\s+you\s+mean\b/i,
  // espanhol
  /\bno\s+(entiendo|entend(í|i)|comprendo)\b/i,
  /\bno\s+tiene\s+sentido\b/i,
  /\b(estoy|ando)\s+(confundid[ao]|perdid[ao])\b/i,
  /\b(a\s+qu(é|e)\s+te\s+refieres|c(ó|o)mo\s+as(í|i))\b/i,
]

export function isConfusionMessage(text: string | null | undefined): boolean {
  if (!text) return false
  return CONFUSION_PATTERNS.some((re) => re.test(text))
}

// ───────────────────────────────────────────────────────────────────────────
// RÓTULO DE EXIBIÇÃO DO OBJETIVO
//
// O objetivo GUARDADO é a frase do aluno, intacta: é identificador estável
// (as chaves de evidência dependem dele) e não muda. Mas exibido cru, o
// histórico e a barra de objetivo mostravam "Tenho prova de química semana
// que vem sobre balanceamento de…" — medido no navegador, dez/2026. Este
// rótulo é SÓ para a tela: tira a moldura de conversa e deixa o conteúdo.
// Determinístico; na dúvida, devolve a frase original.
// ───────────────────────────────────────────────────────────────────────────

const WHEN =
  String.raw`(?:\s+(?:n[ao]\s+|nest[ao]\s+|para\s+|pra\s+)?(?:semana\s+que\s+vem|pr[oó]xima\s+semana|amanh[ãa]|hoje|depois\s+de\s+amanh[ãa]|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|m[eê]s\s+que\s+vem|daqui\s+a\s+\S+\s+dias?)(?:-feira)?)?`
const EXAM = String.raw`(?:prova|teste|avalia[çc][ãa]o|exame|simulado|recupera[çc][ãa]o|trabalho)`

const LEADS: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  // "tenho prova de química semana que vem sobre X" → "Química: X"
  [
    new RegExp(
      String.raw`^(?:eu\s+)?(?:tenho|terei|vou\s+ter|vai\s+ter)\s+(?:uma\s+)?${EXAM}\s+de\s+([\p{L}\s]{3,30}?)${WHEN}\s+(?:sobre|de|com)\s+(.+)$`,
      "iu",
    ),
    (m) => `${cap(m[1].trim())}: ${m[2]}`,
  ],
  // "tenho prova sobre X" / "tenho prova semana que vem de X"
  [
    new RegExp(String.raw`^(?:eu\s+)?(?:tenho|terei|vou\s+ter|vai\s+ter)\s+(?:uma\s+)?${EXAM}${WHEN}\s+(?:sobre|de|com)\s+(.+)$`, "iu"),
    (m) => m[1],
  ],
  // "preciso aprender X", "quero estudar X", "me ajuda a entender X"
  [
    /^(?:eu\s+)?(?:preciso|quero|queria|gostaria\s+de|tenho\s+que|vou)\s+(?:aprender|estudar|entender|revisar|treinar|praticar)\s+(?:sobre\s+)?(.+)$/iu,
    (m) => m[1],
  ],
  [/^me\s+(?:ajuda|ajude|ensina|ensine|explica|explique)\s+(?:a\s+|com\s+)?(?:estudar|aprender|entender|revisar)?\s*(.+)$/iu, (m) => m[1]],
]

function cap(s: string): string {
  return s ? s[0].toLocaleUpperCase("pt-BR") + s.slice(1) : s
}

export function objectiveLabel(objective: string | null | undefined): string | null {
  const raw = (objective ?? "").replace(/\s+/g, " ").trim()
  if (!raw) return null
  let t = raw.replace(/^(?:oi|ol[áa]|bom\s+dia|boa\s+tarde|boa\s+noite)[,!.\s]+/iu, "")
  for (const [re, pick] of LEADS) {
    const m = t.match(re)
    if (m) {
      t = pick(m)
      break
    }
  }
  t = t
    .replace(/\s+(?:para|pra)\s+(?:a\s+)?(?:minha|a)\s+(?:prova|avalia[çc][ãa]o|teste)\b.*$/iu, "")
    // Pontuação final sai ANTES do "quando": medido (dez/2026), "Tenho prova
    // de função quadrática na semana que vem." virava "Função quadrática na
    // semana que vem" por causa do ponto final.
    .replace(/[\s.!?,;:]+$/u, "")
    .replace(new RegExp(`${WHEN}$`, "iu"), "")
    .replace(/[\s.!?,;:]+$/u, "")
    .trim()
  return t.length >= 3 ? cap(t) : raw
}
