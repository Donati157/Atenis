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
  /** Material recém-anexado e ainda não modelado: extrair escopo da prova. */
  | "material_analysis"
  /** Objetivo específico + evidência insuficiente. NÃO ensinar ainda. */
  | "diagnostic"
  /** Lacuna identificada: ensinar ELA e puxar exercício. */
  | "teach_practice"
  /** Aluno confuso ("não entendi"): trocar REPRESENTAÇÃO, não repetir. */
  | "remediation"
  /** Evidência suficiente e sem lacuna frágil: verificar. */
  | "assess"
  /** Habilidades isoladas dominadas: misturar conceitos. */
  | "integration"
  /** Prontidão alta e cobertura suficiente: simulado no estilo da prova. */
  | "simulation"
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
/** Média a partir da qual vale misturar conceitos. */
const INTEGRATION_PERCENT = 60
/** Prontidão exigida pra entrar em simulado. */
const SIMULATION_PERCENT = 90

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
  /** Há material anexado na conversa? */
  hasMaterial?: boolean
  /** O material já foi modelado (análise em cache)? */
  materialAnalyzed?: boolean
  /** A última fala do aluno é confusão ("não entendi")? */
  studentConfused?: boolean
  /** Habilidades que o escopo da prova exige, vindas da análise do material. */
  requiredSkills?: string[]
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

  // CONFUSÃO vem antes de tudo: "não entendi" não é resposta acadêmica e não
  // pode ser lido como erro (não gera evidência) nem como deixa pra avançar.
  // A conduta é trocar de representação.
  if (args.studentConfused) {
    return {
      phase: "remediation",
      rationale: "Aluno sinalizou que não entendeu — trocar representação.",
      gaps,
      evidenceCount,
    }
  }

  // Material novo ainda não modelado: o escopo da prova sai DELE, não de um
  // palpite sobre a disciplina, nem da frase do aluno.
  //
  // Antes havia aqui a condição `!isObjectiveSpecific(objective)`, pra não
  // segurar o diagnóstico enquanto a análise rodava em BACKGROUND. Ela virou
  // dano: `isObjectiveSpecific` conta palavras de conteúdo, então um PEDIDO
  // ("tenho prova disso semana que vem, me ajuda a estudar") passava por
  // específico. O objetivo virava a frase inteira, nenhum tópico casava com
  // ela, a evidência nunca contava e o aluno ficava preso num loop de
  // perguntas — medido no fluxo real, 5 turnos sem uma única aula.
  //
  // A corrida que a condição evitava não existe mais: a modelagem do escopo
  // passou a ser SÍNCRONA (ver app/api/chat/route.ts). Com material na mão,
  // modelar primeiro é sempre certo — é o material que diz qual é o assunto.
  if (args.hasMaterial && args.materialAnalyzed === false) {
    return {
      phase: "material_analysis",
      rationale: "Material anexado ainda não modelado.",
      gaps,
      evidenceCount,
    }
  }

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

  // SIMULADO só com prontidão alta E cobertura suficiente das habilidades
  // que o material exige. Prontidão alta em 1 de 6 habilidades não é
  // prontidão pra prova — é prontidão pra um pedaço dela.
  const required = args.requiredSkills ?? []
  const covered = required.filter((skill) =>
    matchedMastery.some((m) => normalize(m.topic).includes(normalize(skill)) ||
      normalize(skill).includes(normalize(m.topic))),
  )
  // Sem análise do material não SABEMOS o escopo — e alegar "cobertura
  // insuficiente" sem base seria inventar um bloqueio. Só barra quando há
  // escopo modelado e ele de fato não foi coberto.
  const coverageOk =
    required.length === 0
      ? true
      : covered.length >= Math.ceil(required.length * 0.7)

  if (avg >= SIMULATION_PERCENT && coverageOk) {
    return {
      phase: "simulation",
      rationale: `Domínio ${Math.round(avg)}% e cobertura ${covered.length}/${required.length || matchedMastery.length} — aplicar simulado.`,
      gaps,
      evidenceCount,
    }
  }

  if (avg >= SIMULATION_PERCENT && !coverageOk) {
    // Domina o que foi testado, mas falta testar o resto do escopo da prova.
    return {
      phase: "assess",
      rationale: `Domínio ${Math.round(avg)}% porém cobertura insuficiente (${covered.length}/${required.length}) — avaliar habilidades ainda não testadas.`,
      gaps,
      evidenceCount,
    }
  }

  if (avg >= READY_PERCENT) {
    return {
      phase: "ready",
      rationale: `Domínio médio ${Math.round(avg)}% no objetivo.`,
      gaps,
      evidenceCount,
    }
  }

  // Habilidades isoladas firmes mas ainda não combinadas: integração.
  if (matchedMastery.length >= 3 && gaps.length === 0 && avg >= INTEGRATION_PERCENT) {
    return {
      phase: "integration",
      rationale: `${matchedMastery.length} habilidades sem lacuna a ${Math.round(avg)}% — misturar conceitos.`,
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

    case "material_analysis":
      return `${header}

**FASE: ANÁLISE DO MATERIAL.** O aluno anexou material e ele ainda não foi
modelado. O escopo da prova sai DELE, não de um palpite sobre a disciplina.

**FAÇA:** diga em 2–3 linhas o que o material cobre (os temas/habilidades que
você identificou) e faça **UMA** pergunta pra fechar o recorte do que cai.

**PROIBIDO:** ensinar, listar definições ou resumir o conteúdo. Modelar o
escopo não é dar aula sobre ele.`

    case "remediation":
      return `${header}

**FASE: REMEDIAÇÃO.** O aluno disse que não entendeu. Isso NÃO é resposta
acadêmica: não conta como erro, não gera evidência, não move prontidão.

**PROIBIDO:** repetir a mesma explicação maior ou mais devagar. Se não
funcionou, não é questão de volume.

**FAÇA:** troque a REPRESENTAÇÃO. Se explicou com texto, use tabela, analogia,
exemplo numérico, passo a passo ou contraste. Depois volte a testar com uma
pergunta curta — a remediação termina medindo, não explicando.`

    case "integration":
      return `${header}

**FASE: INTEGRAÇÃO.** As habilidades isoladas estão firmes. O que falta é
combiná-las — na prova elas não vêm rotuladas.

**FAÇA:** uma questão que exija MAIS DE UM conceito ao mesmo tempo.

**PROIBIDO:** dizer qual ferramenta/conceito usar. Reconhecer o que aplicar é
exatamente a habilidade sendo treinada aqui. Também não volte a exercício
básico do que ele já domina.`

    case "simulation":
      return `${header}

**FASE: SIMULADO.** Prontidão alta e cobertura suficiente.

**FAÇA:** questões NOVAS no estilo do material — mesma linguagem, tamanho,
estrutura, dificuldade e tipo de raciocínio da prova real. Aplique, colha as
respostas e só então corrija.

**PROIBIDO:** copiar literalmente questão protegida do material. Crie
equivalentes.

Na correção: para cada erro, diagnostique o TIPO (conceito, conta, leitura,
vocabulário, distração, incompleto) e faça intervenção cirúrgica só naquela
lacuna — depois um novo simulado. Errar no simulado NÃO reinicia o curso.`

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
