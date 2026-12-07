// lib/adaptive/skills.ts
//
// HABILIDADES CANÔNICAS de um objetivo — o identificador estável do mastery.
//
// Princípio 22 (mastery map) e a exigência de "identificadores estáveis": toda
// evidência precisa cair na MESMA habilidade quando mede a mesma coisa. Antes,
// cada turno escrevia o nome da habilidade em texto livre ("identificar
// metáfora", "reconhecer metáforas", "identificar met\u0016fora") e cada
// variação virava um tópico separado. A evidência nunca somava.
//
// Agora a lista é decidida UMA vez por conversa e congelada no estado:
//   • com material → as habilidades que a análise do material extraiu
//     (princípio 1: o material define o universo);
//   • sem material → derivadas do objetivo, uma única vez.
// Depois disso, todo mundo — diagnóstico, avaliador, alvo de ensino — escolhe
// um ÍNDICE desta lista.

import { generateObject } from "ai"
import { z } from "zod"
import type { LanguageModel } from "ai"
import { sanitizeLabel } from "@/lib/adaptive/thread-state"

const MAX_SKILLS = 8

const objectiveSkillsSchema = z.object({
  skills: z.array(z.string().max(120)).max(MAX_SKILLS).default([]),
})

/** Normaliza e deduplica, preservando a ordem. */
export function canonicalize(raw: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    const s = sanitizeLabel(r, 120)
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= MAX_SKILLS) break
  }
  return out
}

/**
 * Deriva habilidades do objetivo quando NÃO há material. Uma vez por
 * conversa. Falha vira `[]` — o motor continua funcionando com o objetivo
 * como habilidade única.
 */
export async function deriveObjectiveSkills(args: {
  model: LanguageModel
  objective: string
  gradeLabel: string
}): Promise<string[]> {
  try {
    const { object } = await generateObject({
      model: args.model,
      schema: objectiveSkillsSchema,
      system: `Liste de 3 a 6 HABILIDADES que um aluno do ${args.gradeLabel} precisa DEMONSTRAR para dominar: "${args.objective}".

Habilidade = o que o aluno precisa saber FAZER (ex: "identificar o vértice de uma parábola", "interpretar o sinal do discriminante"), não o nome do conteúdo.
Curtas, em minúsculas, sem numeração, da mais básica para a mais integrada.
Não invente conteúdo fora do objetivo.`,
      prompt: "Liste as habilidades.",
    })
    return canonicalize(object.skills)
  } catch {
    return []
  }
}

/**
 * A lista canônica desta conversa.
 *
 * Uma vez definida, NÃO muda — exceto quando chega material e a lista atual
 * foi derivada só do objetivo: aí o material assume (princípio 1).
 */
export function resolveSkills(args: {
  current: string[]
  materialSkills: string[] | null
  currentFromMaterial: boolean
}): { skills: string[]; changed: boolean } {
  const material = args.materialSkills ? canonicalize(args.materialSkills) : []
  if (material.length > 0 && (!args.currentFromMaterial || args.current.length === 0)) {
    const changed = material.join("|") !== args.current.join("|")
    return { skills: material, changed }
  }
  return { skills: args.current, changed: false }
}

// ── RESPOSTA À PERGUNTA DE RECORTE ──────────────────────────────────────

const scopeFocusSchema = z.object({
  /** Índices, na lista HABILIDADES, do que o aluno disse que cai — em ordem. */
  focus: z.array(z.number().int().min(0)).max(12).default([]),
  /** Conceitos que o aluno citou e que NÃO estão na lista, como habilidade curta. */
  add: z.array(z.string().max(120)).max(4).default([]),
})

/**
 * Transforma a resposta à pergunta de RECORTE em foco.
 *
 * Medido no material real: o tutor perguntava "quais figuras caem na prova?",
 * o aluno respondia "comparação, metáfora, personificação e hipérbole" — e o
 * diagnóstico seguinte perguntava sobre paradoxo. Perguntar e ignorar a
 * resposta é pior do que não perguntar.
 *
 * A resposta não é evidência (não mede conhecimento). Ela REORDENA as
 * habilidades canônicas (o que cai vem primeiro, e o diagnóstico cobre na
 * ordem) e COMPLETA a lista com o que o aluno citou e o material não listou —
 * quem sabe o que cai na prova é ele.
 *
 * O modelo escolhe ÍNDICES, não reescreve a lista: os identificadores das
 * habilidades existentes não mudam.
 */
export async function applyScopeAnswer(args: {
  model: LanguageModel
  answer: string
  skills: string[]
  concepts: string[]
}): Promise<string[]> {
  if (args.skills.length === 0) return args.skills
  try {
    const { object } = await generateObject({
      model: args.model,
      schema: scopeFocusSchema,
      system: `Um aluno respondeu o que cai na prova dele. Mapeie a resposta para a lista de habilidades.

HABILIDADES (escolha ÍNDICES em "focus", na ordem em que o aluno citou):
${args.skills.map((s, i) => `[${i}] ${s}`).join("\n")}

Conceitos que o material cobre: ${args.concepts.join(", ") || "(não informado)"}

RESPOSTA DO ALUNO: "${args.answer.slice(0, 400)}"

Regras:
- Sinônimos contam (ex.: "comparação" = "símile").
- Em "add", só conceitos que o aluno citou e que nenhuma habilidade da lista cobre, no formato da lista (ex.: "reconhecer e justificar a hipérbole no texto").
- Se o aluno disse "tudo", "não sei" ou não citou nada específico: focus = [] e add = [].`,
      prompt: "Mapeie.",
    })
    const valid = [...new Set(object.focus.filter((i) => i >= 0 && i < args.skills.length))]
    const added = canonicalize(object.add).filter((a) => !args.skills.includes(a))
    const rest = args.skills.filter((_, i) => !valid.includes(i))
    return canonicalize([...valid.map((i) => args.skills[i]), ...added, ...rest])
  } catch {
    return args.skills
  }
}
