// lib/adaptive/turn-engine.ts
//
// O MOTOR DE TURNO — decisões determinísticas sobre cada mensagem do aluno.
//
// POR QUE EXISTE
// A especificação pedagógica do Atenis (29 princípios) não cabe num system
// prompt — e o que cabe num prompt é PEDIDO, não garantia. Este módulo é o
// lugar das decisões que o servidor toma SOZINHO, antes de o modelo escrever
// qualquer coisa:
//
//   • que tipo de fala é esta (resposta, continuidade, confusão, contestação,
//     feedback administrativo, pedido de progresso, pedido de correção);
//   • qual habilidade é o alvo agora (maior lacuna, erro recorrente, cobertura);
//   • qual dificuldade (escada 1→5);
//   • qual representação usar numa confusão (sem repetir a que falhou);
//   • o que conta como "resposta encerrou sem próxima ação".
//
// Antes desta peça, `recurringErrorType`, `nextDifficulty`,
// `DIFFICULTY_LADDER`, `REMEDIATION` e `largestGap` EXISTIAM mas não eram
// chamados por ninguém — as regras de dificuldade e de erro recorrente eram
// código morto. Aqui elas passam a decidir.
//
// Módulo PURO: sem banco, sem modelo, sem rede. Tudo aqui é testado direto.

import {
  DIFFICULTY_LADDER,
  REMEDIATION,
  nextDifficulty,
  recurringErrorType,
  type DifficultyLevel,
  type ErrorType,
} from "@/lib/adaptive/error-types"
import { isConfusionMessage, isContinuationMessage } from "@/lib/adaptive/objective"
import { evidenceTopic, sanitizeLabel, type ThreadState } from "@/lib/adaptive/thread-state"
import type { MasteryRow } from "@/lib/adaptive/recommendation"
import { stateFromBox, type KnowledgeState } from "@/lib/adaptive/knowledge-state"

// ───────────────────────────────────────────────────────────────────────────
// 1. CLASSIFICAÇÃO DO TURNO
// ───────────────────────────────────────────────────────────────────────────

export type TurnKind =
  /** Feedback explicitamente marcado como administrativo. */
  | "admin_feedback"
  /** O aluno contesta a correção anterior do tutor. */
  | "contest"
  /** O aluno pede para ver o próprio progresso / mapa de domínio. */
  | "progress_request"
  /** O aluno pede avaliação de um texto dele (redação, ensaio). */
  | "correction_request"
  /** O aluno pede um simulado / para ser testado. */
  | "simulation_request"
  /** "não entendi", "como assim?", "pera". */
  | "confusion"
  /** "sim" / "não" soltos — pode ser resposta a questão de sim/não. */
  | "yes_no"
  /** "ok", "vamos", "continue" — confirmação conversacional. */
  | "continuation"
  /** Qualquer outra coisa: tentativa de resposta ou pedido livre. */
  | "answer"

const ADMIN_MARKERS =
  /^\s*(?:\[\s*(?:feedback|admin)(?:\s+(?:admin|administrativo|feedback))?\s*\]|#\s*feedback\b|\/feedback\b|feedback\s+administrativo\s*:|feedback\s+admin\s*:|admin\s+feedback\s*:)/i

const CONTEST_PATTERNS: RegExp[] = [
  /\b(?:eu\s+)?acertei\b/i,
  /\bminha\s+resposta\s+(?:estava|est[áa]|tava|era)\s+(?:certa|correta)/i,
  /\b(?:voc[êe]|vc)\s+(?:errou|se\s+enganou|corrigiu\s+errado|me\s+corrigiu\s+errado|avaliou\s+errado)/i,
  /\b(?:estava|tava|est[áa])\s+(?:certo|correto)\s+sim\b/i,
  /\bn[ãa]o\s+(?:estava|est[áa]|tava)\s+errad[oa]\b/i,
  /\b(?:a\s+)?corre[çc][ãa]o\s+(?:est[áa]\s+|foi\s+)?errada\b/i,
  /\bmas\s+(?:eu\s+)?(?:disse|falei|respondi|escrevi)\s+(?:isso|exatamente|a\s+mesma)/i,
  /\bisso\s+(?:[ée]|foi)\s+o\s+que\s+eu\s+(?:disse|falei|respondi)\b/i,
  /\bI\s+(?:was|am)\s+(?:right|correct)\b/i,
  /\bmy\s+answer\s+(?:was|is)\s+(?:right|correct)\b/i,
  /\byou\s+(?:graded|marked|corrected)\s+(?:it\s+|me\s+)?(?:wrong|incorrectly)\b/i,
  /\b(?:mi\s+respuesta\s+)?estaba\s+(?:bien|correcta)\b/i,
]

const PROGRESS_PATTERNS: RegExp[] = [
  /\b(?:como|quanto)\s+(?:eu\s+)?(?:estou|t[ôo]|to|ando)\b/i,
  /\bmeu\s+progresso\b/i,
  /\bminha\s+prontid[ãa]o\b/i,
  /\bo\s+que\s+(?:ainda\s+)?(?:me\s+)?falta\b/i,
  /\bmapa\s+(?:de\s+)?dom[íi]nio\b/i,
  /\bquanto\s+(?:eu\s+)?(?:j[áa]\s+)?sei\b/i,
  /\bestou\s+pront[oa]\b/i,
  /\bhow\s+am\s+I\s+doing\b/i,
  /\bmy\s+(?:progress|readiness)\b/i,
  /\bc[óo]mo\s+voy\b/i,
]

const CORRECTION_PATTERNS: RegExp[] = [
  /\b(?:corrig(?:e|ir|ija|a)|avali(?:a|e|ar)|d[áa]\s+(?:uma\s+)?nota)\s+(?:a\s+|o\s+)?(?:minha|meu|esta|essa|este|esse)?\s*(?:reda[çc][ãa]o|texto|ensaio|disserta[çc][ãa]o|essay)\b/i,
  /\b(?:grade|correct|review)\s+my\s+(?:essay|text|writing)\b/i,
  /\bcorrige\s+(?:mi\s+)?(?:redacci[óo]n|ensayo)\b/i,
]

const SIMULATION_PATTERNS: RegExp[] = [
  /\b(?:me\s+d[áa]|faz(?:\s+um)?|fa[çc]a|quero|gera|monta|prepara|preciso\s+de|manda)\s+(?:um\s+)?simulado\b/i,
  /\bsimulado\s+(?:da|de|do)\s+(?:prova|mat[ée]ria|conte[úu]do)\b/i,
  /\bme\s+test[ae]\b/i,
  /\b(?:mock\s+exam|practice\s+test|quiz\s+me|give\s+me\s+a\s+(?:mock|practice)\s+(?:test|exam))\b/i,
  /\b(?:hazme|dame)\s+un\s+simulacro\b/i,
]

const YES_NO_RE = /^\s*(?:sim|n[ãa]o|yes|no|s[íi]|nope|yep|claro\s+que\s+(?:sim|n[ãa]o))\s*[.!]*\s*$/i

export interface ClassifyContext {
  /** Há avaliação anterior que poderia ser contestada? */
  hasLastEvaluated: boolean
  /** Há anexo nesta mensagem? (correção de texto costuma vir anexada) */
  hasAttachment?: boolean
}

export function classifyTurn(text: string, ctx: ClassifyContext): TurnKind {
  const t = (text ?? "").trim()

  if (ADMIN_MARKERS.test(t)) return "admin_feedback"

  // Contestação só faz sentido se houve uma avaliação para contestar.
  if (ctx.hasLastEvaluated && CONTEST_PATTERNS.some((re) => re.test(t))) return "contest"

  if (PROGRESS_PATTERNS.some((re) => re.test(t)) && t.length < 160) return "progress_request"

  // Pedido de correção de TEXTO: o pedido + o texto em si (longo) ou anexo.
  if (CORRECTION_PATTERNS.some((re) => re.test(t)) && (t.length >= 400 || ctx.hasAttachment)) {
    return "correction_request"
  }

  if (SIMULATION_PATTERNS.some((re) => re.test(t)) && t.length < 240) return "simulation_request"

  if (isConfusionMessage(t)) return "confusion"
  if (YES_NO_RE.test(t)) return "yes_no"
  if (isContinuationMessage(t)) return "continuation"
  // "acho que entendi", "faz sentido", "saquei": AUTORRELATO de compreensão
  // não é resposta (skill v1.8, regras 9 e 29 — explicado ≠ aprendido). Ia
  // para o avaliador como se fosse tentativa. Só quando a fala é SÓ isso:
  // "entendi, então x = 5" continua sendo resposta.
  if (isUnderstandingClaim(t)) return "continuation"
  return "answer"
}

const UNDERSTANDING_CLAIM =
  /^(?:(?:sim|ok|ah+|ahh*|hum+|hmm+|nossa|beleza|blz|certo|yes|oh|oh+|si)[\s,!.]+)*(?:acho\s+que\s+|agora\s+|ja\s+|eu\s+|creio\s+que\s+|i\s+think\s+|now\s+|creo\s+que\s+|ahora\s+|ya\s+)*(?:entendi|compreendi|saquei|captei|faz\s+sentido|fez\s+sentido|ficou\s+claro|t[aá]\s+claro|i\s+understand|i\s+get\s+it|got\s+it|makes\s+sense|that\s+makes\s+sense|entiendo|entend[ií]|tiene\s+sentido)(?:\s+(?:sim|agora|tudo|now|ahora|perfeitamente|perfectly))*[\s!.]*$/i

/** A fala é só um autorrelato de compreensão (nada de conteúdo)? */
export function isUnderstandingClaim(text: string): boolean {
  const t = (text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
  if (!t || t.length > 60) return false
  return UNDERSTANDING_CLAIM.test(t)
}

/**
 * A questão pendente é de SIM/NÃO?
 *
 * Princípio 26 tem uma nuance: "sim" a uma pergunta legítima de sim/não É
 * resposta acadêmica. Isto é só o pré-filtro barato; quem decide se a fala
 * respondeu a questão é o avaliador (que também vê a questão inteira).
 */
export function isYesNoQuestion(question: string): boolean {
  const q = (question ?? "").trim()
  if (!q) return false
  // Última frase interrogativa.
  const sentences = q.split(/(?<=[?])\s+|\n+/).filter((s) => s.includes("?"))
  const last = (sentences[sentences.length - 1] ?? "").trim()
  if (!last) return false
  if (/\b(?:qual|quais|como|por\s*qu[eê]|o\s+que|onde|quando|quant[oa]s?|quem|explique|justifique|identifique|which|what|how|why|where|when|who)\b/i.test(last)) {
    return false
  }
  // Sem `\b` no fim: em JS `\b` é ASCII, e não existe fronteira de palavra
  // depois de "É" — "É possível...?" nunca casava.
  return /^(?:[ée]|h[áa]|existe|pode|est[áa]|tem|seria|foi|houve|o\s+trecho|a\s+frase|voc[êe]\s+(?:concorda|acha)|isso|is|are|does|do|can|was|were)(?=[\s,]|$)/i.test(last)
}

// ───────────────────────────────────────────────────────────────────────────
// 2. ESTADO POR HABILIDADE CANÔNICA
// ───────────────────────────────────────────────────────────────────────────

export interface SkillStat {
  index: number
  skill: string
  topic: string
  state: KnowledgeState
  attempts: number
  correct: number
  box: number
}

/**
 * Estado de cada habilidade CANÔNICA, por ÍNDICE.
 *
 * O tópico de cada habilidade é `evidenceTopic(objetivo, skills[i])` — sempre
 * a mesma string para a mesma habilidade. A busca no mastery é por IGUALDADE
 * desse tópico, não por substring.
 */
export function skillStats(
  objective: string,
  skills: string[],
  mastery: MasteryRow[],
): SkillStat[] {
  const byTopic = new Map(mastery.map((m) => [m.topic.toLowerCase().trim(), m]))
  return skills.map((skill, index) => {
    const topic = evidenceTopic(objective, skill)
    const m = byTopic.get(topic.toLowerCase().trim())
    return {
      index,
      skill,
      topic,
      state: m ? stateFromBox(m.box, m.times_seen) : "UNTESTED",
      attempts: m?.times_seen ?? 0,
      correct: m?.times_correct ?? 0,
      box: m?.box ?? 0,
    }
  })
}

/**
 * QUAL HABILIDADE ENSINAR/TESTAR AGORA.
 *
 * Ordem: erro recorrente → maior lacuna (GAP antes de PARTIAL, mais tentativas
 * primeiro) → próxima habilidade NÃO TESTADA (cobertura) → nenhuma.
 *
 * Determinística: mesmo estado, mesmo alvo.
 */
export function nextTargetSkill(
  stats: SkillStat[],
  errors: ThreadState["errors"],
): number | null {
  if (stats.length === 0) return null

  // 1. Erro recorrente numa habilidade ainda não dominada.
  for (const s of stats) {
    if (s.state === "MASTERED") continue
    const mine = errors.filter((e) => e.s === s.index).map((e) => ({ errorType: e.t }))
    if (recurringErrorType(mine, 2)) return s.index
  }

  // 2. Maior lacuna.
  const weak = stats
    .filter((s) => s.state === "GAP" || s.state === "PARTIAL")
    .sort((a, b) => {
      if (a.state !== b.state) return a.state === "GAP" ? -1 : 1
      if (b.attempts !== a.attempts) return b.attempts - a.attempts
      return a.box - b.box
    })
  if (weak.length > 0) return weak[0].index

  // 3. Cobertura: a próxima não testada, na ordem do material.
  const untested = stats.find((s) => s.state === "UNTESTED")
  if (untested) return untested.index

  return null
}

// ───────────────────────────────────────────────────────────────────────────
// 3. REPRESENTAÇÕES (princípios 9, 10, 11, 12)
// ───────────────────────────────────────────────────────────────────────────

export type RepresentationId = "tabela" | "analogia" | "exemplo" | "passo" | "desenho" | "simples"

export const REPRESENTATIONS: Array<{ id: RepresentationId; instruction: string }> = [
  {
    id: "tabela",
    instruction:
      "TABELA DE CONTRASTE. Monte uma tabela Markdown comparando o conceito com o que ele está sendo confundido: | | Conceito A | Conceito B | com as linhas Compara, Significa, Responde, Erro comum.",
  },
  {
    id: "analogia",
    instruction:
      "ANALOGIA COM MAPEAMENTO. Use uma analogia do cotidiano e explicite o mapeamento ANALOGIA → MAPEAMENTO → CONCEITO REAL. Termine voltando ao termo acadêmico exato — a analogia é ponte, não substituto.",
  },
  {
    id: "exemplo",
    instruction:
      "EXEMPLO CONCRETO RESOLVIDO. Pegue UM exemplo concreto (de preferência do material) e resolva-o passo a passo, mostrando onde o conceito aparece.",
  },
  {
    id: "passo",
    instruction:
      "SEQUÊNCIA PASSO A PASSO. Quebre o raciocínio em passos numerados curtos, um por linha, sem parágrafo corrido.",
  },
  {
    id: "desenho",
    instruction:
      "DESENHO TEXTUAL. Represente a ideia como um esquema em texto (setas, colunas, blocos), algo que dê para 'ver'.",
  },
  {
    id: "simples",
    instruction:
      "LINGUAGEM MAIS SIMPLES. Frases curtas, sem jargão, uma ideia por frase. Depois reintroduza o termo técnico.",
  },
]

/**
 * Escolhe a representação da próxima reexplicação.
 *
 * Nunca repete uma que já foi usada nesta confusão. Se alguma representação
 * já FUNCIONOU com este aluno (acerto logo depois dela), ela vem primeiro.
 */
export function pickRepresentation(
  usedReps: string[],
  preferredRep: string | null,
): (typeof REPRESENTATIONS)[number] {
  const used = new Set(usedReps)
  if (preferredRep && !used.has(preferredRep)) {
    const pref = REPRESENTATIONS.find((r) => r.id === preferredRep)
    if (pref) return pref
  }
  const fresh = REPRESENTATIONS.find((r) => !used.has(r.id))
  if (fresh) return fresh
  // Esgotou as representações: recomeça, mas nunca pela última usada.
  const last = usedReps[usedReps.length - 1]
  return REPRESENTATIONS.find((r) => r.id !== last) ?? REPRESENTATIONS[0]
}

// ───────────────────────────────────────────────────────────────────────────
// 4. ATUALIZAÇÃO APÓS VEREDITOS (dificuldade, sequência, erros, representação)
// ───────────────────────────────────────────────────────────────────────────

export interface ItemVerdict {
  skillIndex: number | null
  verdict: "correct" | "partial" | "incorrect"
  errorType?: ErrorType | null
  /** Trecho da resposta do aluno onde está o erro — já conferido literal (answer-eval `groundItem`). */
  wrongPart?: string
  /** Pedido da pergunta que ficou sem resposta — já conferido literal. */
  missingPart?: string
}

/**
 * Aplica os vereditos do turno ao estado do motor. Puro: devolve um estado
 * novo, não muta o recebido.
 */
export function applyVerdicts(state: ThreadState, verdicts: ItemVerdict[]): ThreadState {
  const difficulty = { ...state.difficulty }
  const streak = { ...state.streak }
  const errors = [...state.errors]
  let preferredRep = state.preferredRep
  let usedReps = state.usedReps
  let lastRep = state.lastRep

  let anyCorrect = false
  for (const v of verdicts) {
    const key = v.skillIndex == null ? null : String(v.skillIndex)
    if (v.verdict === "correct") anyCorrect = true
    if (key == null) {
      if (v.verdict !== "correct" && v.errorType) errors.push({ s: null, t: v.errorType })
      continue
    }
    const current = (difficulty[key] ?? 1) as DifficultyLevel
    if (v.verdict === "correct") {
      streak[key] = (streak[key] ?? 0) + 1
      difficulty[key] = nextDifficulty({
        current,
        lastCorrect: true,
        consecutiveCorrect: streak[key],
      })
    } else {
      streak[key] = 0
      // Parcial não desce de nível — o raciocínio estava no caminho.
      difficulty[key] =
        v.verdict === "partial"
          ? current
          : nextDifficulty({ current, lastCorrect: false, consecutiveCorrect: 0 })
      if (v.errorType) errors.push({ s: v.skillIndex, t: v.errorType })
    }
  }

  // A representação usada na última reexplicação FUNCIONOU se o aluno acertou
  // logo em seguida: passa a ser a preferida dele.
  if (anyCorrect && lastRep) {
    preferredRep = lastRep
    usedReps = []
    lastRep = null
  }

  return {
    ...state,
    difficulty,
    streak,
    errors: errors.slice(-24),
    preferredRep,
    usedReps,
    lastRep,
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 5. DIRETIVAS PARA O PROMPT DA FASE DE ENSINO
// ───────────────────────────────────────────────────────────────────────────

export interface DirectiveContext {
  target: SkillStat | null
  difficulty: DifficultyLevel
  lastVerdicts: ItemVerdict[]
  errors: ThreadState["errors"]
  preferredRep: string | null
  adminDirectives: string[]
  skills: string[]
}

/**
 * Blocos curtos e DECIDIDOS que entram no prompt da fase de ensino.
 *
 * Não são "regras gerais" — são fatos deste turno: qual habilidade, qual
 * nível, qual foi o tipo do erro, se ele é recorrente. O modelo não escolhe
 * nada disso; só executa.
 */
export function teachingDirectives(ctx: DirectiveContext): string[] {
  const out: string[] = []

  if (ctx.target) {
    const lvl = ctx.difficulty
    const label = DIFFICULTY_LADDER[lvl - 1]
    out.push(
      `## ALVO DESTE TURNO (decidido pelo servidor)
Habilidade: **${ctx.target.skill}** — estado ${ctx.target.state}, ${ctx.target.correct}/${ctx.target.attempts} acertos.
Nível do próximo exercício: **${lvl}/5 — ${label}**.${
        lvl >= 3
          ? "\nNeste nível, peça que ele explique com as próprias palavras ou como se estivesse ensinando (teach-back)."
          : ""
      }
O exercício deve ser respondido SEM consultar a explicação acima ("resolva sem voltar").`,
    )
  }

  // Protocolo de correção dirigido ao TIPO do erro (princípios 5 e 6).
  const wrong = ctx.lastVerdicts.filter((v) => v.verdict !== "correct")
  const right = ctx.lastVerdicts.filter((v) => v.verdict === "correct")
  if (ctx.lastVerdicts.length > 0) {
    const lines = [`## A ÚLTIMA RESPOSTA DO ALUNO (avaliada pelo servidor)`]
    if (right.length) {
      lines.push(
        `Acertou ${right.length} item(ns): reconheça isso em uma frase e NÃO dê mini-lesson do que ele acabou de acertar — avance para o alvo deste turno (princípio 6: reduzir repetição do que já domina).`,
      )
    }
    for (const v of wrong) {
      const skill = v.skillIndex != null ? ctx.skills[v.skillIndex] : null
      // Regra 6: ONDE está o erro é fato conferido pelo servidor, não palpite
      // do modelo. Medido com modelo real (28/12): sem isto, um texto disse
      // "você isolou a incógnita corretamente" sobre "2x = 11 + 3" — o erro
      // estava justamente ao isolar.
      const where = v.wrongPart
        ? ` O erro está no trecho «${quoteSafe(v.wrongPart)}» da resposta dele (conferido pelo servidor): localize o erro citando esse trecho e NUNCA diga que essa etapa estava certa.`
        : ""
      const missing = v.missingPart ? ` Faltou o que a pergunta pediu: «${quoteSafe(v.missingPart)}».` : ""
      lines.push(
        `${v.verdict === "partial" ? "Acertou em parte" : "Errou"}${skill ? ` em "${skill}"` : ""}${
          v.errorType ? ` — tipo: ${v.errorType}` : ""
        }.${where}${missing}${v.errorType ? ` Conduta: ${REMEDIATION[v.errorType]}` : ""}`,
      )
    }
    if (wrong.length) {
      lines.push(
        "Protocolo: diga o que estava CERTO, localize o erro com precisão, explique por que ocorreu, corrija SÓ o necessário e termine com uma questão nova que teste exatamente essa lacuna. Não reensine o capítulo.",
      )
    }
    out.push(lines.join("\n"))
  }

  // Erro recorrente (princípio 17).
  const forTarget = ctx.target
    ? ctx.errors.filter((e) => e.s === ctx.target!.index).map((e) => ({ errorType: e.t }))
    : ctx.errors.map((e) => ({ errorType: e.t }))
  const recurrent = recurringErrorType(forTarget, 2)
  if (recurrent) {
    const n = forTarget.filter((e) => e.errorType === recurrent).length
    out.push(
      `## ERRO RECORRENTE — ${recurrent}, ${n} vezes${ctx.target ? ` em "${ctx.target.skill}"` : ""}
Não trate como erro isolado. Crie uma intervenção ESPECÍFICA para esse padrão (uma regra curta ou esquema que ataque exatamente esse tipo de erro) e exercícios cirúrgicos só sobre ele. Conduta-base: ${REMEDIATION[recurrent]}`,
    )
  }

  if (ctx.preferredRep) {
    const rep = REPRESENTATIONS.find((r) => r.id === ctx.preferredRep)
    if (rep) {
      out.push(
        `## REPRESENTAÇÃO QUE FUNCIONA COM ESTE ALUNO\nQuando precisar explicar, prefira: ${rep.instruction}`,
      )
    }
  }

  // O ajuste do admin NÃO entra aqui: vai pelo composeSystemPrompt, logo
  // antes da constituição, em todas as fases (regra 25, medido em 28/12).

  return out
}

/**
 * Regra 25 — "incorporar o feedback ao comportamento subsequente". Bloco único
 * usado em TODO caminho que gera texto (texto livre de qualquer fase,
 * representação estruturada, pergunta do diagnóstico). Medido com modelo real
 * (28/12/2026): só as fases de ensino recebiam o bloco — com a diretiva
 * apenas no estado do servidor, o modelo a seguiu 0 de 3.
 */
export function adminDirectivesBlock(directives: string[]): string | null {
  const ds = directives.map((d) => d.trim()).filter(Boolean)
  if (ds.length === 0) return null
  return `## AJUSTES DE UM ADMINISTRADOR PARA ESTA CONVERSA — APLIQUE NESTA RESPOSTA
O administrador do Atenis pediu, para esta conversa:
${ds.map((d) => `- ${d}`).join("\n")}
Cumpra isso em TUDO o que você escrever agora — explicação, exemplo, analogia e exercício. Vale dentro da constituição: não muda fase, nota, prontidão nem veredito.`
}

// ───────────────────────────────────────────────────────────────────────────
// 6. MAPA DE DOMÍNIO (princípio 22) — montado pelo servidor
// ───────────────────────────────────────────────────────────────────────────

const STATE_ICON: Record<KnowledgeState, string> = {
  MASTERED: "✅ Dominado",
  PARTIAL: "🟡 Parcial",
  GAP: "❌ Lacuna",
  UNTESTED: "⬜ Não testado",
}

const MAP_TEXT: Record<string, { title: string; ready: (n: number) => string; none: string; note: string }> = {
  pt: {
    title: "Onde você está agora",
    ready: (n) => `Prontidão estimada: **${n}%**.`,
    none: "Prontidão: ainda sem evidência suficiente para estimar.",
    note: "É uma estimativa a partir do que você demonstrou até aqui — não é nota garantida nem previsão de aprovação.",
  },
  en: {
    title: "Where you are now",
    ready: (n) => `Estimated readiness: **${n}%**.`,
    none: "Readiness: not enough evidence yet to estimate.",
    note: "This is an estimate from what you've demonstrated so far — not a guaranteed grade or a prediction of passing.",
  },
  es: {
    title: "Dónde estás ahora",
    ready: (n) => `Preparación estimada: **${n}%**.`,
    none: "Preparación: todavía sin evidencia suficiente para estimar.",
    note: "Es una estimación a partir de lo que demostraste — no es una nota garantizada ni una predicción de aprobación.",
  },
}

export function masteryMapMarkdown(
  stats: SkillStat[],
  readiness: number | null,
  language: string | null,
): string {
  const t = MAP_TEXT[language ?? "pt"] ?? MAP_TEXT.pt
  const lines = [`**${t.title}**`, ""]
  if (stats.length > 0) {
    lines.push("| Habilidade | Estado |", "|---|---|")
    for (const s of stats) lines.push(`| ${s.skill} | ${STATE_ICON[s.state]} |`)
    lines.push("")
  }
  lines.push(readiness == null ? t.none : t.ready(readiness), "", `_${t.note}_`)
  return lines.join("\n")
}

// ───────────────────────────────────────────────────────────────────────────
// 7. VALIDAÇÃO DA RESPOSTA DA IA (princípios 13 e 26)
// ───────────────────────────────────────────────────────────────────────────

const ACTIVITY_VERBS =
  /(?:^|\n|[.!:](?:\*\*)?\s+)(?:\*\*)?\s*(?:(?:agora|ent[ãa]o|now|then|ahora)\s*,?\s+)?(?:identifique|explique|calcule|resolva|classifique|justifique|responda|escreva|analise|compare|d[êe]|cite|indique|diga|complete|reescreva|encontre|determine|mostre|aponte|transforme|crie|monte|converta|ordene|relacione|marque|leia|tente|agora\s+(?:[ée]\s+)?(?:sua|tua)\s+vez|identify|explain|calculate|solve|classify|justify|answer|write|analyze|compare|find|show|try)\b/i

/**
 * A resposta termina com uma PRÓXIMA AÇÃO para o aluno?
 *
 * Olha só o final (onde a próxima ação tem de estar). Pergunta ou comando de
 * exercício contam; parágrafo explicativo sozinho não.
 */
export function endsWithActivity(text: string): boolean {
  const tail = (text ?? "").trim().slice(-500)
  if (!tail) return false
  if (asksPermissionToContinue(text)) return false
  if (/\?\s*(?:\*\*)?\s*$/.test(tail) || /\?[^\n]{0,80}$/.test(tail)) return true
  // "Sua vez: ..." / "Your turn: ..." — passagem explícita da vez ao aluno.
  if (/\b(?:sua|tua)\s+vez\b|\byour\s+turn\b|\btu\s+turno\b/i.test(tail.slice(-300))) return true
  // Rótulo de atividade seguido de conteúdo ("**EXERCÍCIO:** Encontre…").
  // Medido: sem isto o servidor acrescentava uma SEGUNDA atividade depois do
  // exercício que o modelo já tinha proposto.
  if (/(?:^|\n)\s*(?:\*\*)?\s*(?:exerc[íi]cio|atividade|desafio|tarefa|pr[áa]tica|exercise|task|ejercicio)\s*\d*\s*:?\s*(?:\*\*)?\s*:?\s*\S/i.test(tail.slice(-400))) return true
  return ACTIVITY_VERBS.test(tail)
}

/**
 * Termina devolvendo a condução ao aluno ("Quer fazer um exercício?")?
 *
 * Proibido pelo princípio 13: o método conduz. Este detector serve para
 * medir e registrar a violação — não para reescrever texto já enviado.
 */
export function asksPermissionToContinue(text: string): boolean {
  const tail = (text ?? "").trim().slice(-220)
  return /(?:quer|gostaria\s+de|deseja|posso|vamos|bora|want\s+(?:me\s+)?to|shall\s+we|would\s+you\s+like)\s+(?:que\s+eu\s+)?(?:fazer|continuar|seguir|praticar|tentar|explicar|mais\s+um|outro|ver|treinar|try|continue|practice|do|explain)?[^?\n]{0,60}\?\s*(?:\*\*)?\s*$/i.test(
    tail,
  )
}

// ───────────────────────────────────────────────────────────────────────────
// 8. ESCOPO PROVISÓRIO SEM MATERIAL
// ───────────────────────────────────────────────────────────────────────────

const PROVISIONAL: Record<string, (o: string) => string> = {
  pt: (o) =>
    `Como você não mandou material, vou trabalhar com um escopo provisório de **${o}** — ele pode não ser exatamente o que o seu professor vai cobrar. Se tiver a matéria, slides ou uma prova antiga, me manda que eu ajusto.`,
  en: (o) =>
    `Since you didn't send any material, I'll work with a provisional scope for **${o}** — it may not match exactly what your teacher will test. If you have notes, slides or an old test, send them and I'll adjust.`,
  es: (o) =>
    `Como no enviaste material, voy a trabajar con un alcance provisional de **${o}** — puede no ser exactamente lo que tu profesor va a evaluar. Si tienes apuntes, diapositivas o un examen anterior, envíamelos y lo ajusto.`,
}

export function provisionalScopeNote(objective: string, language: string | null): string {
  return (PROVISIONAL[language ?? "pt"] ?? PROVISIONAL.pt)(objective)
}

// ───────────────────────────────────────────────────────────────────────────
// 9. FEEDBACK ADMINISTRATIVO (princípio 25)
// ───────────────────────────────────────────────────────────────────────────

/** Remove o marcador e devolve o conteúdo do feedback. */
export function stripAdminMarker(text: string): string {
  return (text ?? "").replace(ADMIN_MARKERS, "").trim().slice(0, 400)
}

/** Só administrador real ajusta o comportamento por feedback. */
export function canApplyAdminFeedback(role: string | null | undefined): boolean {
  return (role ?? "").trim().toLowerCase() === "admin"
}

/** Tópico estável de uma habilidade canônica (reexport conveniente). */
export function topicForSkill(objective: string, skills: string[], index: number | null): string | null {
  if (index == null || index < 0 || index >= skills.length) return null
  return evidenceTopic(objective, skills[index])
}

// ───────────────────────────────────────────────────────────────────────────
// 10. AJUSTES DE PRONTIDÃO (dificuldade e erro recorrente)
// ───────────────────────────────────────────────────────────────────────────

/** Domínio demonstrado em nível baixo vale menos (reconhecer ≠ resolver prova). */
export function difficultyFactor(level: number | undefined): number {
  if (!level || level <= 1) return 0.7
  if (level === 2) return 0.8
  if (level === 3) return 0.9
  return 1
}

/**
 * Multiplicador por tópico para `summarize`. Uma habilidade com erro
 * recorrente fica limitada a 60%: acertar às vezes não apaga um padrão de
 * erro que continua aparecendo.
 */
export function readinessAdjustments(
  stats: SkillStat[],
  state: Pick<ThreadState, "difficulty" | "errors">,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const s of stats) {
    if (s.attempts === 0) continue
    let f = difficultyFactor(state.difficulty[String(s.index)])
    const mine = state.errors.filter((e) => e.s === s.index).map((e) => ({ errorType: e.t }))
    if (recurringErrorType(mine, 2)) f = Math.min(f, 0.6)
    out[s.topic.toLowerCase().trim()] = f
  }
  return out
}

// ───────────────────────────────────────────────────────────────────────────
// 11. TEXTOS ESCRITOS PELO SERVIDOR
// ───────────────────────────────────────────────────────────────────────────

const RESULT_ICON = { correct: "✅", partial: "🟡", incorrect: "❌" } as const
const ERROR_LABEL: Record<ErrorType, string> = {
  CONCEPTUAL: "lacuna conceitual",
  CALCULATION: "conceito certo, erro de cálculo",
  READING: "erro de leitura do enunciado",
  VOCABULARY: "faltou o termo técnico",
  DISTRACTION: "sabia, escorregou",
  INCOMPLETE: "começou certo, ficou incompleto",
}

/**
 * Tabela de correção do simulado (princípio 21), montada pelo SERVIDOR a
 * partir dos vereditos. Não depende de o modelo lembrar de fazê-la, e não
 * pode ser maquiada: cada linha é um veredito gravado como evidência.
 */
export function simulationCorrectionTable(
  verdicts: ItemVerdict[],
  skills: string[],
  language: string | null,
): string {
  const head =
    language === "en"
      ? ["Question", "Result", "Diagnosis"]
      : language === "es"
        ? ["Pregunta", "Resultado", "Diagnóstico"]
        : ["Questão", "Resultado", "Diagnóstico"]
  const lines = [`| ${head.join(" | ")} |`, "|---|---|---|"]
  verdicts.forEach((v, i) => {
    const skill = v.skillIndex != null ? skills[v.skillIndex] : null
    const diag =
      v.verdict === "correct"
        ? `Dominado${skill ? ` — ${skill}` : ""}`
        : `${v.errorType ? ERROR_LABEL[v.errorType] : v.verdict === "partial" ? "parcial" : "erro"}${
            skill ? ` — ${skill}` : ""
          }`
    lines.push(`| ${i + 1} | ${RESULT_ICON[v.verdict]} | ${diag} |`)
  })
  return lines.join("\n")
}

/**
 * TERMINOLOGIA (23) e PRECISÃO SEM PEDANTISMO (24), decididas pelo servidor.
 *
 * Os termos vêm da ANÁLISE DO MATERIAL (não do modelo deste turno): são os
 * que a prova vai cobrar. A regra 24 também vale no avaliador (não penaliza
 * informalidade nem mistura PT/EN); aqui ela orienta a explicação.
 */
export function languageDirectives(vocabulary: string[]): string[] {
  const terms = [...new Set(vocabulary.map((v) => sanitizeLabel(v, 60)).filter(Boolean))].slice(0, 12)
  const out: string[] = []
  if (terms.length > 0) {
    out.push(
      `TERMINOLOGIA DO MATERIAL (princípio 23): use estes termos exatamente como o material usa — ${terms.join(", ")}. Se o termo está em inglês e o aluno fala português, explique em português e mantenha o termo original (ex.: "reactants são as substâncias do início da reação"): é o que vai aparecer na prova.`,
    )
  }
  out.push(
    "PRECISÃO SEM PEDANTISMO (princípio 24): corrija uma imprecisão do aluno só se ela o faria errar uma questão de prova. Diferença de palavra que não muda o conceito não se corrige — siga o fluxo.",
  )
  return out
}

/**
 * TEACH-BACK (princípio 16) no nível 3+ da escada.
 *
 * A diretiva existia, mas competia com a estrutura da mini-lesson e o modelo
 * a ignorava (cenário real, dez/2026: nível 3, exercício comum, nenhum pedido
 * de explicação). O servidor confere o FINAL do texto e, faltando, acrescenta
 * a exigência AO MESMO exercício — não cria uma segunda atividade.
 */
export function asksTeachBack(text: string): boolean {
  const tail = (text ?? "").slice(-600)
  return /(com (as )?suas (pr[óo]prias )?palavras|como se (estivesse|fosse) (me )?ensinar|ensinando (a )?(um|uma) colega|explique (para|a) (um|uma) colega|in your own words|as if (you were )?teaching|con tus (propias )?palabras|como si (le )?estuvieras ense[ñn]ando)/i.test(
    tail,
  )
}

const TEACH_BACK_ADD: Record<string, string> = {
  pt: "**Ao responder:** além do resultado, explique o porquê com suas palavras, como se estivesse ensinando um colega — é isso que mostra que você domina.",
  en: "**When you answer:** besides the result, explain why in your own words, as if you were teaching a classmate — that's what shows you've mastered it.",
  es: "**Al responder:** además del resultado, explica el porqué con tus palabras, como si le estuvieras enseñando a un compañero — eso muestra que lo dominas.",
}

export function teachBackAddendum(language: string | null): string {
  return TEACH_BACK_ADD[language && TEACH_BACK_ADD[language] ? language : "pt"]
}

/**
 * O texto do modelo ELOGIA uma resposta que o servidor julgou errada?
 *
 * Medido no livro real (dez/2026): a evidência gravou "incorrect" e o texto
 * abriu com "Você acertou o conceito da hipérbole!". As diretivas já dizem
 * "Errou"; o modelo contrariou. O texto vai em streaming e não pode ser
 * retirado, então o servidor confere no fim e corrige na mesma resposta —
 * o aluno não pode sair achando que acertou o que a prontidão conta como erro.
 * Só olha a ABERTURA: elogio no meio costuma ser sobre outra coisa.
 */
export function praisesWrongAnswer(
  text: string,
  verdicts: Array<{ verdict: "correct" | "partial" | "incorrect" }>,
): boolean {
  if (verdicts.length === 0 || verdicts.some((v) => v.verdict !== "incorrect")) return false
  const opening = text.replace(/^[\s*_#>]+/, "").slice(0, 120)
  return /^(?:(?:muito\s+bem|isso\s+(?:mesmo|a[ií])|exat[oa]|corret[oa]|perfeit[oa]|parab[eé]ns|[oó]tim[oa]|certo|certíssimo)(?=[\s!,.:]|$)|(?:voc[eê]\s+)?acertou|that'?s\s+(?:right|correct)|correct\b|exactly\b|well\s+done|great\s+job|(?:you\s+)?got\s+it|correcto|exacto|acertaste)/i.test(
    opening,
  )
}

const PRAISE_FIX: Record<string, string> = {
  pt: "**Uma correção minha:** a sua última resposta ainda não estava certa — por isso ela conta como ponto a reforçar, e a atividade abaixo é sobre isso.",
  en: "**A correction from me:** your last answer wasn't right yet — so it counts as something to reinforce, and the activity below is about that.",
  es: "**Una corrección mía:** tu última respuesta todavía no era correcta — por eso cuenta como algo a reforzar, y la actividad de abajo es sobre eso.",
}

function quoteSafe(t: string): string {
  return t.replace(/[«»\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120)
}
const foldLen = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().length

/**
 * Regra 6 (protocolo de correção) — a LOCALIZAÇÃO do erro sai do servidor.
 * O trecho veio do avaliador e foi conferido literalmente contra a resposta
 * do aluno; o servidor só o mostra. Uma questão só (simulado tem tabela
 * própria) e só quando o trecho é PARTE da resposta: apontar a resposta
 * inteira ("R$ 60") não localiza nada.
 */
export function errorLocationNote(verdicts: ItemVerdict[], answer: string, language: string | null): string | null {
  if (verdicts.length !== 1) return null
  const v = verdicts[0]
  if (v.verdict === "correct" || !v.wrongPart) return null
  const wp = quoteSafe(v.wrongPart)
  if (!wp || foldLen(wp) >= foldLen(answer) - 3) return null
  if (language === "en") return `**Where the mistake is:** in «${wp}» in your answer.`
  if (language === "es") return `**Dónde está el error:** en «${wp}» de tu respuesta.`
  return `**Onde está o erro:** no trecho «${wp}» da sua resposta.`
}

export function praiseCorrectionNote(language: string | null): string {
  return PRAISE_FIX[language && PRAISE_FIX[language] ? language : "pt"]
}

/**
 * Atividade de FALLBACK quando a resposta do modelo terminou sem próxima
 * ação (princípios 13 e 26). Recuperação ativa (15) + teach-back (16): não
 * depende de conteúdo novo, então não há como errar o assunto.
 */
// ─── RECUPERAÇÃO ATIVA (princípio 15) ─────────────────────────────────────
//
// Responder copiando a explicação que acabou de ser dada não demonstra
// recuperação — o aluno só transcreveu. O servidor detecta a cópia (n-gramas
// da resposta presentes na explicação anterior, fora dos trechos citados, que
// o aluno pode legitimamente repetir) e não registra evidência: pede a
// resposta com as palavras dele, sem voltar à explicação.

const foldWords = (t: string) =>
  t
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** Fração dos 4-gramas da resposta que estão na explicação anterior. */
export function copiedFraction(answer: string, explanation: string): number {
  // Trechos citados (bloco ou aspas) saem da explicação: repetir o trecho
  // do material na resposta é apontar evidência, não copiar a aula.
  const expl = explanation.replace(/^>.*$/gm, " ").replace(/[“"«][^”"»\n]{1,400}[”"»]/g, " ")
  const a = foldWords(answer)
  if (a.length < 12) return 0
  const e = foldWords(expl)
  const grams = new Set<string>()
  for (let i = 0; i + 4 <= e.length; i++) grams.add(e.slice(i, i + 4).join(" "))
  let hit = 0
  let total = 0
  for (let i = 0; i + 4 <= a.length; i++) {
    total++
    if (grams.has(a.slice(i, i + 4).join(" "))) hit++
  }
  return total === 0 ? 0 : hit / total
}

export const COPY_THRESHOLD = 0.6

export function copiesExplanation(answer: string, explanation: string): boolean {
  return copiedFraction(answer, explanation) >= COPY_THRESHOLD
}

export function retrievalRetry(language: string | null): string {
  if (language === "en")
    return "That answer repeats the explanation I gave almost word for word — it doesn't show yet whether you can do it on your own. Without scrolling up: answer again in your own words, and say *how you know*."
  if (language === "es")
    return "Esa respuesta repite casi palabra por palabra la explicación que te di — todavía no muestra si lo haces solo. Sin volver a leer arriba: responde de nuevo con tus palabras y di *cómo lo sabes*."
  return "Essa resposta repete quase palavra por palavra a explicação que eu dei — ainda não mostra se você consegue sozinho. Sem voltar à explicação acima: responda de novo com as suas palavras e diga *como você sabe*."
}

export function fallbackActivity(skill: string | null, language: string | null): string {
  // As habilidades são escritas como verbo ("reconhecer e justificar a
  // metáfora no texto"). "Explique **reconhecer…**" ficava agramatical —
  // medido na tela do aluno. "Como você faria para <habilidade>" funciona.
  if (language === "en") {
    const s = skill ? `how you would ${skill}` : "what we just covered"
    return `**Your turn:** without scrolling up, explain in your own words ${s}, as if you were teaching a classmate, and give one example of your own.`
  }
  if (language === "es") {
    const s = skill ? `cómo harías para ${skill}` : "lo que acabamos de ver"
    return `**Tu turno:** sin volver a leer arriba, explica con tus palabras ${s}, como si se lo enseñaras a un compañero, y da un ejemplo tuyo.`
  }
  const s = skill ? `como você faria para ${skill}` : "o que acabamos de ver"
  return `**Sua vez:** sem voltar à explicação acima, explique com suas palavras ${s}, como se estivesse ensinando um colega, e dê um exemplo seu.`
}

export function adminAck(
  language: string | null,
  applied: boolean,
  content: string,
  opts: { constitutionBlocked?: boolean } = {},
): string {
  // Administrador real, mas o pedido desligaria uma regra da constituição
  // (skill v1.8): não vira diretiva. A skill só muda por nova versão do
  // arquivo oficial (SHA conferido por teste), com autorização de Donati.
  if (opts.constitutionBlocked) {
    return language === "en"
      ? "Administrative feedback received, but it would switch off a rule of the Atenis pedagogical constitution (skill v1.8) — that can't be applied through the chat. Changing the official skill requires a new versioned file, authorized by Donati. Back to studying:"
      : "Feedback administrativo recebido, mas ele desligaria uma regra da constituição pedagógica do Atenis (skill v1.8) — isso não é aplicado pelo chat. Mudar a skill oficial exige uma nova versão do arquivo, com autorização de Donati. Voltando ao estudo:"
  }
  if (applied) {
    return language === "en"
      ? `Administrative feedback recorded for this conversation: “${content}”. Applying it from now on.`
      : `Feedback administrativo registrado para esta conversa: “${content}”. Passo a aplicar a partir de agora.`
  }
  return language === "en"
    ? "Thanks for the feedback — changes to how Atenis works are made by the Atenis team. Back to studying:"
    : "Obrigado pelo retorno — ajustes no funcionamento do Atenis são feitos pela equipe. Voltando ao estudo:"
}

export const SELF_CORRECTION_OVERTURNED = `## AUTOCORREÇÃO — o servidor reavaliou a resposta anterior
A resposta anterior do aluno estava CORRETA (ou melhor do que o tutor avaliou). O tutor errou a correção.
- Reconheça o erro de forma direta, em uma frase, sem se justificar e sem defender a correção anterior.
- O progresso do aluno JÁ foi recalculado pelo servidor; não penalize nada.
- Depois siga com a próxima atividade normalmente.`

/**
 * A avaliação ficou INCONCLUSIVA pela segunda vez (ou não houve pergunta de
 * esclarecimento): nenhuma evidência foi gravada e o tutor não pode afirmar
 * certo nem errado.
 */
export const INCONCLUSIVE_DIRECTIVE = `## AVALIAÇÃO INCONCLUSIVA — o servidor não conseguiu avaliar com segurança a resposta do aluno e NÃO registrou evidência
- Não diga que a resposta está certa nem que está errada.
- Mostre, de forma breve, o raciocínio completo da questão e o que uma resposta precisa deixar explícito.
- Termine com UMA questão nova e curta sobre o mesmo ponto.`

/** Contestação reavaliada sem conclusão segura: não sustenta a correção anterior. */
export function selfCorrectionInconclusive(clarification: string): string {
  return `## REAVALIAÇÃO INCONCLUSIVA — o servidor reavaliou a resposta contestada e NÃO conseguiu confirmar nem a correção anterior nem a do aluno
- Não defenda a correção anterior. Diga com honestidade que quer confirmar antes de registrar.
- Faça exatamente esta pergunta de esclarecimento ao aluno, e pare: "${clarification.replace(/"/g, "'")}"`
}

export const SELF_CORRECTION_UPHELD = `## REAVALIAÇÃO — o servidor reavaliou a resposta anterior e a correção se mantém
- Explique com precisão e respeito o que faltou ou estava errado, apontando o trecho exato da resposta dele.
- Reconheça o que estava certo nela.
- Termine com uma questão nova que teste exatamente essa lacuna.`

/**
 * Instrução para CORREÇÃO DE TEXTO pedida no chat.
 *
 * Não força diagnóstico de conteúdo antes (pedido do aluno é avaliar o
 * texto). Não inventa rubrica: só cita critério oficial quando o temos.
 */
export function textCorrectionInstruction(examPrep: string | null | undefined, text: string): string {
  const enem = examPrep === "enem" || /\benem\b/i.test(text)
  const ap = examPrep === "ap" || /\b(?:AP|college\s+board)\b/.test(text)
  const criteria = enem
    ? "Use as 5 competências oficiais da redação ENEM (domínio da norma; compreensão da proposta e repertório; seleção e organização de argumentos; mecanismos de coesão; proposta de intervenção respeitando os direitos humanos), cada uma de 0 a 200."
    : ap
      ? "Use os critérios gerais de escrita do AP (tese, evidência e comentário, sofisticação) sem inventar pontuação oficial de uma prova específica."
      : "Não há rubrica oficial informada: avalie com critérios gerais e diga isso explicitamente. Não invente rubrica oficial."
  return `**MODO: CORREÇÃO DE TEXTO.** O aluno pediu avaliação de um texto dele. NÃO faça diagnóstico de conteúdo antes.

${criteria}

**FAÇA:**
1. Pontos fortes — concretos, citando trechos curtos do texto dele.
2. Problemas localizados — cite o trecho, diga por que é problema e qual critério afeta.
3. Correção mínima sugerida para os 2 ou 3 problemas mais importantes (reescrita curta do trecho, não do texto inteiro).
4. Termine com UMA tarefa de reescrita concreta para ele fazer agora.

Para nota completa por competência, mencione que existe o corretor dedicado em "Correção" na barra lateral.`
}
