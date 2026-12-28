// lib/skill/mission.ts
//
// MISSÃO ATIVA — adaptação nativa da regra 30 (INTERACTIVE UI PROTOCOL) e da
// passagem 2 da regra 31 da skill oficial v1.8.
//
// No ChatGPT, a skill pede um componente interativo cujo botão "Enviar"
// carrega um payload auto-contido (missão, item, resposta, pontuação
// acumulada). No Atenis Web o ESTADO mora no servidor (thread-state,
// evidências, prontidão) — então o "payload" que importa é a IDENTIDADE da
// missão: o cartão envia `{ id, resposta }`, e o servidor só avalia se o id
// é o da missão PENDENTE agora. Resposta a uma missão antiga (aba velha,
// duplo clique, cartão residual) nunca vira evidência. Pontuação e
// prontidão nunca viajam no payload: são recalculadas pelo servidor.
//
// Módulo PURO.

import { createHash } from "node:crypto"
import type { PendingQuestion } from "@/lib/adaptive/thread-state"

export type MissionKind = "resposta" | "leitura" | "escrita"

/** O que o cliente recebe. Nada de gabarito, resposta anterior ou metadado interno. */
export interface Mission {
  id: string
  seq: number
  title: string
  kind: MissionKind
  /** A pergunta, em texto, no topo do cartão. */
  question: string
  /** Trecho, símbolo, termo ou expressão em destaque (quando houver). */
  item: string | null
  instruction: string
  inputLabel: string
  placeholder: string
}

/** Id estável: número da missão + impressão da pergunta (troca de pergunta ⇒ id novo). */
export function missionIdFor(seq: number, question: string): string {
  const h = createHash("sha256").update(question).digest("hex").slice(0, 8)
  return `${seq}.${h}`
}

/**
 * Atribui o id da missão ao pendente que vai ser gravado. Mesma pergunta que
 * a anterior ⇒ mesma missão (repetição não cria missão nova); pergunta nova
 * ⇒ número seguinte. Pendente vazio ⇒ nenhuma missão ativa.
 */
export function assignMission(
  previous: Pick<PendingQuestion, "question" | "missionId"> | null,
  next: PendingQuestion | null,
  seq: number,
): { pending: PendingQuestion | null; seq: number } {
  if (!next || !next.question.trim()) return { pending: next, seq }
  if (previous?.missionId && previous.question === next.question)
    return { pending: { ...next, missionId: previous.missionId }, seq }
  const n = seq + 1
  return { pending: { ...next, missionId: missionIdFor(n, next.question) }, seq: n }
}

/** Pede escrita/traçado à mão (lousa)? */
export function needsWritingBoard(question: string): boolean {
  return /\b(desenhe|desenha|esboce|esboça|trace|tra[çc]a|escreva [àa] m[ãa]o|escreva o (caractere|ideograma|kanji|kana|s[íi]mbolo)|represente graficamente|fa[çc]a o gr[áa]fico|monte a estrutura de lewis|draw|sketch|write the (character|kanji|symbol) by hand)\b/i.test(
    question,
  )
}

/** Item em destaque: o trecho citado (bloco ">"), ou a expressão após "Resolva:"/"Calcule:". */
export function missionItem(question: string): string | null {
  return missionExcerpt(question) ?? missionExpression(question)
}

/** Trecho citado em bloco ">" — o que torna a missão de LEITURA. */
export function missionExcerpt(question: string): string | null {
  const block = question
    .split("\n")
    .filter((l) => /^\s*>/.test(l))
    .map((l) => l.replace(/^\s*>\s?/, "").trim())
    .filter(Boolean)
    .join(" ")
  return block ? block.slice(0, 400) : null
}

/**
 * Expressão depois de "Resolva:"/"Calcule:", até o fim da FRASE — medido na
 * tela: "Resolva: 3x + 5 = 20. Quanto vale x?" destacava "3x + 5 = 20.
 * Quanto vale x". Ponto seguido de espaço encerra; "2.5" não.
 */
export function missionExpression(question: string): string | null {
  const expr = question.match(
    /\b(?:resolva|calcule|simplifique|fatore|derive|solve|simplify|evaluate)\s*:\s*\$?([^\n?$]{1,80}?)\$?\s*(?=[.;:]\s|[.;]?$|\?|\n|\$)/i,
  )
  return expr ? expr[1].trim().replace(/[.,;]$/, "") || null : null
}

/** A pergunta propriamente dita: a última linha que termina em "?" (sem markdown), senão o fim do texto. */
export function missionQuestionLine(question: string): string {
  const clean = (l: string) => l.replace(/^\s*>\s?/, "").replace(/[*_`#]/g, "").trim()
  const lines = question.split("\n").map(clean).filter(Boolean)
  const asks = lines.filter((l) => /\?\s*$/.test(l) && !/^>/.test(l))
  const q = asks[asks.length - 1] ?? lines[lines.length - 1] ?? ""
  // O rótulo da atividade ("Sua vez, sem voltar à explicação:") é do texto
  // corrido; o cartão tem cabeçalho e instrução próprios — sem resíduo.
  const unlabeled = q.replace(/^(?:sua vez|your turn|tu turno)\b[^:]{0,45}:\s*/i, "")
  return (unlabeled || q).slice(0, 400)
}

const isQuoteBlock = (p: string) => p.split("\n").every((l) => /^\s*>/.test(l))
const cleanText = (p: string) =>
  p
    .split("\n")
    .map((l) => l.replace(/^\s*>\s?/, "").replace(/[*_`#]/g, "").trim())
    .join(" ")

/**
 * O trecho da resposta que É a atividade: o parágrafo da pergunta e o bloco
 * citado colado nele (antes ou depois). No texto livre o pendente é o FIM da
 * resposta inteira — aula incluída. Medido: sem este recorte, a citação do
 * livro usada NA EXPLICAÇÃO virava o item da missão, o "Resolva:" do exemplo
 * resolvido virava a expressão e um "desenhe mentalmente" da aula virava
 * lousa.
 */
export function activitySegment(text: string): string {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  if (paras.length === 0) return ""
  const q = missionQuestionLine(text).slice(0, 60)
  let qi = paras.length - 1
  for (let i = paras.length - 1; i >= 0; i--) {
    if (!isQuoteBlock(paras[i]) && cleanText(paras[i]).includes(q)) {
      qi = i
      break
    }
  }
  let start = qi
  let end = qi
  if (qi - 1 >= 0 && isQuoteBlock(paras[qi - 1])) start = qi - 1
  if (qi + 1 < paras.length && isQuoteBlock(paras[qi + 1])) end = qi + 1
  return paras.slice(start, end + 1).join("\n\n")
}

const LABELS = {
  pt: {
    diagnostic: "Diagnóstico",
    exercise: "Exercício",
    simulation: "Simulado",
    scope: "Recorte da prova",
    reading: "Leitura",
    writing: "Escrita",
    instruction: "Responda de memória, sem voltar à explicação.",
    writingInstruction: "Desenhe na lousa abaixo, de memória.",
    input: "Sua resposta",
    placeholder: "Digite aqui...",
  },
  en: {
    diagnostic: "Diagnostic",
    exercise: "Exercise",
    simulation: "Practice test",
    scope: "Test scope",
    reading: "Reading",
    writing: "Writing",
    instruction: "Answer from memory, without scrolling back.",
    writingInstruction: "Draw on the board below, from memory.",
    input: "Your answer",
    placeholder: "Type here...",
  },
  es: {
    diagnostic: "Diagnóstico",
    exercise: "Ejercicio",
    simulation: "Simulacro",
    scope: "Alcance de la prueba",
    reading: "Lectura",
    writing: "Escritura",
    instruction: "Responde de memoria, sin volver a la explicación.",
    writingInstruction: "Dibuja en la pizarra, de memoria.",
    input: "Tu respuesta",
    placeholder: "Escribe aquí...",
  },
} as const

/** Missão exibível a partir do pendente do servidor. null se não há missão ativa. */
export function missionFromPending(pending: PendingQuestion | null, language: string | null): Mission | null {
  if (!pending || !pending.missionId || !pending.question.trim()) return null
  const L = LABELS[language === "en" || language === "es" ? language : "pt"]
  const seq = Number(pending.missionId.split(".")[0]) || 0
  // Tudo que vai para o cartão sai do recorte da ATIVIDADE, não da aula.
  const seg = activitySegment(pending.question)
  const writing = needsWritingBoard(seg)
  const item = missionItem(seg)
  // LEITURA só quando há trecho citado; expressão de conta é exercício.
  const kind: MissionKind = writing
    ? "escrita"
    : missionExcerpt(seg) && pending.kind !== "simulation"
      ? "leitura"
      : "resposta"
  const base =
    pending.kind === "diagnostic"
      ? L.diagnostic
      : pending.kind === "simulation"
        ? L.simulation
        : pending.kind === "scope"
          ? L.scope
          : L.exercise
  const topic = pending.skill ? ` — ${pending.skill.slice(0, 60)}` : ""
  return {
    id: pending.missionId,
    seq,
    title: `Missão ${seq} — ${writing ? L.writing : kind === "leitura" ? L.reading : base}${topic}`,
    kind,
    question: missionQuestionLine(pending.question),
    item: pending.kind === "simulation" ? null : item,
    instruction: writing ? L.writingInstruction : L.instruction,
    inputLabel: L.input,
    placeholder: L.placeholder,
  }
}

export type MissionCheck = "ok" | "no_mission_claimed" | "stale" | "no_active_mission"

/**
 * Passagem 2 da regra 31, do lado do recebimento: a resposta enviada pelo
 * cartão pertence à missão ATUAL? Texto livre (sem id) segue o fluxo normal.
 */
export function checkMissionSubmission(
  claimedId: string | null | undefined,
  pending: Pick<PendingQuestion, "missionId"> | null,
): MissionCheck {
  if (!claimedId) return "no_mission_claimed"
  if (!pending?.missionId) return "no_active_mission"
  return claimedId === pending.missionId ? "ok" : "stale"
}

const STALE: Record<"pt" | "en" | "es", string> = {
  pt: "Essa resposta era de uma missão que já foi encerrada — não registrei nada com ela. A missão atual é esta:",
  en: "That answer was for a mission that's already closed — I didn't record anything from it. The current mission is:",
  es: "Esa respuesta era de una misión que ya terminó — no registré nada. La misión actual es:",
}
export function staleMissionNote(language: string | null): string {
  return STALE[language === "en" || language === "es" ? language : "pt"]
}

// ─── Lousa: traços serializados ────────────────────────────────────────────

export interface StrokePayload {
  /** Traços como listas de [x, y] normalizados em 0..1. */
  strokes: Array<Array<[number, number]>>
  width: number
  height: number
}

/** Valida e limita o que veio do cliente (nunca confiar no tamanho). */
export function sanitizeStrokes(raw: unknown): StrokePayload | null {
  if (!raw || typeof raw !== "object") return null
  const r = raw as { strokes?: unknown; width?: unknown; height?: unknown }
  if (!Array.isArray(r.strokes)) return null
  const strokes: Array<Array<[number, number]>> = []
  for (const s of r.strokes.slice(0, 200)) {
    if (!Array.isArray(s)) continue
    const pts: Array<[number, number]> = []
    for (const p of s.slice(0, 2000)) {
      if (!Array.isArray(p) || p.length < 2) continue
      const x = Number(p[0])
      const y = Number(p[1])
      if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1) pts.push([x, y])
    }
    if (pts.length > 0) strokes.push(pts)
  }
  if (strokes.length === 0) return null
  const width = Math.min(4096, Math.max(1, Number(r.width) || 1))
  const height = Math.min(4096, Math.max(1, Number(r.height) || 1))
  return { strokes, width, height }
}

/** Só PNG em data URL, com teto de tamanho. */
export function sanitizeDrawingPng(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(raw)) return null
  if (raw.length > 1_500_000) return null
  return raw
}
