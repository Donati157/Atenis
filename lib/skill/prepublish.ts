// lib/skill/prepublish.ts
//
// VERIFICAÇÃO EM DUAS PASSAGENS ANTES DE PUBLICAR — regra 31 da skill
// oficial v1.8, adaptada ao Atenis Web.
//
// Na skill (ChatGPT), as duas passagens são uma revisão que o PRÓPRIO modelo
// faz antes de responder. Aqui elas são feitas pelo SERVIDOR, sobre o que
// vai ser publicado — o modelo não é confiável para conferir a si mesmo:
//
// PASSAGEM 1 — rigor pedagógico e estado acumulado
//  a) Gabarito: o item anterior é julgado contra um gabarito resolvido SEM
//     ver a resposta do aluno (lib/adaptive/answer-eval.ts › solveReference)
//     e, havendo contradição, pelo avaliador mais capaz — ver evaluator.ts.
//  b) Aritmética: prontidão e pontuação são calculadas pelo servidor
//     (knowledge-state.ts). Qualquer porcentagem de prontidão escrita pelo
//     modelo que divirja do valor do servidor é SUBSTITUÍDA no streaming;
//     sem prontidão calculada, o número vira "ainda não calculada".
//  c) Auditorias preservadas: `checkAuditPreservation` compara o estado
//     anterior com o que vai ser gravado (habilidades com evidência não
//     mudam de índice, escada de dificuldade não perde habilidade, diretivas
//     do admin não somem, contador de missões não volta) e REPARA.
//
// PASSAGEM 2 — integridade do componente interativo
//  a) Exatamente UMA missão ativa: o pendente do servidor é um objeto só, e
//     o cartão é montado dele (lib/skill/mission.ts), nunca do texto.
//  b) Id/item da missão pertencem à missão ATUAL: `assignMission` +
//     `checkMissionSubmission` (resposta a missão antiga é recusada).
//  c) Nada de botão falso: linhas que imitam controles em Markdown
//     ("[Enviar resposta]", "Sua resposta: ______") são removidas — a
//     interface tem o controle real.
//
// Módulo PURO.

import type { ThreadState } from "@/lib/adaptive/thread-state"

// ─── 2c. botões/campos falsos em Markdown ─────────────────────────────────

const UI_WORDS = /(enviar|envie|send|submit|responder|digite|clique|click|bot[ãa]o|button|campo|input|lousa|desfazer|limpar|undo|clear)/i

/** A linha inteira imita um controle de interface? */
export function isFakeControlLine(line: string): boolean {
  const t = line.trim()
  if (!t) return false
  // [Enviar resposta]  [ Desfazer ] [ Limpar ]   (sem link de verdade)
  if (/^(\[[^\]\n]{1,40}\](?!\()\s*){1,4}$/.test(t) && UI_WORDS.test(t)) return true
  // 🔘 Enviar resposta · ▶️ Enviar · ➡️ Clique em enviar
  if (/^[🔘▶️➡️⏎⬆️📤✅]+\s*\**\s*(enviar|send|submit|responder|clique)/iu.test(t)) return true
  // Sua resposta: ______   |  Resposta: [__________]
  if (/^(\*\*)?(sua resposta|resposta|your answer|tu respuesta)(\*\*)?\s*:?\s*(\[\s*)?_{3,}(\s*\])?\s*$/i.test(t)) return true
  // [Digite aqui...]
  if (/^\[\s*(digite aqui|type here|escribe aqu[íi])[^\]]*\]$/i.test(t)) return true
  return false
}

const FAKE_LEADS = ["sua resposta", "resposta", "your answer", "tu respuesta", "digite aqui"]

/** O começo de linha ainda pode virar um controle falso? */
export function mayBecomeFakeControl(lineSoFar: string): boolean {
  const t = lineSoFar.replace(/^\s+/, "").toLowerCase()
  if (t === "" || /^\*{1,2}$/.test(t)) return true
  if (/^[\[🔘▶➡📤⏎⬆]/u.test(t)) return true
  const body = t.replace(/^\*\*/, "")
  return FAKE_LEADS.some((k) => k.startsWith(body) || body.startsWith(k))
}

// ─── 1b. prontidão escrita pelo modelo ────────────────────────────────────

const READINESS_KW = /(prontid[ãa]o|readiness|preparaci[óo]n|pronto para a prova)/i
const PCT = /(\d{1,3}(?:[.,]\d+)?)\s?%/g
const UNSUPPORTED_READINESS = "ainda não calculada (faltam respostas avaliadas)"

/** Corrige (ou remove) porcentagens de prontidão numa linha completa. */
export function fixReadinessLine(line: string, serverReadiness: number | null): { line: string; changed: boolean } {
  if (!READINESS_KW.test(line) || !PCT.test(line)) return { line, changed: false }
  PCT.lastIndex = 0
  if (serverReadiness == null) {
    // Sem evidência o servidor não tem prontidão: o número é inventado. Não
    // dá para cortar a linha inteira no streaming (o começo — "Sua
    // prontidão: " — já saiu); o número é trocado pela verdade.
    return { line: line.replace(PCT, UNSUPPORTED_READINESS), changed: true }
  }
  let changed = false
  const out = line.replace(PCT, (m, num: string) => {
    const v = Number(num.replace(",", "."))
    if (Math.round(v) === serverReadiness) return m
    changed = true
    return `${serverReadiness}%`
  })
  return { line: out, changed }
}

// ─── guarda de streaming ──────────────────────────────────────────────────

export interface PrePublishDecision {
  kind: "fake_control_removed" | "readiness_fixed" | "readiness_unsupported"
  line: string
}

/**
 * Filtro de streaming (passagens 1b e 2c). Segura só o necessário: a linha
 * que começa como controle falso, e o trecho a partir de um número que pode
 * ser uma porcentagem. O resto sai na hora — não atrasa o primeiro token.
 */
export class PrePublishGuard {
  private lineOut = "" // parte da linha atual já publicada
  private held = "" // parte da linha atual retida
  readonly decisions: PrePublishDecision[] = []
  constructor(private readonly serverReadiness: number | null) {}

  push(delta: string): string {
    let out = ""
    for (const ch of delta) {
      if (ch === "\n") {
        out += this.finishLine() + "\n"
        continue
      }
      this.held += ch
      out += this.release()
    }
    return out
  }

  flush(): string {
    return this.finishLine()
  }

  private finishLine(): string {
    const full = this.lineOut + this.held
    let piece = this.held
    if (this.lineOut === "" && isFakeControlLine(full)) {
      this.decisions.push({ kind: "fake_control_removed", line: full.slice(0, 120) })
      piece = ""
    } else if (/%/.test(this.held)) {
      // Corrige só o trecho retido (o prefixo já saiu e não tem o número).
      const fixedFull = fixReadinessLine(full, this.serverReadiness)
      if (fixedFull.changed) {
        this.decisions.push({
          kind: this.serverReadiness == null ? "readiness_unsupported" : "readiness_fixed",
          line: full.slice(0, 120),
        })
        piece = fixedFull.line.slice(this.lineOut.length)
      }
    }
    this.lineOut = ""
    this.held = ""
    return piece
  }

  private release(): string {
    const line = this.lineOut + this.held
    // Linha que pode VIR A SER um controle falso: segura enquanto o começo
    // da linha ainda for compatível — chega caractere a caractere, e o "S"
    // de "Sua resposta: ____" não pode sair antes de a linha ser conhecida.
    if (this.lineOut === "" && mayBecomeFakeControl(line) && this.held.length < 300) return ""
    // Porcentagem numa linha que fala de prontidão: segura até o fim da linha.
    if (/%/.test(this.held) && this.held.length < 400) return ""
    // Segura o número no fim (pode virar "72%").
    const m = this.held.match(/\d[\d.,\s]*$/)
    const keep = m ? m[0] : ""
    const go = this.held.slice(0, this.held.length - keep.length)
    this.held = keep
    this.lineOut += go
    return go
  }
}

/** Versão para texto completo (corpos montados pelo servidor a partir do modelo). */
export function prePublishText(text: string, serverReadiness: number | null): { text: string; decisions: PrePublishDecision[] } {
  const g = new PrePublishGuard(serverReadiness)
  const out = g.push(text) + g.flush()
  return { text: out, decisions: g.decisions }
}

// ─── 1c. auditorias preservadas ───────────────────────────────────────────

export interface AuditViolation {
  field: "skills" | "difficulty" | "directives" | "missionSeq"
  detail: string
}

/**
 * Compara o estado anterior com o que vai ser gravado e devolve o estado
 * REPARADO + as violações encontradas. Regras:
 * - com evidência registrada (há escada de dificuldade), o nome de cada
 *   habilidade no seu índice é imutável — o índice é o identificador estável;
 * - a escada não perde habilidade;
 * - diretivas do admin não somem (só a janela das 5 últimas desliza);
 * - o contador de missões nunca volta.
 */
export function checkAuditPreservation(
  prev: ThreadState,
  next: ThreadState,
): { state: ThreadState; violations: AuditViolation[] } {
  const violations: AuditViolation[] = []
  let state = next
  const hasEvidence = Object.keys(prev.difficulty ?? {}).length > 0
  if (hasEvidence && prev.skills.length > 0) {
    const moved = prev.skills.findIndex((s, i) => next.skills[i] !== s)
    if (moved >= 0) {
      violations.push({ field: "skills", detail: `índice ${moved}: "${prev.skills[moved]}" → "${next.skills[moved] ?? "(removida)"}"` })
      state = { ...state, skills: [...prev.skills, ...next.skills.filter((s) => !prev.skills.includes(s))].slice(0, 12) }
    }
  }
  const lost = Object.keys(prev.difficulty ?? {}).filter((k) => !(k in (next.difficulty ?? {})))
  if (lost.length > 0) {
    violations.push({ field: "difficulty", detail: `perdeu ${lost.join(",")}` })
    state = { ...state, difficulty: { ...prev.difficulty, ...next.difficulty }, streak: { ...prev.streak, ...next.streak } }
  }
  const prevDir = prev.directives ?? []
  const nextDir = next.directives ?? []
  const keptWindow = prevDir.slice(-Math.max(0, 5 - Math.max(0, nextDir.length - prevDir.length)))
  if (keptWindow.some((d) => !nextDir.includes(d))) {
    violations.push({ field: "directives", detail: "diretiva do admin sumiu" })
    state = { ...state, directives: [...new Set([...keptWindow, ...nextDir])].slice(-5) }
  }
  if ((next.missionSeq ?? 0) < (prev.missionSeq ?? 0)) {
    violations.push({ field: "missionSeq", detail: `${prev.missionSeq} → ${next.missionSeq}` })
    state = { ...state, missionSeq: prev.missionSeq }
  }
  return { state, violations }
}
