// lib/adaptive/pedagogical-phase.ts
//
// Deriva a FASE PEDAGÓGICA a partir de evidência real.
//
// POR QUE EXISTE
// Antes, nada no servidor decidia a fase: o system prompt descrevia o
// método e o modelo escolhia livremente o que fazer. Resultado observado
// em teste real: com objetivo específico ("figuras de linguagem no livro")
// e ZERO evidência, o Atenis pulou o diagnóstico, deu uma aula listando
// seis figuras de linguagem, e terminou perguntando "quer continuar?" —
// sem nunca avaliar o aluno nem passar exercício.
//
// Pedir "por favor faça diagnóstico" no prompt não resolve, porque o
// código permitia pular. Aqui a fase é DERIVADA no servidor a partir de
// learning_events / topic_mastery e injetada como instrução dura. O modelo
// não escolhe a fase — ele executa a que recebeu.
//
// Módulo PURO: sem DB, sem IO. A rota faz as queries e passa os dados.
// Não persiste enum nenhum — a fase é derivável, então não precisa de
// migration.

import type { MasteryRow } from "@/lib/adaptive/recommendation"

export type PedagogicalPhase =
  /** Objetivo ainda amplo demais pra medir prontidão. */
  | "discovery"
  /** Objetivo específico + evidência insuficiente. NÃO ensinar ainda. */
  | "diagnostic"
  /** Lacuna identificada: ensinar ELA e puxar exercício. */
  | "teach_practice"
  /** Evidência suficiente e sem lacuna frágil: oferecer simulado. */
  | "assess"
  /** Domínio demonstrado. */
  | "ready"

export interface PhaseDecision {
  phase: PedagogicalPhase
  /** Por que esta fase — para log/debug, não para o aluno. */
  rationale: string
  /** Tópicos frágeis do objetivo (caixa <= 2). */
  gaps: MasteryRow[]
  evidenceCount: number
}

/** Abaixo disso, não há base pra ensinar direcionado: diagnostica. */
export const MIN_EVIDENCE_FOR_TEACHING = 2
/** Caixa <= 2 conta como lacuna. */
const WEAK_BOX_MAX = 2
/** Média a partir da qual consideramos domínio. */
const READY_PERCENT = 75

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

// Nomes de disciplina sozinhos não delimitam escopo pedagógico. "Prova de
// matemática" não dá pra diagnosticar; "plano cartesiano" dá.
const BROAD_TERMS = [
  "matematica",
  "portugues",
  "ingles",
  "historia",
  "geografia",
  "ciencias",
  "biologia",
  "fisica",
  "quimica",
  "redacao",
  "literatura",
  "filosofia",
  "sociologia",
  "espanhol",
  "math",
  "english",
  "science",
  "history",
  "prova",
  "teste",
  "exame",
  "simulado",
  "enem",
  "vestibular",
]

// Palavras que não carregam conteúdo — removidas antes de julgar se o que
// sobrou é específico.
const FILLER = new Set([
  "me", "ajuda", "ajudar", "estudar", "para", "pra", "minha", "meu", "sobre",
  "a", "o", "de", "da", "do", "em", "no", "na", "com", "quero", "preciso",
  "tenho", "uma", "um", "the", "my", "for", "help", "study", "about", "on",
  "i", "have", "test", "want", "need", "to", "and", "e", "que", "vai", "cair",
  "conteudo", "livro", "aula", "aulas", "materia",
])

/**
 * Um objetivo é específico se, tirando disciplina e palavras vazias,
 * ainda sobra conteúdo nomeado.
 *
 * "prova de matemática"            → amplo   (só disciplina)
 * "tenho uma prova sobre plano cartesiano" → específico ("plano cartesiano")
 * "figuras de linguagem no livro"  → específico ("figuras linguagem")
 */
export function isObjectiveSpecific(objective: string | null | undefined): boolean {
  if (!objective) return false
  const words = normalize(objective)
    .split(" ")
    .filter((w) => w.length > 1 && !FILLER.has(w) && !BROAD_TERMS.includes(w))
  // Duas palavras de conteúdo, ou uma palavra longa e distintiva.
  if (words.length >= 2) return true
  return words.length === 1 && words[0].length >= 5
}

/**
 * Deriva a fase. Determinístico: mesma entrada, mesma fase.
 */
export function derivePhase(args: {
  objective: string | null
  /** Tópicos do modelo que pertencem ao objetivo. */
  matchedMastery: MasteryRow[]
  /**
   * Evidências AVALIADAS do objetivo. Por padrão é derivado de
   * `matchedMastery` (soma de `times_seen`), porque é exatamente isso que
   * significa "quantas vezes já avaliamos o aluno neste objetivo".
   *
   * Derivar por padrão elimina um footgun real: passar uma contagem que
   * discorda do mastery faz a fase mentir. Só informe explicitamente se
   * houver uma fonte melhor.
   */
  evidenceCount?: number
}): PhaseDecision {
  const { objective, matchedMastery } = args
  const evidenceCount =
    args.evidenceCount ?? matchedMastery.reduce((a, m) => a + m.times_seen, 0)
  const gaps = matchedMastery.filter((m) => m.box <= WEAK_BOX_MAX)

  if (!isObjectiveSpecific(objective)) {
    return {
      phase: "discovery",
      rationale: objective
        ? `Objetivo "${objective}" é amplo demais pra diagnosticar.`
        : "Nenhum objetivo definido ainda.",
      gaps,
      evidenceCount,
    }
  }

  // A transição que falhou no teste real: objetivo específico + evidência
  // insuficiente TEM que virar diagnóstico, nunca aula genérica.
  if (evidenceCount < MIN_EVIDENCE_FOR_TEACHING) {
    return {
      phase: "diagnostic",
      rationale: `Objetivo específico, mas só ${evidenceCount} evidência(s) — insuficiente pra saber o que ensinar.`,
      gaps,
      evidenceCount,
    }
  }

  if (gaps.length > 0) {
    return {
      phase: "teach_practice",
      rationale: `Lacuna(s) identificada(s): ${gaps.map((g) => g.topic).join(", ")}.`,
      gaps,
      evidenceCount,
    }
  }

  const avg =
    matchedMastery.length > 0
      ? matchedMastery.reduce((a, m) => a + (m.box / 5) * 100, 0) / matchedMastery.length
      : 0

  if (avg >= READY_PERCENT) {
    return {
      phase: "ready",
      rationale: `Domínio médio ${Math.round(avg)}% no objetivo.`,
      gaps,
      evidenceCount,
    }
  }

  return {
    phase: "assess",
    rationale: `Sem lacuna frágil e domínio ${Math.round(avg)}% — hora de verificar prontidão.`,
    gaps,
    evidenceCount,
  }
}

/**
 * Instrução DURA da fase, injetada no system prompt.
 *
 * É isso que impede o modelo de pular etapa: ele recebe a fase já decidida
 * pelo servidor e o que pode/não pode fazer nela.
 */
export interface PhaseInstructionOptions {
  /**
   * `true` quando a última mensagem do aluno é só continuidade ("sim", "ok",
   * "vamos") — ou seja, ele AINDA NÃO respondeu a questão pendente.
   *
   * Observado em teste real: o tutor perguntava, o aluno dizia "sim", e o
   * tutor respondia a própria pergunta ("é uma metáfora porque...") antes de
   * seguir. Isso destrói o diagnóstico — a medição vira a fala do tutor.
   */
  awaitingAnswer?: boolean
}

export function phaseInstructionPrompt(
  decision: PhaseDecision,
  options: PhaseInstructionOptions = {},
): string {
  const header = `## FASE PEDAGÓGICA DESTA RESPOSTA

O servidor já determinou a fase a partir da evidência real do aluno. Você
NÃO escolhe a fase — execute a que recebeu. Nunca mencione o nome da fase,
nem contadores, nem porcentagens internas: a conversa tem que soar natural.

**IDIOMA:** estas instruções estão em português por conveniência interna.
A sua RESPOSTA vai no idioma da mensagem do aluno. Não copie frases-modelo
deste prompt literalmente — traduza a intenção.`

  switch (decision.phase) {
    case "discovery":
      return `${header}

**FASE: DESCOBERTA.** O objetivo ainda é amplo demais pra diagnosticar.

- Faça **UMA** pergunta curta pra delimitar o que cai.
- **NÃO** comece a ensinar, **NÃO** liste conceitos, **NÃO** dê aula.
- Se o aluno anexou material, use-o pra propor o recorte em vez de
  perguntar do zero ("vi que seu guia cobre X e Y — qual deles cai?").`

    case "diagnostic":
      return `${header}

**FASE: DIAGNÓSTICO.** O objetivo está específico, mas ainda não há
evidência suficiente (${decision.evidenceCount}) pra saber o que ensinar.

**PROIBIDO NESTA RESPOSTA:**
- Explicar, listar ou definir os conceitos que você quer avaliar. Isso
  contamina a medição — se você ensina antes de perguntar, a resposta do
  aluno não diz mais nada sobre o que ele já sabia.
- Dar aula, panorama, resumo ou "vou te explicar os principais...".
- Terminar sem uma pergunta avaliativa.

**FAÇA:**
1. Uma frase curta dizendo que vai ver o que ele já domina, ESCRITA NO
   IDIOMA DO ALUNO. Não copie nenhuma frase-modelo literal deste prompt —
   as instruções aqui estão em português por conveniência interna, mas a
   resposta segue o idioma da mensagem do aluno.
2. **UMA** questão avaliativa específica do objetivo, no nível da série do
   aluno. Uma só — não faça interrogatório.
3. Pare aí e espere a resposta.

Se houver material anexado, ancore a questão nele. Use só o trecho mínimo
necessário; prefira paráfrase ou pergunta conceitual a citar bloco longo.${
        options.awaitingAnswer
          ? `

**ATENÇÃO — O ALUNO AINDA NÃO RESPONDEU.** A última mensagem dele foi só
concordância ("sim", "ok", "vamos"), não uma resposta à sua questão.

- **NÃO** responda a própria pergunta. **NÃO** revele, confirme ou negue a
  resposta. Entregar a resposta aqui destrói o diagnóstico: o que o aluno
  disser depois já não mede mais o que ele sabia.
- **NÃO** avance pra uma pergunta nova deixando a anterior sem resposta.
- Reapresente a MESMA questão de forma convidativa e curta, deixando claro
  que um palpite serve ("não tem problema errar, quero ver como você pensa").`
          : ""
      }`

    case "teach_practice": {
      const gapList = decision.gaps.map((g) => g.topic).join(", ")
      return `${header}

**FASE: ENSINO + PRÁTICA.** Lacuna identificada: **${gapList}**.

**FAÇA, nesta ordem, na MESMA resposta:**
1. Ensine **só essa lacuna** — não dê aula sobre o objetivo inteiro nem
   revise o que ele já acertou.
2. **UM** exemplo curto.
3. **UM exercício** pra ele resolver agora.

**PROIBIDO:**
- Terminar com "quer continuar?", "quer que eu explique mais?" ou qualquer
  pergunta que devolva a condução pro aluno. O método conduz o estudo.
- Explicar e parar sem exercício. Ensino sem prática não gera evidência.
- Explicar conceitos que ele já demonstrou dominar.`
    }

    case "assess":
      return `${header}

**FASE: VERIFICAÇÃO DE PRONTIDÃO.** Há evidência suficiente e nenhuma
lacuna frágil aberta.

**FAÇA:** ofereça o simulado como parte natural do processo ("quer testar
se já está pronto?") e, se o aluno aceitar ou já estiver respondendo,
aplique questões no formato da avaliação real, dentro do objetivo.

Corrija com rigor: aponte o erro exato e exija o passo a passo. Se ele
errar, a lacuna revelada volta pro ensino direcionado — falhar no simulado
não reinicia nada.`

    case "ready":
      return `${header}

**FASE: PRONTO.** O aluno demonstrou domínio do objetivo.

**FAÇA:** diga isso de forma direta e ofereça a cola final (regras de ouro,
pegadinhas, macete de verificação). **NÃO** invente trabalho extra só pra
prolongar a sessão.`
  }
}
