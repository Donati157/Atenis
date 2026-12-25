// lib/adaptive/thread-state.ts
//
// ESTADO PEDAGÓGICO DA THREAD, sem coluna nova.
//
// POR QUE EXISTE
// Dois estados precisam sobreviver entre turnos:
//
//   1. OBJETIVO. `resolveObjective` garante que o objetivo, uma vez
//      específico, fica FIXO na thread — mas essa garantia depende de ler o
//      objetivo guardado. Medido no banco de produção: a coluna
//      `chat_threads.objective` NÃO existe (a migration 033 nunca foi
//      aplicada) e o cliente não manda `objective` no body. Com as duas
//      pontas vazias, o objetivo era REDERIVADO da última mensagem a cada
//      turno — e o escopo era sequestrado pela pergunta do aluno. Era
//      exatamente o colapso pedagógico que a regra existia pra impedir.
//
//   2. QUESTÃO DIAGNÓSTICA PENDENTE. Sem saber qual habilidade a pergunta
//      anterior media, a resposta do aluno não pode virar evidência da
//      habilidade certa — e a caixa Leitner nunca sobe.
//
// Fica numa linha de `chat_messages` com role 'system', como a análise de
// material: a tabela já aceita esse role, `parts` é jsonb livre, e
// `/api/threads/[id]` filtra `role=system` antes de mandar pra UI. Escrita
// pelo service client, pra que o cliente não possa forjar objetivo nem
// veredito.
//
// Quando a 033 for aplicada, a coluna passa a ser a fonte preferida e isto
// continua funcionando como fallback — não há conflito.

import { createHash } from "node:crypto"
import { z } from "zod"
import { ERROR_TYPES } from "@/lib/adaptive/error-types"
import { getServiceClient } from "@/lib/supabase/service"

const MARKER = "atenis:thread-state:v1"

export const pendingQuestionSchema = z.object({
  /**
   * O que o aluno tem diante de si para responder. No diagnóstico é a
   * questão; no ensino e no simulado é o FINAL da última resposta do tutor —
   * que é onde fica o exercício. O avaliador julga a fala do aluno contra
   * isto, então não é preciso extrair o exercício do texto com regex.
   */
  question: z.string().max(4000).default(""),
  /** Habilidade em texto (legado e legível). */
  skill: z.string().max(120).default(""),
  /** ÍNDICE na lista canônica `skills` — o identificador estável. */
  skillIndex: z.number().int().min(0).nullable().default(null),
  /**
   * "scope" = pergunta de RECORTE feita na análise do material ("qual dessas
   * figuras cai na prova?"). A resposta não é evidência: vira FOCO.
   */
  kind: z.enum(["diagnostic", "exercise", "simulation", "scope"]).default("diagnostic"),
  /**
   * Resposta que ficou INCONCLUSIVA na avaliação (ambígua, ou o avaliador
   * se contradisse). Nenhuma evidência foi gravada; o tutor pediu um
   * esclarecimento e a próxima fala é julgada junto com esta.
   */
  priorAnswer: z.string().max(2000).nullable().default(null),
  /**
   * GABARITO CEGO, cifrado (lib/adaptive/answer-key-store.ts): resolvido sem
   * ver a resposta do aluno, logo depois que a pergunta foi exibida. Nunca
   * em texto claro — o aluno consegue ler esta linha.
   */
  answerKeySealed: z.string().max(12000).nullable().default(null),
  /** Missão ativa (skill v1.8, regras 30/31): "seq.hash". Ver lib/skill/mission.ts. */
  missionId: z.string().max(40).nullable().default(null),
})

/** Última avaliação feita pelo servidor — base da autocorreção. */
export const lastEvaluatedSchema = z.object({
  question: z.string().max(4000).default(""),
  answer: z.string().max(2000).default(""),
  items: z
    .array(
      z.object({
        evidenceKey: z.string().max(240),
        topic: z.string().max(160),
        subject: z.string().max(80),
        correct: z.boolean(),
        verdict: z.enum(["correct", "partial", "incorrect"]),
        skillIndex: z.number().int().min(0).nullable().default(null),
      }),
    )
    .max(12)
    .default([]),
  /**
   * Escada de dificuldade e sequência de acertos ANTES desta avaliação. Se a
   * correção for revertida (princípio 7), a escada volta a este ponto e é
   * reaplicada com o veredito certo — o aluno não fica um nível abaixo por
   * erro do tutor.
   */
  /** Gabarito cego (cifrado) da questão avaliada — base da contestação. */
  answerKeySealed: z.string().max(12000).nullable().default(null),
  prior: z
    .object({
      difficulty: z.record(z.string(), z.number().int().min(1).max(5)).default({}),
      streak: z.record(z.string(), z.number().int().min(0)).default({}),
    })
    .nullable()
    .default(null),
})

export const threadStateSchema = z.object({
  objective: z.string().max(200).nullable().default(null),
  pending: pendingQuestionSchema.nullable().default(null),
  /** Contador de missões desta conversa (numera "Missão N"). */
  missionSeq: z.number().int().min(0).default(0),

  // ---- motor pedagógico (tudo com default: linhas antigas continuam lendo) ----

  /**
   * HABILIDADES CANÔNICAS do objetivo. O identificador estável de uma
   * habilidade é o seu índice aqui. Toda evidência, todo alvo de ensino e
   * toda questão escolhem um ÍNDICE desta lista — ninguém escreve nome de
   * habilidade em texto livre a cada turno, que era o que gerava tópicos
   * duplicados ("identificar metáfora" × "identificar met\u0016fora").
   */
  skills: z.array(z.string().max(120)).max(12).default([]),
  /** A lista veio da análise do material (true) ou foi derivada do objetivo? */
  skillsFromMaterial: z.boolean().default(false),
  /**
   * A lista é a RESERVA (o objetivo como habilidade única) porque a derivação
   * falhou — modelo fora do ar, sem crédito, tempo esgotado. Medido na
   * validação real: sem esta marca, uma falha passageira no 1º turno
   * congelava a conversa inteira numa "habilidade" igual à frase do aluno.
   * Enquanto nenhuma avaliação acontecer, a derivação é tentada de novo.
   */
  skillsProvisional: z.boolean().default(false),
  /** Dificuldade atual por habilidade (1 reconhecimento → 5 estilo de prova). */
  difficulty: z.record(z.string(), z.number().int().min(1).max(5)).default({}),
  /** Acertos consecutivos por habilidade. */
  streak: z.record(z.string(), z.number().int().min(0)).default({}),
  /** Erros classificados recentes — base da detecção de RECORRÊNCIA. */
  errors: z
    .array(z.object({ s: z.number().int().min(0).nullable(), t: z.enum(ERROR_TYPES) }))
    .max(24)
    .default([]),
  /** Representações já usadas na confusão atual (para não repetir). */
  usedReps: z.array(z.string().max(40)).max(10).default([]),
  /** Representação aplicada no último turno de remediação. */
  lastRep: z.string().max(40).nullable().default(null),
  /** Representação que funcionou (acerto logo depois dela). */
  preferredRep: z.string().max(40).nullable().default(null),
  lastEvaluated: lastEvaluatedSchema.nullable().default(null),
  /**
   * Diretivas de FEEDBACK ADMINISTRATIVO, escopo desta conversa. Só um
   * administrador real grava aqui — verificado pelo papel no servidor.
   */
  directives: z.array(z.string().max(400)).max(5).default([]),
  /** O que o aluno disse que cai na prova (resposta à pergunta de recorte). */
  scopeNote: z.string().max(300).nullable().default(null),
  /** Simulados corrigidos com ≥ 80% de acerto (princípio 27). */
  simulationsPassed: z.number().int().min(0).default(0),
})

export type PendingQuestion = z.infer<typeof pendingQuestionSchema>
export type LastEvaluated = z.infer<typeof lastEvaluatedSchema>
export type ThreadState = z.infer<typeof threadStateSchema>

export const EMPTY_STATE: ThreadState = threadStateSchema.parse({})

/**
 * Limpa um rótulo vindo do modelo antes de virar chave no banco.
 *
 * Medido: a habilidade chegou como "identificar met\u0016fora" e
 * "identificar metafora" na MESMA thread — dois tópicos distintos no
 * `topic_mastery`, cada um com uma tentativa, e a evidência nunca somava.
 * Caractere de controle no meio de uma chave é a diferença entre medir o
 * aluno e não medir nada.
 */
export function sanitizeLabel(s: string, max = 80): string {
  return s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, max)
}

/**
 * Nomeia o tópico da evidência DENTRO do objetivo.
 *
 * Por que: `topicMatchesObjective` casa por substring, então
 * "identificar metáfora" nunca casava com "figuras de linguagem" — a
 * evidência era gravada e ficava órfã, invisível pra fase e pra prontidão.
 * Prefixando com o objetivo, toda evidência colhida sob um objetivo pertence
 * a ele, e a granularidade por habilidade continua.
 */
export function evidenceTopic(objective: string, skill: string): string {
  const o = sanitizeLabel(objective, 100)
  const s = sanitizeLabel(skill, 80)
  if (!s || s === o) return o
  return `${o} > ${s}`.slice(0, 120)
}

interface Row {
  id: string
  parts: Array<Record<string, unknown>> | null
}

/**
 * ID DETERMINÍSTICO da linha de estado.
 *
 * Por que: `load` seguido de `save` é leitura-depois-escrita. Duas
 * requisições concorrentes na mesma thread (duas abas, duplo clique, retry
 * do cliente) liam `rowId = null` as duas e as duas INSERIAM — medido: 2
 * linhas de estado para a mesma thread. A partir daí o estado lido depende
 * de qual linha vier primeiro na ordenação, que é o pior tipo de bug: não
 * quebra, só mente de vez em quando.
 *
 * Derivando o id de (marcador, thread, usuário), a segunda escrita colide na
 * chave primária e vira UPDATE da mesma linha. Sem migration, sem índice
 * novo, sem lock.
 */
export function stateRowId(threadId: string, userId: string): string {
  const h = createHash("sha256").update(`${MARKER}|${threadId}|${userId}`).digest("hex")
  // Formata como UUID. A versão/variante não precisam ser semanticamente
  // corretas — só precisam ser um UUID válido e estável.
  return [
    h.slice(0, 8), h.slice(8, 12),
    `5${h.slice(13, 16)}`,
    ((parseInt(h.slice(16, 17), 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-")
}

/**
 * Lê o estado de um `parts` de `chat_messages`. Exportado para a listagem de
 * conversas, que lê o objetivo com o cliente do próprio usuário.
 */
export function extractThreadState(parts: unknown): ThreadState | null {
  if (!Array.isArray(parts)) return null
  const hit = (parts as Array<Record<string, unknown>>).find(
    (p) =>
      p?.type === "text" &&
      typeof p.text === "string" &&
      (p.text as string).startsWith(MARKER),
  )
  if (!hit) return null
  try {
    const json = (hit.text as string).slice(MARKER.length + 1)
    const parsed = threadStateSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function extract(row: Row): ThreadState | null {
  return extractThreadState(row.parts)
}

/** Lê o estado e o id da linha que o guarda (pra atualizar no lugar). */
export async function loadThreadState(
  threadId: string,
  userId: string,
): Promise<{ state: ThreadState; rowId: string | null }> {
  try {
    const sb = getServiceClient()
    if (!sb) return { state: EMPTY_STATE, rowId: null }
    const { data } = await sb
      .from("chat_messages")
      .select("id, parts")
      .eq("thread_id", threadId)
      // ESCOPO POR USUÁRIO — este cliente é service role, RLS não se aplica,
      // e `threadId` vem do BODY da request. Sem este filtro, o aluno A
      // mandava o threadId do aluno B e LIA o estado de B: objetivo e
      // pergunta pendente. Medido com duas contas reais — vazou.
      .eq("user_id", userId)
      .eq("role", "system")
      .order("created_at", { ascending: false })
      .limit(8)
    if (!data) return { state: EMPTY_STATE, rowId: null }
    for (const row of data as Row[]) {
      const state = extract(row)
      if (state) return { state, rowId: row.id }
    }
    return { state: EMPTY_STATE, rowId: null }
  } catch {
    return { state: EMPTY_STATE, rowId: null }
  }
}

/**
 * Grava o estado. Atualiza a linha existente em vez de empilhar uma nova,
 * pra que a thread não acumule uma linha de estado por turno.
 */
export async function saveThreadState(
  threadId: string,
  userId: string,
  state: ThreadState,
  rowId: string | null,
): Promise<boolean> {
  try {
    const sb = getServiceClient()
    if (!sb) return false
    const parts = [{ type: "text", text: `${MARKER}:${JSON.stringify(state)}` }]
    // `upsert` com id determinístico em vez de insert: idempotente sob
    // concorrência. O `rowId` lido continua sendo respeitado quando existe
    // (linhas gravadas antes desta mudança não têm o id determinístico).
    const id = rowId ?? stateRowId(threadId, userId)
    const { error } = await sb
      .from("chat_messages")
      .upsert(
        { id, thread_id: threadId, user_id: userId, role: "system", parts },
        { onConflict: "id" },
      )
    return !error
  } catch {
    return false
  }
}

/**
 * DONO da thread, consultado com service client.
 *
 * `null` = a thread não existe ainda (primeiro turno), que é legítimo.
 * Um id diferente do solicitante = tentativa de escrever na thread de
 * outro aluno.
 *
 * Precisa de service client justamente porque, sob RLS, o cliente do usuário
 * não distingue "thread de outro" de "thread nova": os dois devolvem null.
 * Só esta leitura usa privilégio; quem decide é o chamador.
 */
export async function threadOwner(threadId: string): Promise<string | null> {
  try {
    const sb = getServiceClient()
    if (!sb) return null
    const { data } = await sb
      .from("chat_threads")
      .select("user_id")
      .eq("id", threadId)
      .maybeSingle()
    return (data as { user_id: string } | null)?.user_id ?? null
  } catch {
    return null
  }
}

/**
 * Anexa o gabarito cego à questão PENDENTE — só se ela ainda for a mesma.
 * Roda depois da resposta (fora do caminho crítico); se o aluno já respondeu
 * e a pendência mudou, não escreve nada.
 */
export async function attachAnswerKey(
  threadId: string,
  userId: string,
  question: string,
  sealed: string,
): Promise<boolean> {
  const { state, rowId } = await loadThreadState(threadId, userId)
  if (!state.pending || state.pending.question !== question) return false
  return saveThreadState(threadId, userId, { ...state, pending: { ...state.pending, answerKeySealed: sealed } }, rowId)
}
