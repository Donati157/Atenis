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
})

export type AnswerItem = z.infer<typeof answerItemSchema>
export type AnswerVerdict = z.infer<typeof answerVerdictSchema>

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

/** A pergunta mostra algum trecho (bloco "> " ou citação longa entre aspas)? */
export function quotesSomething(question: string): boolean {
  return /^>\s*\S/m.test(question) || /["“«][^"”»]{20,}["”»]/.test(question)
}

const RULES = `Antes de julgar: em "solution", resolva VOCÊ MESMO o que estava pedido (conta, identificação, interpretação), em poucas linhas e conferindo os cálculos; em "finalAnswer", só a resposta final dela. Em cada item, escreva em "comparison" o que o aluno disse frente à sua solução — e só então o veredito. Resultado igual ao da sua solução, com raciocínio coerente, é correct. Não exija um MÉTODO que a pergunta não pediu: outro caminho correto (ex.: achar o preço de uma unidade em vez de montar a regra de três) é correct, não partial.

Regras de julgamento:
- Avalie o RACIOCÍNIO demonstrado, não a forma. Resposta semanticamente equivalente ao esperado é CORRECT, mesmo com outras palavras.
- NÃO penalize linguagem informal, mistura de português e inglês, gírias ou pequenos erros de escrita que não alteram o conceito.
- "partial" = acertou o essencial mas faltou parte (ex.: identificou e não justificou quando a justificativa era pedida).
- "incorrect" = errou o essencial.
- errorType (só quando não for correct): CONCEPTUAL (não entendeu o conceito), CALCULATION (conta/álgebra), READING (leu errado o enunciado), VOCABULARY (travou no termo), DISTRACTION (sabia e escorregou), INCOMPLETE (começou certo e parou).
- TENTATIVA ERRADA É RESPOSTA. Se o aluno tentou responder — mesmo nomeando o conceito errado, mesmo vago, mesmo com justificativa que não serve para ESTE caso — kind = "answered" e verdict = "incorrect". Exemplo: o aluno nomeia um recurso que NÃO está no trecho, com uma justificativa genérica → answered, incorrect (ele tentou; errou). Mas confira SEMPRE contra o trecho: se o que ele nomeou de fato está lá, a resposta está certa, mesmo que você esperasse outro recurso. Resposta errada é justamente a evidência que mostra a lacuna: descartá-la deixaria o aluno sem correção.
- Questão deixada em branco ou com "não sei" (num simulado, por exemplo): verdict "incorrect" e errorType null — não houve tentativa, então não há tipo de erro para diagnosticar. Nunca invente um tipo de erro (como CALCULATION) para quem não tentou.
- Uma resposta só "sim"/"não" é "answered" APENAS se a pergunta for de sim/não.
- "not_an_answer" SOMENTE quando o aluno claramente NÃO tentou responder: mudou de assunto, pediu outra coisa ("me dá um simulado"), fez uma pergunta ao tutor, ou só disse "ok"/"entendi"/"vamos". Na dúvida entre tentativa errada e não-resposta, é tentativa errada.`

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
        : `\n\nA pergunta NÃO cita trecho do material: é aberta (o que o aluno sabe, uma definição, um exemplo dele, um efeito). Julgue se o que ele disse está CORRETO sobre o conceito — uma definição certa, mesmo simples, é correct; certa mas incompleta é partial. Não exija identificar nada num texto que a pergunta não mostrou.`
  const contest = args.contest
    ? `\n\nREAVALIAÇÃO: o aluno CONTESTA a correção anterior (veredito anterior: ${args.contest.previous}).
Argumento dele: "${args.contest.argument.slice(0, 600)}"
Reavalie a RESPOSTA ORIGINAL com rigor e honestidade. Se ela estava correta — inclusive com palavras diferentes —, o veredito é correct: o tutor errou e isso é normal. Não mantenha a correção anterior só para defendê-la. Mas também não mude o veredito só porque o aluno insistiu: julgue a resposta.`
    : ""

  const attempt = async () => {
    const { object } = await generateObject({
      model: args.model,
      schema: answerVerdictSchema,
      system: `Você julga a resposta de um aluno. Você NÃO ensina, NÃO explica e NÃO corrige — apenas classifica.

O QUE ESTAVA PEDIDO AO ALUNO:
${args.question.slice(-4000)}

RESPOSTA DO ALUNO:
${args.answer.slice(0, 2000)}${skillList}${material}${contest}

${RULES}
- Se o pedido tinha VÁRIAS questões numeradas (simulado), devolva UM item por questão que o aluno respondeu, na ordem.`,
      prompt: "Classifique conforme as regras.",
    })
    // Índice fora da lista vira null — nunca um tópico inventado.
    return reconcileNumeric(
      {
        ...object,
        items: object.items.map((it) => ({
          ...it,
          skillIndex:
            it.skillIndex != null && it.skillIndex >= 0 && it.skillIndex < skills.length
              ? it.skillIndex
              : (args.expectedSkillIndex ?? null),
        })),
      },
      args.answer,
    )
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
