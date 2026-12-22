// lib/adaptive/evaluator-config.ts
//
// MODELOS CONFIGURADOS PELO SERVIDOR — geração pedagógica separada da
// avaliação acadêmica.
//
// - ATENIS_MAIN_MODEL: conversa, perguntas, mini-lições, explicações,
//   exercícios, continuidade. Rápido e barato. Padrão: gpt-4o-mini.
// - ATENIS_EVAL_MODEL: primeiro avaliador (perguntas objetivas: conta,
//   definição, química). Padrão: gpt-4o-mini.
// - ATENIS_EVAL_ESCALATION_MODEL: avaliador mais capaz — interpretação de
//   texto, figuras de linguagem, contestação, contradição detectada pelo
//   servidor. "off" desliga.
//
// CUSTO: o avaliador mais capaz é custo recorrente NOVO. Em produção
// (VERCEL_ENV=production) ele só liga com a variável definida explicitamente
// — ou seja, depois de aprovado. Em preview e desenvolvimento usa o padrão
// medido no conjunto de referência.
//
// Formato: "modelo" ou "modelo:esforço" (esforço de raciocínio para modelos
// que raciocinam: none | minimal | low | medium | high).

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high"

export interface ModelSpec {
  id: string
  reasoningEffort: ReasoningEffort | null
}

export const DEFAULT_MAIN_MODEL = "gpt-4o-mini"
export const DEFAULT_EVAL_MODEL = "gpt-4o-mini"
/** Escolhido pela medição no conjunto de referência (docs/SKILL_TRACEABILITY.md). */
export const DEFAULT_ESCALATION_MODEL = "gpt-5.4-mini:low"

const EFFORTS: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high"]
const ID_RE = /^[a-z0-9][a-z0-9.\-]{1,63}$/

export function parseModelSpec(raw: string): ModelSpec {
  const [idRaw, effortRaw] = raw.trim().split(":")
  const id = idRaw.trim().toLowerCase()
  if (!ID_RE.test(id)) throw new Error(`modelo inválido: ${raw}`)
  const effort = effortRaw?.trim().toLowerCase() as ReasoningEffort | undefined
  return { id, reasoningEffort: effort && EFFORTS.includes(effort) ? effort : null }
}

/** o-series e gpt-5+ raciocinam (mesma regra do @ai-sdk/openai). */
export function isReasoningModelId(id: string): boolean {
  if (/^o\d/.test(id)) return true
  const m = id.match(/^gpt-(\d+)/)
  return !!m && Number(m[1]) >= 5 && !id.includes("chat")
}

export function providerOptionsFor(spec: ModelSpec): Record<string, Record<string, string>> {
  if (!isReasoningModelId(spec.id)) return {}
  return { openai: { reasoningEffort: spec.reasoningEffort ?? "low" } }
}

export interface ModelConfig {
  main: ModelSpec
  evaluator: ModelSpec
  escalation: ModelSpec | null
  /** De onde veio o avaliador mais capaz — vai para o log e o relatório. */
  escalationSource: "env" | "default" | "off" | "production-awaiting-approval"
}

function specOr(raw: string | undefined, fallback: string): ModelSpec {
  try {
    return parseModelSpec(raw && raw.trim() ? raw : fallback)
  } catch {
    return parseModelSpec(fallback)
  }
}

export function modelConfig(env: Record<string, string | undefined> = process.env): ModelConfig {
  const main = specOr(env.ATENIS_MAIN_MODEL, DEFAULT_MAIN_MODEL)
  const evaluator = specOr(env.ATENIS_EVAL_MODEL, DEFAULT_EVAL_MODEL)
  const raw = env.ATENIS_EVAL_ESCALATION_MODEL?.trim()
  if (raw) {
    if (raw.toLowerCase() === "off") return { main, evaluator, escalation: null, escalationSource: "off" }
    try {
      return { main, evaluator, escalation: parseModelSpec(raw), escalationSource: "env" }
    } catch {
      return { main, evaluator, escalation: null, escalationSource: "off" }
    }
  }
  if (env.VERCEL_ENV === "production") {
    return { main, evaluator, escalation: null, escalationSource: "production-awaiting-approval" }
  }
  return { main, evaluator, escalation: parseModelSpec(DEFAULT_ESCALATION_MODEL), escalationSource: "default" }
}
