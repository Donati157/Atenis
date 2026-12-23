// app/api/vnext/session/route.ts
//
// Endpoint de PRODUÇÃO do Runtime pedagógico vNext — conectado à UI
// principal em /dashboard/estudar. Diferente do /api/vnext/tutor
// (dev-only, MockProvider + fixtures), este usa OpenAI direto
// (gpt-4o-mini) e exige autenticação Supabase.
//
// Persistência: o estado vive em learning_topic_state (migration 032) via
// SupabaseLearningStore. O cliente NÃO manda mais `priorState` — antes ele
// reenviava o state inteiro e o Runtime confiava nele, o que colocava
// mastery, attempts e answeredSuccessfully sob controle do browser. Agora
// o servidor é dono do estado e o refresh não apaga a sessão.
//
// Avaliação: DeterministicAnswerEvaluator compara a resposta do aluno com
// o `expectedAnswer` do banco, no servidor. O evento `answer` carrega só o
// TEXTO da resposta — o cliente não declara acerto.
//
// Provider: OpenAIProvider ativado. Requer OPENAI_API_KEY no ambiente.
// Rota falha graciosamente com 503 se a chave não estiver presente.
//
// Anti-vazamento: `sanitizeOutput` remove `expectedAnswer` e o state
// interno antes de serializar. O output bruto do Runtime carrega a Question
// completa, então serializá-lo inteiro entregava o gabarito ao DevTools.

import { vnextSessionEnabled } from "@/lib/skill/legacy-paths"
import { NextResponse } from "next/server"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { SystemClock } from "@/lib/vnext/clock"
import { CounterIdGenerator } from "@/lib/vnext/ids"
import { MethodEngine } from "@/lib/vnext/engine"
import { createGateway } from "@/lib/vnext/gateway"
import { OpenAIProvider } from "@/lib/vnext/gateway/providers/openai"
import { analyze } from "@/lib/vnext/critic"
import { Runtime } from "@/lib/vnext/runtime"
import {
  DeterministicQuestionSelector,
  InMemoryQuestionBank,
} from "@/lib/vnext/questions"
import { InMemorySourceRegistry } from "@/lib/vnext/knowledge"
import { InMemoryMisconceptionRegistry } from "@/lib/vnext/misconceptions"
import { loadDatasetFor } from "@/lib/vnext/datasets/registry"
import { SupabaseLearningStore } from "@/lib/vnext/learning/supabase-store"
import { DeterministicAnswerEvaluator } from "@/lib/vnext/evaluator/deterministic"
import { recordEvidence } from "@/lib/adaptive/evidence"
import { sanitizeOutput } from "@/lib/vnext/runtime/sanitize-output"
import type { RuntimeOutput } from "@/lib/vnext/runtime/types"

export const maxDuration = 60
export const dynamic = "force-dynamic"

const contextSchema = z.object({
  subject: z.string().min(1).max(60),
  grade: z.string().min(1).max(16).optional(),
  schoolStage: z.string().min(1).max(40).optional(),
})

// O evento `answer` NÃO aceita mais `correct`. Antes o cliente declarava
// o próprio acerto e o Runtime usava isso via `trustedEvaluation`. Agora o
// aluno manda só o TEXTO da resposta e quem julga é o
// DeterministicAnswerEvaluator, no servidor, contra o expectedAnswer do
// banco. `strategyUsed` também saiu: o servidor já sabe qual estratégia
// está ativa pelo state.
const studentEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start") }),
  z.object({ kind: z.literal("confused"), text: z.string().max(4000).optional() }),
  z.object({
    kind: z.literal("answer"),
    text: z.string().min(1).max(8000),
  }),
  z.object({ kind: z.literal("self-report-ready") }),
])

// `priorState` saiu do contrato. O estado agora vive em
// learning_topic_state (032) e é carregado pelo SupabaseLearningStore.
// Antes o cliente reenviava o state inteiro e o Runtime confiava nele
// (runtime/index.ts:240-241), o que deixava mastery, attempts,
// answeredSuccessfully e verifyPassStreak sob controle do browser.
const requestSchema = z.object({
  topic: z.string().min(1).max(128),
  message: z.string().max(8000).default(""),
  studentEvent: studentEventSchema.nullish(),
  context: contextSchema,
})

export async function POST(request: Request) {
  // Caminho pedagógico fora da constituição (skill v1.8): desligado por
  // padrão. Ver lib/skill/legacy-paths.ts.
  if (!vnextSessionEnabled()) {
    return NextResponse.json({ error: "not-enabled" }, { status: 404 })
  }
  // Auth Supabase — só usuário logado.
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  // OpenAI key presence check — falha claro se faltar (evita 500 opaco).
  if (!process.env.OPENAI_API_KEY?.trim()) {
    return NextResponse.json(
      { error: "openai-key-missing" },
      { status: 503 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid-json" }, { status: 400 })
  }

  const parsed = requestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid-input", issues: parsed.error.issues },
      { status: 400 },
    )
  }

  try {
    const output = await runTick(user.id, parsed.data)
    return NextResponse.json({ output: sanitizeOutput(output) })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return NextResponse.json(
      { error: "runtime-error", message },
      { status: 500 },
    )
  }
}

interface TickInput {
  topic: string
  message: string
  studentEvent?: z.infer<typeof studentEventSchema> | null
  context: z.infer<typeof contextSchema>
}

async function runTick(studentId: string, input: TickInput) {
  const gateway = createGateway({ defaultProviderId: "openai" })
  gateway.register(
    new OpenAIProvider({ modelId: "gpt-4o-mini", activated: true }),
  )

  const sourceRegistry = new InMemorySourceRegistry()
  const misconceptionRegistry = new InMemoryMisconceptionRegistry()
  const bank = new InMemoryQuestionBank(sourceRegistry, misconceptionRegistry)
  const dataset = await loadDatasetFor(
    input.context.subject,
    input.topic,
    sourceRegistry,
    bank,
    misconceptionRegistry,
  )
  const selector = new DeterministicQuestionSelector(bank)
  const store = new SupabaseLearningStore()

  const runtime = new Runtime({
    gateway,
    engine: new MethodEngine(),
    store,
    clock: new SystemClock(),
    ids: new CounterIdGenerator(),
    criticAnalyze: (r) => analyze(r),
    questionBank: bank,
    questionSelector: selector,
    requireQuestion: true,
    misconceptionRegistry,
    // Evaluator determinístico: compara a resposta com o expectedAnswer
    // do banco. É o que torna o veredito confiável sem o cliente declarar.
    evaluator: new DeterministicAnswerEvaluator(bank),
  })

  // Estado ANTES do tick, pra detectar se este tick produziu uma
  // tentativa nova (e portanto evidência).
  const before = await store.load(studentId, input.topic)
  const attemptsBefore = before?.attempts.length ?? 0
  const pendingQuestionId = before?.pendingQuestionId ?? null

  // `answerContext` é o que habilita o caminho do evaluator em
  // evaluate-answer.ts:150. Sem ele, com evaluator injetado, o Runtime
  // aborta com "answer-context-required" — de propósito.
  const answerContext =
    input.studentEvent?.kind === "answer" && pendingQuestionId
      ? { question: input.message || "", questionId: pendingQuestionId }
      : null

  const output = await runtime.tick({
    studentId,
    topic: input.topic,
    message: input.message,
    studentEvent: toEngineEvent(input.studentEvent) as never,
    answerContext,
    context: input.context as never,
  })

  await maybeRecordEvidence({
    studentId,
    topic: input.topic,
    subject: input.context.subject,
    datasetTopic: dataset.topic,
    output,
    attemptsBefore,
  })

  return output
}

/**
 * Converte o evento da rota pro formato do engine. O `correct` que o
 * engine espera em `answer` é preenchido com `false` porque o Runtime só
 * o consome no caminho `trustedEvaluation`, que NÃO está habilitado —
 * quem decide é o evaluator. `strategyUsed` vem do state no servidor.
 */
function toEngineEvent(ev: z.infer<typeof studentEventSchema> | null | undefined) {
  if (!ev) return null
  if (ev.kind === "answer") {
    return { kind: "answer", correct: false, strategyUsed: "worked_example", text: ev.text }
  }
  return ev
}

/**
 * Registra evidência quando este tick produziu uma tentativa avaliada.
 *
 * A chave de idempotência usa o índice da tentativa: reenviar a mesma
 * resposta não move a caixa Leitner duas vezes.
 */
async function maybeRecordEvidence(args: {
  studentId: string
  topic: string
  subject: string
  datasetTopic: string
  output: RuntimeOutput
  attemptsBefore: number
}) {
  const { output, attemptsBefore } = args
  const attempts = output.state.attempts
  if (attempts.length <= attemptsBefore) return

  const last = attempts[attempts.length - 1]
  // `partial` e tentativas sem veredito claro não viram evidência.
  // Conversar sobre um assunto não é demonstrar domínio dele.
  if (last.outcome !== "success" && last.outcome !== "failure") return
  // `confused` é sinal pedagógico, não avaliação de resposta.
  if (last.eventKind !== "answer") return

  try {
    await recordEvidence({
      userId: args.studentId,
      subject: args.subject,
      topic: args.datasetTopic || args.topic,
      correct: last.outcome === "success",
      confidence: 1,
      source: "study-session",
      evidenceKey: `study:${args.studentId}:${args.topic}:${last.questionId ?? "none"}:${attempts.length}`,
      sessionId: args.topic,
      questionId: last.questionId,
      detail: `Sessão guiada, fase ${last.methodPhase}, estratégia ${last.strategy}.`,
    })
  } catch {
    // Evidência é efeito colateral: falhar aqui não pode derrubar a
    // resposta pedagógica que o aluno já recebeu.
  }
}
