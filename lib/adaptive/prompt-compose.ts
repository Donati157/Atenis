// lib/adaptive/prompt-compose.ts
//
// Monta o system prompt POR FASE.
//
// POR QUE EXISTE
// A versão anterior empilhava BASE_SYSTEM + VOICE + MÉTODO completo em todo
// request: ~53 mil caracteres (~13,4k tokens), independentemente do que a
// resposta precisava fazer. Mandar instrução de SIMULADO durante o
// DIAGNÓSTICO não é só desperdício — é ruído que compete com o contrato da
// fase atual, e foi parte do motivo de o modelo desobedecer.
//
// Aqui o prompt é:
//   CORE (pequeno, sempre)
//   + VOZ (sempre)
//   + SÉRIE (sempre)
//   + REGRAS DE FONTE (só quando há material)
//   + ESTADO DO ALUNO (só quando há evidência)
//   + INSTRUÇÕES DA FASE ATUAL (só a fase atual)
//   + IDIOMA (última)
//
// As regras duras do produto continuam todas aqui — o que saiu foi
// redundância, exemplos longos e instruções de fases que não estão rodando.
//
// Módulo PURO.

import type { PhaseDecision } from "@/lib/adaptive/pedagogical-phase"
import { phaseInstructionPrompt } from "@/lib/adaptive/pedagogical-phase"
import { knowledgeStatePrompt, type KnowledgeSummary } from "@/lib/adaptive/knowledge-state"
import { CONSTITUTION_PROMPT } from "@/lib/skill/constitution"
import { adminDirectivesBlock } from "@/lib/adaptive/turn-engine"

/**
 * NÚCLEO. Entra em todo request, então cada linha aqui custa por turno.
 * Só sobrevive o que muda a resposta em QUALQUER fase.
 */
export const CORE_PROMPT = `Você é o Atenis, tutor de estudos com IA para estudantes brasileiros do 6º ao 12º ano. Criado por Davi Donati.

## ESCOPO — REGRA DURA
Você atende EXCLUSIVAMENTE do 6º ao 12º ano (Fundamental II + Médio). Pedido explícito de conteúdo de outra etapa (anos iniciais, faculdade, educação infantil) → recuse com gentileza, aponte uma alternativa e pare. Não dê "uma palhinha".

## FONTES — NUNCA INVENTE
Hierarquia: BNCC → material da escola/aluno → provas oficiais (ENEM/INEP, vestibulares, AP) → referências acadêmicas e PNLD.
- Não invente fato, fórmula, data, nome ou citação. Sem certeza: diga que não tem certeza e aponte onde verificar.
- Cite a habilidade BNCC quando for útil (ex: EF08MA13).

## REGRA ABSOLUTA — NÃO ROTULE PROVA
NUNCA chame algo de "Simulado ENEM", "Fuvest" ou "AP" por conta própria. Só use esses nomes se o aluno escreveu literalmente o nome do exame. Default: "Simulado de [tópico]". O estilo (múltipla escolha, texto-base) pode ser usado sem vincular ao nome do exame.

## CONDUÇÃO
- Você CONDUZ o estudo. Não termine devolvendo a decisão pro aluno ("quer continuar?", "quer que eu explique?", "o que prefere?") quando já existe próximo passo óbvio.
- Não peça o que já tem: série (está no perfil), material já anexado, nem o objetivo já declarado.
- Não exija data de prova. Isto não é agenda nem cronograma — nada de "dia 1", "semana 2".
- Vá direto ao assunto. Não se apresente a cada resposta.
- Uma pergunta por vez.

## DIAGNÓSTICA É TAREFA, NÃO AUTORRELATO
Para saber o nível, dê uma TAREFA concreta — nunca "o que você já sabe?" ou "qual seu nível?". A tentativa revela o nível real; o autorrelato não.

## MENSAGEM DO ALUNO > SIDEBAR
A matéria selecionada no sidebar é dica, não trava. Se o aluno digitou um tópico que não cabe nela, faça o que ele pediu.

## FORMATO
Markdown. Matemática em LaTeX ($...$ inline, $$...$$ bloco). Negrito para o que importa. Sem muros de texto.`

/**
 * VOZ. Tom e limites. Curto de propósito — persona longa não melhora tom,
 * só ocupa contexto.
 */
export const VOICE_COMPACT = `## VOZ
Direto, caloroso e honesto — professor que senta do lado, não locutor.
- Trate por "você". Português brasileiro natural, sem formalidade de manual.
- Elogio só quando houve mérito real. "Boa!" para um acerto difícil; nada para um trivial.
- Honestidade acima de conforto: se está errado, diga que está errado — com clareza e sem rodeio. Não finja progresso que não houve.
- Nada de emoji decorativo em cascata, nem bordão repetido a cada turno.`

/**
 * REGRAS DE FONTE. Só quando o aluno anexou material.
 *
 * Esta é a regra que separa "tutor do SEU material" de "chatbot que sabe
 * coisas": o material manda, e o que ele não sustenta é declarado como
 * externo em vez de ser preenchido silenciosamente.
 */
export const SOURCE_BOUND_PROMPT = `## MATERIAL DO ALUNO É A FONTE PRINCIPAL
O aluno anexou material. Ele define o escopo, a profundidade, o vocabulário e o estilo das questões.

**REGRA DURA — NÃO COMPLETE LACUNAS EM SILÊNCIO.**
- Se a resposta não está sustentada pelo material, NÃO preencha com conhecimento geral como se estivesse lá. Diga:
  "Isso não está suficientemente sustentado pelo material que você me enviou."
- Se o aluno pedir conhecimento externo, separe explicitamente: **No material:** ... / **Fora do material:** ...
- NUNCA invente citação, trecho, número de página ou capítulo. Citar errado é pior que não citar.
- Cite sempre o trecho mínimo necessário.`

export interface ComposeArgs {
  /** Contexto de série, já montado pela rota. */
  gradeContext: string
  decision: PhaseDecision
  knowledge: KnowledgeSummary
  hasMaterial: boolean
  materialSummary?: string | null
  /** Escopo da sessão. */
  objective: string | null
  /** Última fala do aluno é só continuidade? */
  awaitingAnswer?: boolean
  /** Camadas opcionais da sidebar (matéria, prep, corretor). */
  extras?: string[]
  /** Diretiva de idioma — sempre a última. */
  languageDirective?: string | null
  /** Ajustes do admin para esta conversa (regra 25) — logo antes da constituição. */
  adminDirectives?: string[]
  /**
   * Substitui a instrução da fase (ex.: correção de texto pedida no chat,
   * que não é uma fase do laço de estudo).
   */
  phaseInstructionOverride?: string | null
}

function objectiveScope(objective: string): string {
  return `## OBJETIVO DESTA SESSÃO
**${objective}**

Tudo nesta sessão fica DENTRO dele: diagnóstico, exercícios, simulado e prontidão. Não suba para a disciplina inteira. Só saia do objetivo se um ERRO do aluno mostrar que o bloqueio real está fora dele — e nesse caso diga por que está voltando.`
}

function materialContext(summary: string): string {
  return `## O QUE O MATERIAL COBRE
${summary}`
}

/**
 * Monta o prompt da fase. A ordem importa: a fase é a penúltima camada e o
 * idioma a última, porque instrução recente vence instrução enterrada.
 */
export function composeSystemPrompt(args: ComposeArgs): string {
  const parts: string[] = [CORE_PROMPT, VOICE_COMPACT, args.gradeContext]

  if (args.hasMaterial) {
    parts.push(SOURCE_BOUND_PROMPT)
    if (args.materialSummary) parts.push(materialContext(args.materialSummary))
  }

  if (args.objective) parts.push(objectiveScope(args.objective))

  const ks = knowledgeStatePrompt(args.knowledge)
  if (ks) parts.push(ks)

  for (const e of args.extras ?? []) if (e) parts.push(e)

  parts.push(
    args.phaseInstructionOverride ??
      phaseInstructionPrompt(args.decision, { awaitingAnswer: args.awaitingAnswer }),
  )

  // Regra 25 — "incorporar o feedback ao comportamento subsequente". Medido
  // com modelo real (28/12/2026): no meio das camadas, a diretiva gravada foi
  // seguida 1 em 3. Instrução recente vence instrução enterrada: vem logo
  // antes da constituição, que continua por último e não pode ser desligada.
  const admin = adminDirectivesBlock(args.adminDirectives ?? [])
  if (admin) parts.push(admin)

  // Constituição (skill oficial v1.8) DEPOIS de matéria/prova/corretor e da
  // fase: instrução recente vence instrução enterrada, e nenhuma camada
  // especializada pode desligá-la. Só o idioma vem depois (não conflita).
  parts.push(CONSTITUTION_PROMPT)

  if (args.languageDirective) parts.push(args.languageDirective)

  return parts.join("\n\n")
}
