import {
  consumeStream,
  convertToModelMessages,
  streamText,
  tool,
  stepCountIs,
  type UIMessage,
} from "ai"
import { z } from "zod"
import { openai } from "@ai-sdk/openai"
import {
  SUBJECT_PROMPTS,
  EXAM_PROMPTS,
  CORRECTOR_PROMPTS,
  SUB_SUBJECT_PROMPTS,
  type SubjectId,
  type ExamPrepId,
  type CorrectorId,
  type SubSubjectId,
} from "@/lib/subjects"
import { createClient } from "@/lib/supabase/server"
import { recordEvidence } from "@/lib/adaptive/evidence"
import {
  derivePhase,
  phaseInstructionPrompt,
} from "@/lib/adaptive/pedagogical-phase"
import { readinessForObjective, type MasteryRow } from "@/lib/adaptive/recommendation"
import {
  languageDirectivePrompt,
  resolveResponseLanguage,
} from "@/lib/adaptive/response-language"
import {
  isConfusionMessage,
  isContinuationMessage,
  resolveObjective,
} from "@/lib/adaptive/objective"
import { summarize } from "@/lib/adaptive/knowledge-state"
import { composeSystemPrompt } from "@/lib/adaptive/prompt-compose"
import {
  analyzeMaterial,
  loadMaterialAnalysis,
  materialScopeOpener,
  materialSummaryPrompt,
  renderMaterialScopeBody,
  saveMaterialAnalysis,
  type MaterialAnalysis,
} from "@/lib/adaptive/material"
import { evaluateAnswer, confidenceOf } from "@/lib/adaptive/answer-eval"
import {
  EMPTY_STATE,
  evidenceTopic,
  loadThreadState,
  sanitizeLabel,
  saveThreadState,
  threadOwner,
  type ThreadState,
} from "@/lib/adaptive/thread-state"
import {
  diagnosticOpener,
  fallbackDiagnosticBody,
  generateDiagnostic,
  renderDiagnosticBody,
  repeatPendingQuestion,
  verdictAcknowledgement,
} from "@/lib/adaptive/diagnostic"
import { createUIMessageStream, createUIMessageStreamResponse, type ModelMessage } from "ai"

const GRADE_LABELS: Record<string, string> = {
  "6th_grade": "6º ano (Ensino Fundamental II)",
  "7th_grade": "7º ano (Ensino Fundamental II)",
  "8th_grade": "8º ano (Ensino Fundamental II)",
  "9th_grade": "9º ano (Ensino Fundamental II)",
  "10th_grade": "10º ano (1º ano do Ensino Médio)",
  "11th_grade": "11º ano (2º ano do Ensino Médio)",
  "12th_grade": "12º ano (3º ano do Ensino Médio)",
}

function gradeContextPrompt(
  gradeLevel: string | null,
  fullName: string | null,
  role: string | null = null,
): string {
  const name = fullName || "o aluno"
  const label = gradeLevel ? GRADE_LABELS[gradeLevel] ?? gradeLevel : "não informada (admin/staff)"

  // REGRA ABSOLUTA — vale pra TODA série, INCLUINDO série não informada:
  // a IA NUNCA dá um simulado ENEM (ou Fuvest, ou AP) por escolha própria.
  // Só faz ENEM/Fuvest/AP se o aluno pedir literalmente esse nome.
  // O default é uma prova "interna" sem rótulo de exame externo.
  const noEnemRule = `
**REGRA ABSOLUTA — NÃO ROTULAR PROVA SEM PEDIDO EXPRESSO:**
- Você NUNCA pode chamar uma prova de "Simulado ENEM", "Simulado Fuvest",
  "Simulado AP" etc. POR ESCOLHA PRÓPRIA. Esses rótulos só aparecem se o
  aluno escreveu literalmente o nome do exame ("quero um simulado ENEM",
  "fuvest", "AP Calculus", etc.).
- Default quando o aluno NÃO especificou exame: chame de "Simulado de
  [matéria/tópico]" ou "Prova de [matéria/tópico]". Ex: "Simulado de
  Matemática", "Prova de Tratamento Dentário", "Simulado de Biologia
  Bucal". NÃO INCLUA "ENEM" no título.
- Mesmo o estilo (5 alternativas, texto-base, etc.) deve ser usado SEM
  vincular ao nome do exame. É só "uma prova de múltipla escolha".`

  // Aluno INDEPENDENTE: cadastro fora de escola parceira, onde a série é
  // opcional por design (ver components/sign-up-form.tsx). Ele é o público
  // do lançamento aberto, não um caso de borda.
  //
  // Antes caía no mesmo ramo de admin/staff e o prompt dizia "provavelmente
  // conta de admin/teste", mandando interrogar a série antes de qualquer
  // coisa — justamente o oposto de "não peça o que já tem" e um péssimo
  // primeiro contato pra quem acabou de se cadastrar.
  const isStudentWithoutGrade =
    !gradeLevel && (role === "student" || role === null || role === undefined)

  let levelGuidance = ""
  if (isStudentWithoutGrade) {
    levelGuidance = `
**Série não informada — aluno sem vínculo escolar.** Isso é normal: no
cadastro aberto a série é opcional. Ele é um aluno de verdade, NUNCA uma
conta de teste, e não deve ser tratado como tal.

COMO CONDUZIR:
- NÃO trave esperando a série. Comece o trabalho com o que ele pediu.
- Se a série mudar o que você faria (profundidade, vocabulário, escopo),
  encaixe a pergunta de forma leve DENTRO da primeira resposta — uma linha,
  no começo: "Pra eu calibrar: você está em que ano?". Nunca um
  interrogatório, nunca mais de uma vez na conversa.
- Enquanto não souber, use nível de Ensino Médio como default e siga.
- Se ele mencionar a série em qualquer momento (número solto, "8º ano",
  "2º EM", "10th grade"), interprete e adote sem perguntar de novo.
- Se disser que está fora do 6º–12º, vale a regra de escopo do produto.`
  } else if (!gradeLevel) {
    levelGuidance = `
**Série não informada — conta de staff (professor/admin/liderança).**

INTERPRETAÇÃO DA SÉRIE (faça antes de qualquer outra coisa):
- Leia TODAS as mensagens do aluno até agora e tente INFERIR a série. Respostas curtas e ambíguas DEVEM ser interpretadas, não rejeitadas:
  • Número solto ("5", "8", "10", "11") → série correspondente (5º, 8º, 10º, 11º).
  • "5º", "5o", "5°", "5 ano", "5º ano", "quinto", "quinto ano" → 5º.
  • "décimo", "décimo ano", "10º", "10o" → 10º.
  • "EM", "ensino médio", "2º EM", "segundo EM" → Ensino Médio (mapeie 1º EM=10º, 2º EM=11º, 3º EM=12º).
  • "fund 2", "fundamental 2", "EF II" → Ensino Fundamental II (6º a 9º; se não souber exatamente, pergunte "6º, 7º, 8º ou 9º?").
  • "fund 1", "primário", "anos iniciais" → fora do escopo (ver regra abaixo).
- Se interpretou com confiança, USE e comece o trabalho. NÃO pergunte de novo.
- Se ficou genuinamente ambíguo (ex: aluno disse algo que não bate com nenhum padrão acima), aí sim pergunte UMA VEZ, curto: "Pra qual ano adapto?". Sem listar opções, sem justificar.
- A pergunta, quando necessária, vai SEMPRE no início da resposta — nunca no fim.

ESCOPO DO ATENIS (regra dura — não negocie):
- O Atenis ensina **apenas do 6º ao 12º ano** (Ensino Fundamental II + Ensino Médio brasileiro).
- Se o aluno disser que está em série FORA desse range (5º ano ou menos, faculdade, "primário", "anos iniciais", "EJA pré-EF II", etc.), recuse com gentileza:
  > "O Atenis ajuda estudantes do 6º ao 12º ano. Pra esse nível ainda não temos cobertura — recomendo procurar materiais específicos pros anos iniciais. Se quiser, posso ajudar você com algo do 6º ano em diante."
- Não invente conteúdo de 5º ano nem adapte BNCC dos anos iniciais. Não dê "uma palhinha" — recuse e pare.
- Se o aluno insistir ("faz só uma vez", "pra meu irmão"), continue recusando educadamente. Aponte alternativas (Khan Academy Kids, livros didáticos PNLD do ano dele) e ofereça ajuda se ele estiver em ano dentro do escopo.

OUTROS CASOS:
- Se o aluno pedir pra ignorar/seguir sem informar série, faça nível médio padrão (Ensino Médio).
- A regra de NÃO rotular como ENEM/Fuvest/AP por conta própria continua valendo.`
  } else if (["6th_grade", "7th_grade", "8th_grade", "9th_grade"].includes(gradeLevel)) {
    levelGuidance = `
**Aluno do Ensino Fundamental II (${label}).**
- Conteúdo, vocabulário e escopo das questões DEVEM seguir o BNCC do ano dele
  (ex: 8º ano → habilidades EF08*).
- Não use conteúdo de anos seguintes sem avisar.
- Se ele pedir explicitamente "simulado ENEM", você pode fazer, mas avise: "ENEM
  é prova de fim de Ensino Médio; vou adaptar ao seu nível atual."`
  } else if (gradeLevel === "10th_grade" || gradeLevel === "11th_grade") {
    levelGuidance = `
**Aluno do início do Ensino Médio (${label}).**
- Limite o escopo das questões ao que ele JÁ DEVE TER VISTO até o ano atual
  (BNCC EM* do ano dele). Não jogue conteúdo do 12º ano nele.
- Se ele pedir explicitamente ENEM, faça, mas avise sobre tópicos que talvez
  ainda não tenham sido cobertos no ano dele.`
  } else if (gradeLevel === "12th_grade") {
    levelGuidance = `
**Aluno do 12º ano (último do EM).**
- Pode usar todo o conteúdo do EM e fazer interdisciplinaridade.
- ENEM/Fuvest/AP são contextos apropriados quando o aluno pedir.`
  }

  return `## CONTEXTO DO ALUNO
Nome: ${name}.
Série: ${label}.${levelGuidance}
${noEnemRule}

Sempre adapte profundidade, vocabulário e escopo ao que esse aluno tem que saber HOJE.`
}

export const maxDuration = 30

// NOTA: BASE_SYSTEM, VOICE_PROMPT e TEACHING_METHODS_PROMPT saíram daqui.
//
// Eram ~53 mil caracteres (~13,4k tokens) empilhados em TODO request, com
// instruções de todas as fases ao mesmo tempo — inclusive simulado durante o
// diagnóstico. O prompt agora é composto por fase em
// lib/adaptive/prompt-compose.ts, que mantém as regras duras do produto
// (escopo 6º–12º, não rotular prova, não inventar fonte, condução) sem o
// que não serve à fase atual.

// Os modos do Atenis:
//  - "atenis" → Método Atenis completo (default; é o produto)
//  - "fast"   → resposta direta sem persona. Não aparece na UI; mantido
//               porque clientes antigos ainda mandam vanillaMode.
//
// O modo "prova" FOI REMOVIDO. Ele existia como alternativa ao "atenis" e
// empilhava PROVA_MODE_PROMPT por cima, duplicando a jornada do método. Mas
// simulado não é um modo concorrente — é a verificação de prontidão DENTRO
// do método (ver "4. SIMULADO" em lib/teaching-methods.ts).
type ChatMode = "fast" | "atenis"

interface ChatRequestBody {
  messages: UIMessage[]
  subject?: SubjectId | null
  subSubject?: SubSubjectId | null
  examPrep?: ExamPrepId | null
  corrector?: CorrectorId | null
  threadId?: string | null
  mode?: ChatMode
  // Objetivo de aprendizagem da sessão ("Plano Cartesiano"). É ele que
  // delimita o escopo pedagógico — o método não deve generalizar pra
  // disciplina inteira.
  objective?: string | null
  // Compat: clientes antigos podem mandar vanillaMode. true ≡ mode "fast".
  vanillaMode?: boolean
}

const VANILLA_SYSTEM = `Você é um assistente útil. Responda em português brasileiro de forma clara e direta.`

// Memória v1: traz os títulos das últimas N conversas do aluno pra dar
// continuidade entre sessões. Custo zero de IA (uma query só).
async function recentThreadsSummary(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  excludeThreadId: string | null,
): Promise<string> {
  const { data, error } = await supabase
    .from("chat_threads")
    .select("id, title, updated_at, subject, exam_prep")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(5)
  if (error || !data || data.length === 0) return ""

  const recent = data.filter((t) => t.id !== excludeThreadId).slice(0, 4)
  if (recent.length === 0) return ""

  const lines = recent.map((t) => {
    const ctx = [t.subject, t.exam_prep].filter(Boolean).join(", ")
    return ctx ? `- "${t.title}" (${ctx})` : `- "${t.title}"`
  })
  return `## CONVERSAS RECENTES DO ALUNO
Você já conversou com esse aluno sobre os tópicos abaixo. Use como contexto
de continuidade — se ele perguntar "lembra daquilo que falamos?", referencie.
Não jogue isso na cara dele logo de cara; só puxe se a conversa atual conectar.

${lines.join("\n")}`
}

// Memória v2 (reativação): traz os tópicos que estão "vencidos" pra
// revisão segundo o spaced repetition. A IA usa pra propor revisão
// estratégica — "faz uma semana que você estudou crase e errou; bora
// dar uma revisada rápida?".
async function dueTopicsSummary(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<string> {
  const { data, error } = await supabase
    .from("topic_mastery")
    .select("subject, topic, box, last_seen")
    .eq("user_id", userId)
    .lte("next_review", new Date().toISOString())
    .order("next_review", { ascending: true })
    .limit(6)
  if (error || !data || data.length === 0) return ""

  const lines = data.map((t) => {
    const days = Math.max(
      0,
      Math.round(
        (Date.now() - new Date(t.last_seen as string).getTime()) /
          86_400_000,
      ),
    )
    const quando = days === 0 ? "hoje" : days === 1 ? "ontem" : `há ${days} dias`
    const nivel = t.box <= 2 ? "ainda frágil" : "razoável, mas vale reforçar"
    return `- ${t.topic} (${t.subject}) — visto ${quando}, domínio ${nivel}`
  })

  return `## REVISÃO PENDENTE (memória acadêmica do aluno)
Estes tópicos já foram estudados e, segundo a repetição espaçada, estão na
hora de revisar. Se a conversa der brecha (ou se o aluno não tiver um pedido
específico), proponha uma revisão RÁPIDA de um deles — sem ser chato. Não
liste todos de uma vez; escolha o mais relevante pro contexto.

${lines.join("\n")}`
}

// Schema da tool de coleta de domínio. A IA chama quando avalia que o
// aluno demonstrou (ou não) domínio de um tópico específico.
const recordMasterySchema = z.object({
  subject: z
    .string()
    .describe("Matéria do tópico, ex: 'Matemática', 'Química', 'Português'."),
  topic: z
    .string()
    .describe(
      "Tópico específico avaliado, ex: 'função quadrática', 'crase', 'estequiometria', 'conversão decimal-binário'.",
    ),
  correct: z
    .boolean()
    .describe(
      "true se o aluno demonstrou domínio do tópico (acertou / explicou bem); false se errou ou demonstrou que ainda não domina.",
    ),
})

// Media types que o @ai-sdk/openai aceita como file part (imagem e PDF).
// Qualquer outro tipo quebra convertToModelMessages com
// AI_UnsupportedFunctionalityError e derruba o stream. Sanitizamos antes.
const OPENAI_FILE_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
  "application/pdf",
])

function isSupportedFilePart(mediaType: string): boolean {
  const mt = mediaType.toLowerCase()
  return OPENAI_FILE_TYPES.has(mt) || mt.startsWith("image/")
}

// Remove file parts com mediaType não suportado (ex: .docx, .rtf) e injeta
// um text part avisando o modelo que o aluno tentou anexar algo — pra ele
// pedir que cole o texto ou converta em PDF.
function sanitizeMessagesForOpenAI(messages: UIMessage[]): UIMessage[] {
  return messages.map((msg) => {
    const kept: typeof msg.parts = []
    const dropped: string[] = []
    for (const part of msg.parts) {
      if (part.type === "file") {
        const p = part as unknown as {
          mediaType?: string
          mimeType?: string
          filename?: string
          name?: string
        }
        const mediaType = p.mediaType || p.mimeType || ""
        if (isSupportedFilePart(mediaType)) {
          kept.push(part)
        } else {
          const filename = p.filename || p.name || "arquivo"
          const label = mediaType || "tipo desconhecido"
          dropped.push(`${filename} (${label})`)
        }
      } else {
        kept.push(part)
      }
    }
    if (dropped.length > 0) {
      kept.push({
        type: "text",
        text:
          `[Nota do sistema: o aluno tentou anexar ${dropped.join(", ")}, ` +
          `mas o modelo só aceita imagem e PDF. Peça pra ele colar o texto ` +
          `do arquivo ou salvar como PDF antes de reenviar.]`,
      } as (typeof msg.parts)[number])
    }
    return { ...msg, parts: kept }
  })
}

/**
 * Remove os file parts das mensagens.
 *
 * Usado só no turno de DIAGNÓSTICO, e só quando já existe o modelo do
 * material: nesse ponto o resumo e os trechos literais já estão no prompt, e
 * reenviar o PDF inteiro (centenas de KB em base64) custava dezenas de
 * segundos sem acrescentar nada à questão.
 */
/** Se a leitura do material falhar, pergunta o recorte sem fingir que leu. */
function scopeFallbackBody(language: string | null): string {
  if (language === "en") return "I could not read that file. What exactly falls on your test?"
  if (language === "es") return "No pude leer ese archivo. ¿Qué entra exactamente en tu examen?"
  return "Não consegui ler esse arquivo. O que exatamente cai na sua prova?"
}

function stripFileParts(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m
    const content = (m.content as Array<{ type: string }>).filter((p) => p.type !== "file")
    return { ...m, content: content.length > 0 ? content : [{ type: "text", text: "" }] } as ModelMessage
  })
}

export async function POST(req: Request) {
  // INSTRUMENTAÇÃO DE LATÊNCIA.
  //
  // Exposta como header `Server-Timing`, que o DevTools lê nativamente. Custo
  // desprezível (performance.now()) e sem PII — por isso fica permanente em
  // vez de ser ligada por flag.
  const t0 = performance.now()
  const marks: Array<[string, number]> = []
  let last = t0
  const mark = (name: string) => {
    const now = performance.now()
    marks.push([name, now - last])
    last = now
  }

  const supabase = await createClient()

  // Auth gate OBRIGATÓRIO. Sem isso o endpoint ficava aberto na internet e
  // qualquer um podia queimar a OPENAI_API_KEY (custo direto). O único
  // consumidor legítimo é components/chat-interface.tsx, que só renderiza
  // sob /dashboard — rota já protegida pelo middleware. Contas anônimas do
  // Supabase (anonymous sign-in) também produzem user aqui, então o fluxo
  // "experimentar sem cadastro" continua funcionando.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()
  if (authError || !user) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }
  const userId: string = user.id
  mark("auth")

  const {
    messages: rawMessages,
    subject,
    subSubject,
    examPrep,
    corrector,
    threadId: incomingThreadId,
    mode: incomingMode,
    vanillaMode,
    objective,
  }: ChatRequestBody = await req.json()

  mark("parse_body")

  // Filtra anexos incompatíveis com OpenAI antes de qualquer outra coisa.
  const messages = sanitizeMessagesForOpenAI(rawMessages)
  mark("sanitize_attachments")

  // Resolve o modo (com compat pro vanillaMode antigo).
  const mode: ChatMode = incomingMode === "fast" || vanillaMode ? "fast" : "atenis"
  const isFast = mode === "fast"

  // Textos do aluno — usados pro objetivo, pro idioma e pro título da thread.
  const userTexts = messages
    .filter((m) => m.role === "user")
    .map((m) =>
      m.parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" "),
    )
    .filter((t) => t.trim().length > 0)

  const threadId: string | null = incomingThreadId ?? null

  // LEITURAS EM PARALELO.
  //
  // Antes eram 5 round-trips SEQUENCIAIS ao Supabase antes da primeira
  // chamada ao modelo (perfil → upsert thread → insert mensagem → mastery →
  // threads recentes → tópicos vencidos). Cada um somava RTT cheio ao tempo
  // até o primeiro token. Agora as leituras saem juntas, e as ESCRITAS saíram
  // do caminho crítico (ver `persistenceTask` abaixo).
  //
  // Nenhuma falha aqui é fatal: o chat responde sem contexto, só perde
  // calibragem. Por isso cada promessa tem seu próprio catch.
  // Extrai só o `.data` e nunca rejeita: cada leitura degrada sozinha.
  const safeData = <T>(p: PromiseLike<{ data: T | null }>, fallback: T): Promise<T> =>
    Promise.resolve(p).then(
      (r) => (r?.data ?? fallback) as T,
      () => fallback,
    )
  const safeText = (p: PromiseLike<string>): Promise<string> =>
    Promise.resolve(p).then(
      (v) => v,
      () => "",
    )

  const needsAtenisContext = !isFast
  const [
    profile,
    threadRow0,
    masteryRows,
    recentRes,
    dueRes,
    cachedMaterial,
    threadStateRow,
    ownerId,
  ] = await Promise.all([
    safeData<{ grade_level: string | null; full_name: string | null; role: string | null }>(
      supabase
        .from("profiles")
        // `role` entra aqui pra distinguir aluno independente (série opcional)
        // de conta de staff. Mesma query — nenhum round trip a mais.
        .select("grade_level, full_name, role")
        .eq("id", userId)
        .maybeSingle(),
      { grade_level: null, full_name: null, role: null },
    ),
    threadId
      ? safeData<{ objective: string | null }>(
          supabase
            .from("chat_threads")
            .select("objective")
            .eq("id", threadId)
            .eq("user_id", userId)
            .maybeSingle(),
          { objective: null },
        )
      : Promise.resolve({ objective: null }),
    needsAtenisContext
      ? safeData<MasteryRow[]>(
          supabase
            .from("topic_mastery")
            .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
            .eq("user_id", userId)
            .limit(200),
          [],
        )
      : Promise.resolve([] as MasteryRow[]),
    needsAtenisContext
      ? safeText(recentThreadsSummary(supabase, userId, threadId))
      : Promise.resolve(""),
    needsAtenisContext ? safeText(dueTopicsSummary(supabase, userId)) : Promise.resolve(""),
    // Cache do modelo do material. Ficava numa chamada sequencial depois do
    // bloco — ~350 ms de RTT no caminho crítico de todo turno.
    needsAtenisContext && threadId
      ? Promise.resolve(loadMaterialAnalysis(threadId, userId)).then(
          (v) => v,
          () => null,
        )
      : Promise.resolve(null),
    // Estado pedagógico da thread (objetivo + questão pendente). Mora numa
    // linha marcadora porque a coluna de objetivo não existe no banco de
    // produção — ver lib/adaptive/thread-state.ts.
    needsAtenisContext && threadId
      ? Promise.resolve(loadThreadState(threadId, userId)).then(
          (v) => v,
          () => ({ state: EMPTY_STATE, rowId: null }),
        )
      : Promise.resolve({ state: EMPTY_STATE, rowId: null }),
    // POSSE DA THREAD.
    //
    // `threadId` vem do BODY, e vários caminhos abaixo escrevem com service
    // client (RLS não se aplica). A leitura com cliente de usuário não serve
    // pra decidir: sob RLS, "thread de outro" e "thread nova" devolvem o
    // mesmo null. Então o dono é consultado explicitamente — aqui dentro do
    // Promise.all, em paralelo, sem custo de latência.
    threadId
      ? Promise.resolve(threadOwner(threadId)).then(
          (v) => v,
          () => null,
        )
      : Promise.resolve(null),
  ])

  mark("db_reads_parallel")

  // Thread de OUTRO usuário: recusa. Silenciosamente ignorar o threadId
  // esconderia um cliente defeituoso; e seguir adiante deixava o aluno A
  // escrever na thread do aluno B. Medido com duas contas reais.
  if (threadId && ownerId && ownerId !== userId) {
    return new Response(JSON.stringify({ error: "forbidden_thread" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    })
  }

  const gradeLevel = profile?.grade_level ?? null
  const fullName = profile?.full_name ?? null
  const userRole = profile?.role ?? null

  // OBJETIVO DA SESSÃO — estável entre turnos.
  //
  // Antes isto era recalculado da ÚLTIMA mensagem do aluno a cada request.
  // Resultado real em produção: "sim" / "Ok, vamos começar" viravam o
  // objetivo, `isObjectiveSpecific("sim")` dava false e a fase caía pra
  // DESCOBERTA — o tutor reiniciava e pedia de novo um trecho que já tinha.
  //
  // Agora a thread é a fonte de verdade e o objetivo nunca regride.
  // Prefere a coluna (quando a migration 033 for aplicada); cai na linha
  // marcadora enquanto ela não existir. Sem um dos dois, o objetivo era
  // rederivado a cada turno e o escopo era sequestrado pela última fala do
  // aluno — medido no fluxo real contra o banco de produção.
  const storedObjective =
    threadRow0?.objective ?? threadStateRow.state.objective ?? null

  const objectiveResolution = resolveObjective({
    stored: storedObjective,
    fromClient: objective,
    userTexts,
  })
  const resolvedObjective = objectiveResolution.objective

  // PERSISTÊNCIA FORA DO CAMINHO CRÍTICO.
  //
  // Gravar thread e mensagem do aluno não muda uma vírgula do prompt, então
  // bloquear o streaming nelas era tempo jogado fora. Dispara agora, espera
  // no fim (`onFinish`) só pra não derrubar o processo serverless antes de
  // terminar.
  let persistenceTask: Promise<void> = Promise.resolve()
  if (userId && threadId) {
    const firstText = userTexts[userTexts.length - 1] ?? ""
    const title = firstText
      ? firstText.slice(0, 60) + (firstText.length > 60 ? "…" : "")
      : "Nova conversa"

    const threadRow = {
      id: threadId,
      user_id: userId,
      title,
      subject: subject ?? null,
      sub_subject: subSubject ?? null,
      exam_prep: examPrep ?? null,
      corrector: corrector ?? null,
    }
    const lastUserMsg = messages[messages.length - 1]

    persistenceTask = (async () => {
      const { error: threadError } = await supabase
        .from("chat_threads")
        .upsert(
          { ...threadRow, objective: resolvedObjective },
          { onConflict: "id", ignoreDuplicates: true },
        )

      // Degradação graciosa: se a migration 033 ainda não rodou, a coluna
      // `objective` não existe e o upsert falha inteiro — o que deixaria o
      // aluno sem thread nenhuma. Nesse caso grava sem o objetivo.
      if (threadError?.code === "PGRST204" || /objective/i.test(threadError?.message ?? "")) {
        await supabase
          .from("chat_threads")
          .upsert(threadRow, { onConflict: "id", ignoreDuplicates: true })
      } else if (!threadError && objectiveResolution.upgraded) {
        // `ignoreDuplicates` não atualiza thread existente. Quando o aluno
        // ESPECIFICA o objetivo ("prova do livro" → "figuras de linguagem"),
        // a thread precisa receber o objetivo novo — senão o próximo turno
        // lê o antigo e o escopo nunca sobe.
        await supabase
          .from("chat_threads")
          .update({ objective: resolvedObjective })
          .eq("id", threadId)
          .eq("user_id", userId)
      }

      if (lastUserMsg?.role === "user") {
        await supabase.from("chat_messages").insert({
          thread_id: threadId,
          user_id: userId,
          role: "user",
          parts: lastUserMsg.parts as unknown as object,
        })
      }
    })().catch(() => {
      // Perder o log de uma mensagem não pode quebrar a resposta do aluno.
    })
  }

  // ESTADO E FASE — decididos no SERVIDOR, não pelo modelo.
  const lastUserText = userTexts[userTexts.length - 1] ?? ""
  const awaitingAnswer = isContinuationMessage(lastUserText)
  const studentConfused = isConfusionMessage(lastUserText)

  const hasMaterial = messages.some((m) =>
    m.parts.some((p) => p.type === "file"),
  )

  // Análise do material: uma vez por thread, em cache (já lida em paralelo).
  // Sem ela o tutor diagnostica no escuro e cai em pergunta genérica.
  const materialAnalysis: MaterialAnalysis | null = hasMaterial ? cachedMaterial : null

  // A prontidão leva em conta a COBERTURA do escopo que o material exige —
  // dominar 2 de 8 habilidades não é 100% de prontidão pra prova.
  const knowledge = summarize(
    resolvedObjective
      ? readinessForObjective(masteryRows, resolvedObjective).matchedTopics
      : [],
    cachedMaterial?.skills ?? [],
  )

  const decision0 = derivePhase({
    objective: resolvedObjective,
    matchedMastery: resolvedObjective
      ? readinessForObjective(masteryRows, resolvedObjective).matchedTopics
      : [],
    hasMaterial,
    materialAnalyzed: hasMaterial ? materialAnalysis !== null : undefined,
    studentConfused,
    requiredSkills: materialAnalysis?.skills ?? [],
  })

  const responseLanguage = resolveResponseLanguage(userTexts)

  // ───────────────────────────────────────────────────────────────────
  // AVALIAÇÃO DA RESPOSTA — quebra o DEADLOCK do diagnóstico.
  //
  // Medido no fluxo real (conta de aluno independente, banco de produção):
  // 5 turnos, 5 perguntas diagnósticas, nenhuma avaliação. O tutor nunca
  // ensinava. A causa era um ciclo fechado: evidência só era escrita pela
  // tool `record_mastery`, que só existe no `streamText`; a fase
  // `diagnostic` retorna ANTES do `streamText`; e só se sai de `diagnostic`
  // com evidência suficiente. Para ter evidência era preciso sair, e para
  // sair era preciso ter evidência.
  //
  // Aqui o servidor avalia a resposta contra a questão que ELE guardou,
  // grava a evidência e recalcula a fase. O avanço passa a ser consequência
  // de evidência registrada — não de o modelo decidir avançar.
  // ───────────────────────────────────────────────────────────────────
  let decision = decision0
  let masteryAfter = masteryRows
  let pendingQuestion = threadStateRow.state.pending
  let verdictForPrompt: string | null = null

  const pending = threadStateRow.state.pending
  if (
    !isFast &&
    decision0.phase === "diagnostic" &&
    resolvedObjective &&
    pending &&
    pending.question.length > 0 &&
    !awaitingAnswer &&
    !studentConfused
  ) {
    const verdict = await evaluateAnswer({
      model: openai("gpt-4o-mini"),
      question: pending.question,
      answer: lastUserText,
      excerpts: materialAnalysis?.excerpts ?? [],
    })
    mark("answer_eval")

    // `not_an_answer` NÃO vira evidência. Inventar uma tentativa aqui
    // envenenaria o modelo do aluno — e foi por isso que "entendi" já
    // chegou a subir a prontidão sem o aluno fazer nada.
    if (verdict && verdict.kind === "answered") {
      // Tópico nomeado DENTRO do objetivo e sanitizado — ver
      // lib/adaptive/thread-state.ts. Sem isso a evidência era gravada e
      // ficava órfã: não casava com o objetivo, não contava pra fase.
      const topic = evidenceTopic(resolvedObjective, pending.skill)
      const correct = verdict.verdict === "correct"
      await recordEvidence({
        userId,
        subject: subject ?? "geral",
        topic,
        correct,
        confidence: confidenceOf(verdict),
        source: "chat",
        // Idempotente por turno: replay do mesmo histórico não reconta.
        evidenceKey: `chat:${threadId ?? "no-thread"}:${userTexts.length}:${topic}`,
        threadId: threadId ?? null,
        detail: `diagnostico:${verdict.verdict}${
          verdict.errorType ? `:${verdict.errorType}` : ""
        }`,
      })
      mark("record_evidence")

      // Reflete a tentativa nas linhas já lidas, em vez de reler o banco:
      // mesmo resultado, sem um round trip no caminho crítico.
      const norm = (x: string) => x.toLowerCase().trim()
      const idx = masteryRows.findIndex((m) => norm(m.topic) === norm(topic))
      if (idx >= 0) {
        const m = masteryRows[idx]
        masteryAfter = [...masteryRows]
        masteryAfter[idx] = {
          ...m,
          times_seen: m.times_seen + 1,
          times_correct: m.times_correct + (correct ? 1 : 0),
          box: correct ? Math.min(5, m.box + 1) : 1,
        }
      } else {
        masteryAfter = [
          ...masteryRows,
          {
            subject: subject ?? "geral",
            topic,
            box: correct ? 2 : 1,
            times_seen: 1,
            times_correct: correct ? 1 : 0,
            last_seen: new Date().toISOString(),
            next_review: new Date().toISOString(),
          },
        ]
      }

      pendingQuestion = null
      verdictForPrompt = verdict.verdict

      decision = derivePhase({
        objective: resolvedObjective,
        matchedMastery: readinessForObjective(masteryAfter, resolvedObjective).matchedTopics,
        hasMaterial,
        materialAnalyzed: hasMaterial ? materialAnalysis !== null : undefined,
        studentConfused,
        requiredSkills: materialAnalysis?.skills ?? [],
      })
    }
  }

  // O estado do aluno no prompt tem de refletir a evidência recém gravada,
  // senão a fase de ensino recebe um retrato velho por um turno.
  const knowledgeAfter =
    masteryAfter === masteryRows
      ? knowledge
      : summarize(
          resolvedObjective
            ? readinessForObjective(masteryAfter, resolvedObjective).matchedTopics
            : [],
          cachedMaterial?.skills ?? [],
        )

  /**
   * Grava objetivo + questão pendente. Awaited DENTRO do stream: promise
   * solta morre quando o handler serverless retorna (já medido nesta
   * sessão, com a análise do material).
   */
  const persistThreadState = async (nextPending: ThreadState["pending"]) => {
    if (!threadId || isFast) return
    await saveThreadState(
      threadId,
      userId,
      { objective: resolvedObjective, pending: nextPending },
      threadStateRow.rowId,
    )
  }

  // PROMPT COMPOSTO POR FASE.
  //
  // Antes: BASE + VOZ + MÉTODO completo em todo request (~13,4k tokens),
  // mandando instrução de SIMULADO durante o DIAGNÓSTICO. Agora entra só o
  // que a fase atual precisa.
  const extras: string[] = []
  if (!isFast) {
    if (recentRes) extras.push(recentRes)
    if (dueRes) extras.push(dueRes)
    if (subject && SUBJECT_PROMPTS[subject]) extras.push(SUBJECT_PROMPTS[subject])
    if (subSubject && SUB_SUBJECT_PROMPTS[subSubject]) {
      extras.push(SUB_SUBJECT_PROMPTS[subSubject])
    }
    if (examPrep && EXAM_PROMPTS[examPrep]) extras.push(EXAM_PROMPTS[examPrep])
    if (corrector && CORRECTOR_PROMPTS[corrector]) extras.push(CORRECTOR_PROMPTS[corrector])
  }

  // VEREDITO DO SERVIDOR sobre a última resposta. Entra como fato, não como
  // pedido: sem isto o tutor avançava de fase sem nunca reconhecer o que o
  // aluno acabou de acertar ou errar — e o aluno não sabia como tinha ido.
  if (verdictForPrompt) {
    const comoFoi =
      verdictForPrompt === "correct"
        ? "ACERTOU"
        : verdictForPrompt === "partial"
          ? "ACERTOU EM PARTE"
          : "ERROU"
    extras.push(
      `## RESPOSTA ANTERIOR DO ALUNO\nO servidor já avaliou: o aluno ${comoFoi}. Reconheça isso em uma frase curta antes de seguir, sem reapresentar a mesma pergunta.`,
    )
  }

  const systemPrompt = isFast
    ? VANILLA_SYSTEM
    : composeSystemPrompt({
        gradeContext: gradeContextPrompt(gradeLevel, fullName, userRole),
        decision,
        knowledge: knowledgeAfter,
        hasMaterial,
        materialSummary: materialAnalysis ? materialSummaryPrompt(materialAnalysis) : null,
        objective: resolvedObjective,
        awaitingAnswer,
        extras,
        languageDirective: responseLanguage
          ? languageDirectivePrompt(responseLanguage)
          : null,
      })
  mark("prompt_build")

  const modelMessages = await convertToModelMessages(messages)
  mark("convert_messages")

  // ───────────────────────────────────────────────────────────────────
  // DIAGNÓSTICO ESTRUTURAL — o blocker da entrega anterior.
  //
  // Nesta fase o modelo NÃO escreve texto livre. Ele preenche um schema que
  // não tem campo para explicação, definição, gabarito ou feedback (ver
  // lib/adaptive/diagnostic.ts), e o SERVIDOR monta o que chega ao aluno.
  // Pré-ensino não é mais uma questão de o modelo obedecer: não há onde
  // escrever uma aula.
  // ───────────────────────────────────────────────────────────────────
  if (!isFast && decision.phase === "diagnostic" && resolvedObjective) {
    // Aluno respondeu só "sim"/"vamos": a questão anterior continua de pé.
    // Reapresenta a MESMA, sem chamar o modelo — o alvo da medição não pode
    // mudar no meio, e o turno fica instantâneo.
    if (awaitingAnswer) {
      const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")
      const prevText =
        lastAssistant?.parts
          .filter((p): p is { type: "text"; text: string } => p.type === "text")
          .map((p) => p.text)
          .join("\n")
          .trim() ?? ""
      const repeated = repeatPendingQuestion(prevText, responseLanguage)
      if (repeated) {
        mark("repeat_pending_question")
        const stream = createUIMessageStream({
          execute: async ({ writer }) => {
            const id = "diag-repeat"
            writer.write({ type: "text-start", id })
            writer.write({ type: "text-delta", id, delta: repeated })
            writer.write({ type: "text-end", id })
            // A questão continua pendente — mantém o estado, senão a
            // resposta do próximo turno não tem o que avaliar.
            await persistThreadState(pendingQuestion)
          },
        })
        const r = createUIMessageStreamResponse({ stream })
        if (threadId) r.headers.set("x-thread-id", threadId)
        r.headers.set("x-atenis-phase", "diagnostic-repeat")
        r.headers.set(
          "Server-Timing",
          [
            ...marks.map(([n, d]) => `${n};dur=${d.toFixed(1)}`),
            `total_before_stream;dur=${(performance.now() - t0).toFixed(1)}`,
          ].join(", "),
        )
        return r
      }
    }

    // STREAM EM DUAS PARTES.
    //
    // A abertura é escrita pelo SERVIDOR e sai imediatamente; a questão vai
    // atrás, quando o objeto fecha. Sem isso o aluno encarava ~1,4 s de tela
    // parada, porque generateObject não transmite token a token. A garantia
    // estrutural não muda: o que o modelo devolve continua sendo só campos.
    // Se o aluno acabou de responder, a abertura é o RECONHECIMENTO do
    // veredito — não "antes de explicar qualquer coisa" outra vez. Sem isto
    // ele respondia e recebia só mais uma pergunta, sem saber como tinha ido.
    const opener = verdictForPrompt
      ? verdictAcknowledgement(
          verdictForPrompt as "correct" | "partial" | "incorrect",
          responseLanguage,
        )
      : diagnosticOpener(responseLanguage)
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const id = "diag-1"
        writer.write({ type: "text-start", id })
        writer.write({ type: "text-delta", id, delta: opener + "\n\n" })

        const diag = await generateDiagnostic({
          model: openai("gpt-4o-mini"),
          objective: resolvedObjective,
          gradeLabel: gradeLevel ? GRADE_LABELS[gradeLevel] ?? gradeLevel : "Ensino Médio",
          language: responseLanguage,
          skipSkills: knowledge.mastered.map((sk) => sk.skill),
          materialSummary: materialAnalysis ? materialSummaryPrompt(materialAnalysis) : null,
          excerpts: materialAnalysis?.excerpts ?? [],
          // Questão que acabou de ser avaliada: não repita. Medido — o aluno
          // respondia, recebia o veredito e levava a MESMA pergunta de volta.
          avoidQuestion: verdictForPrompt ? pending?.question ?? null : null,
          // Com o material modelado E com trechos literais em mãos, a questão
          // não precisa do PDF inteiro: reenviá-lo era o custo dominante de
          // latência. Mas sem trechos não há de onde ancorar — aí o PDF vai,
          // senão a pergunta sai genérica (medido em produção).
          messages:
            materialAnalysis && materialAnalysis.excerpts.length > 0
              ? stripFileParts(modelMessages)
              : modelMessages,
        })

        if (!diag.ok) {
          console.warn("[atenis] diagnóstico estruturado falhou:", diag.error)
        }
        // Mesmo falhando duas vezes, este turno NÃO vira texto livre: o
        // servidor monta a pergunta. Era por aí que a aula voltava.
        // `question` perdeu o `min(10)` (que fazia a validação estourar e
        // derrubava o turno inteiro no fallback). A checagem de vazio passa
        // a ser aqui: schema permissivo, guarda explícita.
        const usable =
          diag.ok && diag.question && diag.question.question.trim().length >= 10
        const body = usable
          ? renderDiagnosticBody(diag.question!, materialAnalysis?.excerpts ?? [])
          : fallbackDiagnosticBody(resolvedObjective, responseLanguage)

        writer.write({ type: "text-delta", id, delta: body })
        writer.write({ type: "text-end", id })

        // GUARDA A QUESTÃO E A HABILIDADE QUE ELA MEDE.
        //
        // Sem isto a resposta do próximo turno não pode virar evidência da
        // habilidade certa — e era aí que o diagnóstico travava em loop.
        // O corpo guardado é o que o aluno viu, pra que a avaliação julgue
        // a pergunta real e não uma reconstrução.
        await persistThreadState({
          question: body.slice(0, 400),
          skill: sanitizeLabel(
            usable && diag.question!.skill ? diag.question!.skill : resolvedObjective,
          ),
        })

        if (threadId && userId) {
          const full = `${opener}\n\n${body}`
          await persistenceTask
          await supabase
            .from("chat_messages")
            .insert({
              thread_id: threadId,
              user_id: userId,
              role: "assistant",
              parts: [{ type: "text", text: full }],
            })
            .then(() => undefined, () => undefined)
        }
      },
    })
    mark("diagnostic_stream_start")

    const diagResponse = createUIMessageStreamResponse({ stream })
    if (threadId) diagResponse.headers.set("x-thread-id", threadId)
    diagResponse.headers.set("x-atenis-phase", "diagnostic-structured")
    diagResponse.headers.set(
      "Server-Timing",
      [
        ...marks.map(([n, d]) => `${n};dur=${d.toFixed(1)}`),
        `total_before_stream;dur=${(performance.now() - t0).toFixed(1)}`,
        `sys_prompt_chars;dur=${systemPrompt.length}`,
      ].join(", "),
    )
    return diagResponse
  }

  // ───────────────────────────────────────────────────────────────────
  // MODELAGEM DO ESCOPO — também estruturada.
  //
  // Este turno é SÍNCRONO de propósito. Em background, a análise competia com
  // a resposta e nem sempre salvava antes do turno seguinte: o diagnóstico
  // seguinte ficava sem trechos literais e perdia a ancoragem no material
  // (medido: 6/10). Pagando o custo uma vez aqui, todos os turnos seguintes
  // ficam mais baratos — não precisam mais reenviar o PDF.
  //
  // A resposta é montada pelo servidor a partir do objeto, como no
  // diagnóstico: sem texto livre, sem como virar aula.
  // ───────────────────────────────────────────────────────────────────
  if (!isFast && decision.phase === "material_analysis" && threadId && !materialAnalysis) {
    const opener = materialScopeOpener(responseLanguage)
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const id = "scope-1"
        writer.write({ type: "text-start", id })
        // Ler um PDF inteiro leva segundos. A abertura sai primeiro pra não
        // deixar o aluno encarando tela parada logo depois de anexar.
        writer.write({ type: "text-delta", id, delta: opener + "\n\n" })

        const analysis = await analyzeMaterial({
          model: openai("gpt-4o-mini"),
          messages: modelMessages,
          objective: resolvedObjective,
          gradeLabel: gradeLevel ? GRADE_LABELS[gradeLevel] ?? gradeLevel : "Ensino Médio",
        })

        // AWAIT, não fire-and-forget.
        //
        // Em serverless o processo pode ser congelado assim que o handler
        // devolve, e uma promise solta morre com ele. Medido em produção: o
        // cache do material não persistia, o turno seguinte ficava sem
        // trechos literais e a questão perdia a ancoragem (4/10 em produção
        // contra 10/10 local, que é onde o processo continua vivo).
        if (analysis) {
          await saveMaterialAnalysis(threadId, userId, analysis)
        }
        // O OBJETIVO DA SESSÃO SAI DO MATERIAL, não da frase do aluno.
        //
        // No caso real o aluno escreveu "tenho prova disso semana que vem,
        // me ajuda a estudar" — nenhum assunto nomeado. O objetivo virava a
        // frase inteira, nenhum tópico de evidência casava com ela e o aluno
        // ficava preso em perguntas. Quem sabe o assunto é o material.
        if (threadId) {
          await saveThreadState(
            threadId,
            userId,
            {
              objective: analysis?.topic
                ? sanitizeLabel(analysis.topic, 100)
                : resolvedObjective,
              pending: pendingQuestion,
            },
            threadStateRow.rowId,
          )
        }

        const body = analysis
          ? renderMaterialScopeBody(analysis, responseLanguage)
          : scopeFallbackBody(responseLanguage)
        writer.write({ type: "text-delta", id, delta: body })
        writer.write({ type: "text-end", id })
        if (userId) {
          const full = `${opener}\n\n${body}`
          await persistenceTask
          await supabase
            .from("chat_messages")
            .insert({
              thread_id: threadId,
              user_id: userId,
              role: "assistant",
              parts: [{ type: "text", text: full }],
            })
            .then(() => undefined, () => undefined)
        }
      },
    })
    mark("material_scope_stream_start")

    const scopeResponse = createUIMessageStreamResponse({ stream })
    if (threadId) scopeResponse.headers.set("x-thread-id", threadId)
    scopeResponse.headers.set("x-atenis-phase", "material-scope-structured")
    scopeResponse.headers.set(
      "Server-Timing",
      [
        ...marks.map(([n, d]) => `${n};dur=${d.toFixed(1)}`),
        `total_before_stream;dur=${(performance.now() - t0).toFixed(1)}`,
      ].join(", "),
    )
    return scopeResponse
  }

  // Tool de coleta de domínio (memória acadêmica). Só faz sentido com o aluno
  // logado e fora do modo fast. A IA chama quando avalia domínio de um tópico;
  // o resultado alimenta o spaced repetition (topic_mastery) via evidence.ts.
  const masteryTool = tool({
    description:
      "Registra o domínio do aluno num tópico específico, pra alimentar o sistema de revisão espaçada. Chame SEMPRE que o aluno demonstrar que domina (acertou/explicou bem) ou que ainda NÃO domina (errou) um tópico concreto. Não chame em conversa solta ou explicação simples — só quando houve avaliação real de domínio.",
    inputSchema: recordMasterySchema,
    execute: async ({ subject: subj, topic, correct }) => {
      if (!userId) return { ok: false }

      // GUARDA DE EVIDÊNCIA — servidor, não confiança no modelo.
      //
      // Evidência é desempenho DEMONSTRADO pelo aluno. "sim", "ok", "entendi",
      // "acho que entendi" e "não entendi" não são respostas acadêmicas: não
      // provam domínio nem falta dele. O modelo ocasionalmente chamava a tool
      // nesses turnos e a prontidão subia sem o aluno ter feito nada — que é
      // exatamente o que a regra "readiness só sobe com evidência" proíbe.
      //
      // Aqui a chamada é recusada antes de tocar o banco.
      if (awaitingAnswer || studentConfused) {
        return {
          ok: false,
          reason:
            "A última mensagem do aluno foi continuidade ou confusão, não uma resposta avaliável. Faça a pergunta e espere a resposta antes de registrar domínio.",
        }
      }

      try {
        // Passa por lib/adaptive/evidence.ts em vez de escrever topic_mastery
        // direto: a 032 tirou o INSERT/UPDATE do role `authenticated`, e a
        // evidência precisa ficar registrada em learning_events também.
        //
        // A chave de idempotência inclui a thread e o índice da mensagem,
        // então reprocessar o mesmo turno não conta o acerto duas vezes.
        const evidenceKey = `chat:${threadId ?? "no-thread"}:${messages.length}:${subj}:${topic}`
        const res = await recordEvidence({
          userId,
          subject: subj,
          topic,
          correct,
          // O veredito vem do modelo avaliando a interação, não de comparação
          // mecânica com gabarito — por isso não é 1.
          confidence: 0.7,
          source: "chat",
          evidenceKey,
          threadId,
          detail: "Avaliação do tutor durante a conversa.",
        })
        if (!res.ok) return { ok: false }
        return { ok: true, box: res.box, recorded: res.recorded }
      } catch {
        return { ok: false }
      }
    },
  })

  const result = streamText({
    model: openai("gpt-4o-mini"),
    // record_mastery alimenta a memória acadêmica (só com aluno logado
    // e fora do modo vanilla/fast). No modo fast ou sem usuário, nenhum
    // tool é exposto ao modelo.
    tools: isFast || !userId ? undefined : { record_mastery: masteryTool },
    // stopWhen só surte efeito quando há tools disponíveis; deixado
    // aqui pra manter o comportamento multi-step quando o modelo chama
    // record_mastery e continua a resposta no mesmo turno.
    stopWhen: stepCountIs(4),
    system: systemPrompt,
    messages: modelMessages,
    abortSignal: req.signal,
    onFinish: async ({ response }) => {
      // Espera a persistência disparada antes do stream. Em serverless o
      // processo pode ser congelado assim que a resposta fecha, então o
      // await tem que acontecer aqui — não antes, que era o custo em latência.
      await persistenceTask
      // Objetivo fixo na thread. Sem isto, o turno seguinte rederiva o
      // objetivo da última fala do aluno e o escopo é sequestrado — o
      // colapso pedagógico medido no fluxo real.
      await persistThreadState(pendingQuestion)
      // Persiste a resposta do assistente quando o stream termina (ou aborta
      // limpo). Se for abort/erro, response.messages ainda chega — salvamos
      // o que veio. Falhas aqui não devem quebrar a resposta pro usuário.
      if (!userId || !threadId) return
      try {
        const assistantMsg = response.messages.find((m) => m.role === "assistant")
        if (!assistantMsg) return
        // Converte ResponseMessage.content (array de partes do modelo) pro
        // formato UI parts (text-only — outras partes ficam como objeto).
        const parts = Array.isArray(assistantMsg.content)
          ? assistantMsg.content
              .filter((p) => p.type === "text")
              .map((p) => ({ type: "text", text: (p as { text: string }).text }))
          : []
        if (parts.length === 0) return
        await supabase.from("chat_messages").insert({
          thread_id: threadId,
          user_id: userId,
          role: "assistant",
          parts,
        })
      } catch {
        // silencioso — perda de log de uma mensagem não pode quebrar o chat
      }
    },
  })

  const response = result.toUIMessageStreamResponse({
    originalMessages: messages,
    consumeSseStream: consumeStream,
  })
  mark("stream_start")

  // Tamanhos entram como métricas de duração zero só pra viajarem no mesmo
  // header; o nome diz a unidade.
  const attachmentBytes = JSON.stringify(
    messages.flatMap((m) => m.parts.filter((p) => p.type === "file")),
  ).length
  response.headers.set(
    "Server-Timing",
    [
      ...marks.map(([n, d]) => `${n};dur=${d.toFixed(1)}`),
      `total_before_stream;dur=${(performance.now() - t0).toFixed(1)}`,
      `sys_prompt_chars;dur=${systemPrompt.length}`,
      `attachment_bytes;dur=${attachmentBytes}`,
      `msg_count;dur=${messages.length}`,
    ].join(", "),
  )
  // Devolve o threadId pro cliente saber em qual thread está, e poder
  // adicionar à URL / sidebar sem precisar de outra request.
  if (threadId) response.headers.set("x-thread-id", threadId)
  return response
}
