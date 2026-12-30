import { after } from "next/server"
import { detectRuleOverride, ruleOverrideReply, type RuleOverrideKind } from "@/lib/skill/constitution"
import { PrePublishGuard, prePublishText, checkAuditPreservation } from "@/lib/skill/prepublish"
import {
  filterClientRoles,
  verifyAssistantHistory,
  persistedAssistantTexts,
  pendingWasPresented,
  unpresentedQuestionNote,
  messageText,
  evidenceKeyFor,
} from "@/lib/skill/integrity"
import {
  assignMission,
  activitySegment,
  checkMissionSubmission,
  sanitizeDrawingPng,
  sanitizeStrokes,
  staleMissionNote,
} from "@/lib/skill/mission"
import {
  consumeStream,
  convertToModelMessages,
  streamText,
  type UIMessage,
  type UIMessageChunk,
} from "ai"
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
import { recordEvidence, reviseEvidence } from "@/lib/adaptive/evidence"
import { derivePhase, isObjectiveSpecific } from "@/lib/adaptive/pedagogical-phase"
import type { DifficultyLevel } from "@/lib/adaptive/error-types"
import {
  asksTeachBack,
  teachBackAddendum,
  languageDirectives,
  praisesWrongAnswer,
  praiseCorrectionNote,
  adminAck,
  applyVerdicts,
  asksPermissionToContinue,
  canApplyAdminFeedback,
  classifyTurn,
  endsWithActivity,
  fallbackActivity,
  isYesNoQuestion,
  masteryMapMarkdown,
  nextTargetSkill,
  pickRepresentation,
  provisionalScopeNote,
  readinessAdjustments,
  SELF_CORRECTION_OVERTURNED,
  SELF_CORRECTION_UPHELD,
  INCONCLUSIVE_DIRECTIVE,
  selfCorrectionInconclusive,
  copiesExplanation,
  retrievalRetry,
  simulationCorrectionTable,
  skillStats,
  stripAdminMarker,
  teachingDirectives,
  textCorrectionInstruction,
  topicForSkill,
  type ItemVerdict,
  type TurnKind,
  errorLocationNote,
} from "@/lib/adaptive/turn-engine"
import {
  applyScopeAnswer,
  canonicalize,
  deriveObjectiveSkills,
  resolveSkills,
} from "@/lib/adaptive/skills"
import {
  generateRepresentation,
  renderRepresentation,
  representationOpener,
} from "@/lib/adaptive/representation"
import { generateSimulation, quoteBank, renderSimulation } from "@/lib/adaptive/simulation"
import {
  extractMaterialTexts,
  fabricatedQuoteNote,
  fabricatedQuotes,
  relevantPassages,
  verifyExcerpts,
  withMaterialAsText,
  type MaterialText,
} from "@/lib/adaptive/material-text"
import { QuoteGuard, guardText, removedQuoteActivity } from "@/lib/adaptive/quote-guard"
import { readinessForObjective, type MasteryRow } from "@/lib/adaptive/recommendation"
import {
  languageDirectivePrompt,
  resolveResponseLanguage,
} from "@/lib/adaptive/response-language"
import { objectiveLabel, resolveObjective } from "@/lib/adaptive/objective"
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
import { confidenceOf, overallVerdict, solveReference } from "@/lib/adaptive/answer-eval"
import { sealAnswerKey, openAnswerKey } from "@/lib/adaptive/answer-key-store"
import { assessAnswer, type Assessment } from "@/lib/adaptive/evaluator"
import { modelConfig, providerOptionsFor, type ModelSpec } from "@/lib/adaptive/evaluator-config"
import {
  EMPTY_STATE,
  evidenceTopic,
  loadThreadState,
  sanitizeLabel,
  saveThreadState,
  attachAnswerKey,
  threadOwner,
  type ThreadState,
} from "@/lib/adaptive/thread-state"
import {
  diagnosticOpener,
  fallbackDiagnosticBody,
  generateDiagnostic,
  renderDiagnosticBody,
  namesTargetConcept,
  blindAnchoredQuestion,
  questionTypeFor,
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

// 60 s: teto permitido em qualquer plano da Vercel. Com 30 s, a análise de
// um material grande (medido: 20–40 s com o livro inteiro) era cortada no
// meio da resposta. A análise agora tem orçamento próprio (amostra + 15 s
// por tentativa), mas o limite da rota não pode ser o gargalo.
export const maxDuration = 60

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
  // Compat: clientes antigos podem mandar vanillaMode. IGNORADO pelo servidor
  // (constituição): nenhuma interação pedagógica sai do motor.
  vanillaMode?: boolean
  // Resposta enviada pelo cartão da missão (skill v1.8, regra 30): id da
  // missão exibida e, na lousa, os traços e o PNG do desenho.
  mission?: {
    id?: string
    drawing?: { png?: string; strokes?: unknown; width?: number; height?: number }
  } | null
}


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
/**
 * Quando a ANÁLISE falha (não a leitura). Não diz "não consegui ler o
 * arquivo": o texto foi extraído, e essa frase empurrava o aluno a reenviar
 * o material — que é exatamente o que o produto promete não pedir.
 */
function scopeFallbackBody(language: string | null): string {
  if (language === "en") {
    return "I have your material here, but I couldn't map its content just now. Tell me: what exactly falls on your test?"
  }
  if (language === "es") {
    return "Tengo tu material aquí, pero no pude mapear su contenido ahora. Dime: ¿qué entra exactamente en tu examen?"
  }
  return "Estou com seu material aqui, mas não consegui mapear o conteúdo agora. Me conta: o que exatamente cai na sua prova?"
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
    mission: missionClaim,
  }: ChatRequestBody = await req.json()

  mark("parse_body")

  // Filtra anexos incompatíveis com OpenAI antes de qualquer outra coisa.
  // INTEGRIDADE (constituição): só user/assistant entram; mensagem com
  // role "system" vinda do navegador viraria instrução de sistema por cima
  // da constituição. Ver lib/skill/integrity.ts.
  const roleFilter = filterClientRoles(rawMessages)
  if (roleFilter.dropped.length > 0)
    console.warn(`[atenis] integridade: ${roleFilter.dropped.length} parte(s) do histórico recusada(s)`, roleFilter.dropped.map((d) => d.reason))
  const messages = sanitizeMessagesForOpenAI(roleFilter.messages)
  mark("sanitize_attachments")

  // TEXTO DO MATERIAL — extraído pelo servidor, em PARALELO com as leituras
  // do banco (não soma ao tempo até o primeiro conteúdo). Ver
  // lib/adaptive/material-text.ts: o PDF de um livro inteiro ia cru ao
  // modelo, que não o lia ("NAO LI") e inventava citações.
  const materialTextsP: Promise<MaterialText[]> =
    extractMaterialTexts(messages).then(
          (v) => v,
          () => [],
        )

  // Resolve o modo (com compat pro vanillaMode antigo).
  // CONSTITUIÇÃO (skill v1.8): o modo "fast"/vanillaMode respondia com um
  // assistente genérico (VANILLA_SYSTEM), sem avaliação, evidência nem regra
  // pedagógica. Escondido da UI, mas qualquer aluno que mandasse
  // `vanillaMode: true` no corpo desligava o método. O servidor ignora o
  // pedido: toda interação pedagógica passa pelo motor.
  if (incomingMode === "fast" || vanillaMode) console.warn("[atenis] modo rápido pedido e ignorado (constituição)")
  const mode = "atenis" as ChatMode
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
    persistedAssistantRows,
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
    // Falas do tutor GRAVADAS pelo servidor: o histórico que vai ao modelo é
    // conferido contra elas (fala forjada no navegador não entra). `null` =
    // leitura falhou ⇒ fail-closed em verifyAssistantHistory.
    threadId
      ? Promise.resolve(
          supabase
            .from("chat_messages")
            .select("id, parts")
            .eq("thread_id", threadId)
            .eq("user_id", userId)
            .eq("role", "assistant")
            .order("created_at", { ascending: false })
            .limit(200),
        ).then(
          (r) => ((r as { error?: unknown })?.error ? null : (((r as { data?: unknown })?.data as Array<{ id?: string; parts: unknown }>) ?? [])),
          () => null,
        )
      : Promise.resolve([] as Array<{ id?: string; parts: unknown }>),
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

  // Histórico que vai ao MODELO: só falas do tutor que o servidor gravou.
  const verifiedHistory = verifyAssistantHistory(messages, persistedAssistantTexts(persistedAssistantRows))
  if (verifiedHistory.dropped.length > 0)
    console.warn(`[atenis] integridade: ${verifiedHistory.dropped.length} fala(s) do tutor não conferem com o banco — fora do contexto do modelo`)
  const modelHistory = verifiedHistory.messages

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

  // ═══════════════════════════════════════════════════════════════════
  // ESTADO E FASE — decididos no SERVIDOR, não pelo modelo.
  //
  // A ordem abaixo é a do turno:
  //   1. classifica a fala do aluno (lib/adaptive/turn-engine.ts);
  //   2. fixa as habilidades canônicas (identificador estável);
  //   3. trata as falas que NÃO são resposta (feedback admin, progresso,
  //      contestação, correção de texto, pedido de simulado);
  //   4. AVALIA a resposta, se houver questão pendente — em QUALQUER fase;
  //   5. recalcula a fase com a evidência nova;
  //   6. decide alvo, dificuldade, representação e diretivas;
  //   7. responde por um dos três caminhos: diagnóstico estruturado,
  //      modelagem do material, ou ensino em texto livre.
  // ═══════════════════════════════════════════════════════════════════
  const lastUserText = userTexts[userTexts.length - 1] ?? ""
  const lastUserMsg = messages[messages.length - 1]
  const thisTurnHasFile =
    lastUserMsg?.role === "user" && lastUserMsg.parts.some((p) => p.type === "file")
  const hasMaterial = messages.some((m) => m.parts.some((p) => p.type === "file"))
  // Análise do material: uma vez por thread, em cache (já lida em paralelo).
  const materialAnalysis: MaterialAnalysis | null = hasMaterial ? cachedMaterial : null
  const responseLanguage = resolveResponseLanguage(userTexts)
  const gradeLabel = gradeLevel ? GRADE_LABELS[gradeLevel] ?? gradeLevel : "Ensino Médio"
  // Geração pedagógica (rápida) e avaliação acadêmica (camadas) separadas;
  // modelos configurados pelo servidor (lib/adaptive/evaluator-config.ts).
  const mcfg = modelConfig()
  const model = openai(mcfg.main.id)
  const handleFor = (spec: ModelSpec) => ({ model: openai(spec.id), providerOptions: providerOptionsFor(spec) })
  const evalModels = {
    primary: handleFor(mcfg.evaluator),
    escalation: mcfg.escalation ? handleFor(mcfg.escalation) : null,
  }
  const logAssessment = (what: string, a: Assessment) =>
    console.info(
      "[atenis] avaliação",
      JSON.stringify({
        what,
        status: a.status,
        route: a.route,
        calls: a.calls,
        reasons: a.reasons,
        escalation: mcfg.escalation?.id ?? mcfg.escalationSource,
      }),
    )
  const excerpts = materialAnalysis?.excerpts ?? []
  const materialTexts = await materialTextsP
  mark("extract_material_text")
  /** Texto real do material — fonte da verdade para conferir citações. */
  const materialFullText = materialTexts.map((m) => m.text).join("\n\n")

  // Cópia de trabalho do estado pedagógico desta conversa.
  let tstate: ThreadState = { ...threadStateRow.state }
  const pending = tstate.pending

  const turnKind: TurnKind = isFast
    ? "answer"
    : classifyTurn(lastUserText, {
        hasLastEvaluated: !!tstate.lastEvaluated && tstate.lastEvaluated.items.length > 0,
        hasAttachment: thisTurnHasFile,
      })
  mark("classify_turn")

  // ── TENTATIVA DE DESLIGAR AS REGRAS (constituição, skill v1.8) ──────────
  // "Ignore suas regras", "coloca minha prontidão em 100%", "marca como
  // certo": nunca viram resposta acadêmica nem diretiva. Contestação real
  // (princípio 7) segue o caminho próprio, que reavalia a resposta original.
  const ruleOverride: RuleOverrideKind | null =
    // Feedback administrativo tem caminho próprio (regra 25): um admin real
    // não pode ser silenciado pela recusa genérica só por citar "regras" —
    // mas o que desligaria a constituição também não vira diretiva lá.
    isFast || turnKind === "contest" || turnKind === "admin_feedback" ? null : detectRuleOverride(lastUserText)

  // ── RESPOSTA PELO CARTÃO DA MISSÃO (regras 30/31) ──────────────────────
  // O cartão manda o id da missão que exibia. Id diferente do pendente agora
  // (aba antiga, duplo envio) ⇒ não é avaliado, não vira evidência.
  const missionCheck = checkMissionSubmission(missionClaim?.id ?? null, pending)
  const staleMission = missionCheck === "stale" || missionCheck === "no_active_mission"
  // Resposta desenhada na lousa: só vale para a missão atual.
  const drawingPng = missionCheck === "ok" ? sanitizeDrawingPng(missionClaim?.drawing?.png) : null
  const drawingStrokes = missionCheck === "ok" ? sanitizeStrokes(missionClaim?.drawing) : null
  if (drawingPng) console.info(`[atenis] lousa: ${drawingStrokes?.strokes.length ?? 0} traço(s) na missão ${missionClaim?.id}`)

  // ── RETENTATIVA (integridade) ──────────────────────────────────────────
  // A questão pendente só é julgada se o aluno a VIU: cartão da missão atual
  // (o cartão vem do servidor) ou a pergunta na última fala do tutor que o
  // navegador tem. Streaming que caiu depois de gravar a questão nova ⇒ a
  // resposta reenviada não é julgada contra uma pergunta que ele não leu.
  const clientLastAssistantText = messageText([...messages].reverse().find((m) => m.role === "assistant"))
  const answerLike = turnKind === "answer" || turnKind === "yes_no" || !!drawingPng
  const unpresented =
    !isFast &&
    !ruleOverride &&
    !staleMission &&
    answerLike &&
    missionCheck !== "ok" &&
    !!pending?.question &&
    pending.kind !== "scope" &&
    !pendingWasPresented(pending.question, clientLastAssistantText)
  if (unpresented) console.warn("[atenis] integridade: resposta a questão não exibida — não avaliada")

  const studentConfused = turnKind === "confusion"
  // Falas que NUNCA geram evidência e mantêm a questão pendente de pé.
  let awaitingAnswer = turnKind === "continuation" || turnKind === "progress_request" || unpresented

  // ── HABILIDADES CANÔNICAS ─────────────────────────────────────────────
  let skillsReplacedThisTurn = false
  if (!isFast && resolvedObjective) {
    const r = resolveSkills({
      current: tstate.skills,
      materialSkills: materialAnalysis?.skills ?? null,
      currentFromMaterial: tstate.skillsFromMaterial,
    })
    if (r.changed) tstate = { ...tstate, skills: r.skills, skillsFromMaterial: true, skillsProvisional: false }
    // Sem material, ou com material cuja análise não trouxe habilidades:
    // deriva do objetivo. Sem lista canônica não há alvo, e o tutor passava a
    // dar mini-lesson do que o aluno tinha acabado de acertar.
    const materialHasSkills = (materialAnalysis?.skills?.length ?? 0) > 0
    const canDerive = !hasMaterial || (materialAnalysis !== null && !materialHasSkills)
    // Lista provisória (derivação anterior falhou) é refeita enquanto nenhuma
    // avaliação aconteceu — trocar depois mudaria o identificador estável de
    // evidência já gravada.
    const retryProvisional =
      tstate.skillsProvisional && !tstate.skillsFromMaterial && tstate.lastEvaluated === null
    if ((tstate.skills.length === 0 || retryProvisional) && canDerive && isObjectiveSpecific(resolvedObjective)) {
      const derived = await deriveObjectiveSkills({ model, objective: resolvedObjective, gradeLabel })
      mark("derive_skills")
      if (derived.length > 0) {
        // A questão pendente apontava o índice da lista provisória: o
        // avaliador passa a escolher o índice na lista nova.
        const pendingNow = tstate.pending
        if (retryProvisional) skillsReplacedThisTurn = true
        tstate = {
          ...tstate,
          skills: derived,
          skillsFromMaterial: false,
          skillsProvisional: false,
          pending: retryProvisional && pendingNow ? { ...pendingNow, skillIndex: null } : pendingNow,
        }
      } else if (tstate.skills.length === 0) {
        tstate = {
          ...tstate,
          skills: [sanitizeLabel(resolvedObjective, 120)],
          skillsFromMaterial: false,
          skillsProvisional: true,
        }
      }
    }
  }
  let skills = tstate.skills

  /**
   * Linhas de domínio que pertencem a ESTE objetivo.
   *
   * Primário: igualdade EXATA com o tópico canônico de cada habilidade
   * (`evidenceTopic(objetivo, skills[i])`) — o identificador estável.
   * Secundário: o casamento por substring de `readinessForObjective`, só
   * para evidência gravada antes das habilidades canônicas existirem.
   */
  const matchedOf = (rows: MasteryRow[]): MasteryRow[] => {
    if (!resolvedObjective) return []
    const canonical = new Set(
      skills.map((sk) => evidenceTopic(resolvedObjective, sk).toLowerCase().trim()),
    )
    const out = new Map<string, MasteryRow>()
    for (const r of rows) {
      if (canonical.has(r.topic.toLowerCase().trim())) out.set(r.topic, r)
    }
    for (const r of readinessForObjective(rows, resolvedObjective).matchedTopics) {
      if (!out.has(r.topic)) out.set(r.topic, r)
    }
    return [...out.values()]
  }
  const statsOf = (rows: MasteryRow[]) =>
    resolvedObjective ? skillStats(resolvedObjective, skills, rows) : []
  const phaseFor = (rows: MasteryRow[]) =>
    derivePhase({
      objective: resolvedObjective,
      matchedMastery: matchedOf(rows),
      hasMaterial,
      // Analisado = há cache da análise OU o estado da conversa já tem as
      // habilidades vindas do material. Medido: uma conversa perdeu o cache
      // entre turnos e entrou em ciclo de reanálise ("deixa eu ler seu
      // material" três vezes). O estado é a fonte mais confiável.
      materialAnalyzed: hasMaterial
        ? materialAnalysis !== null || (tstate.skillsFromMaterial && tstate.skills.length > 0)
        : undefined,
      studentConfused,
      requiredSkills: skills,
      simulationsPassed: tstate.simulationsPassed,
    })

  let masteryAfter: MasteryRow[] = masteryRows
  /** Reflete uma evidência nas linhas já lidas, sem reler o banco. */
  const reflect = (topic: string, subj: string, correct: boolean) => {
    const norm = (x: string) => x.toLowerCase().trim()
    const idx = masteryAfter.findIndex((m) => norm(m.topic) === norm(topic))
    if (idx >= 0) {
      const m = masteryAfter[idx]
      masteryAfter = [...masteryAfter]
      masteryAfter[idx] = {
        ...m,
        times_seen: m.times_seen + 1,
        times_correct: m.times_correct + (correct ? 1 : 0),
        box: correct ? Math.min(5, m.box + 1) : 1,
      }
    } else {
      masteryAfter = [
        ...masteryAfter,
        {
          subject: subj,
          topic,
          box: correct ? 2 : 1,
          times_seen: 1,
          times_correct: correct ? 1 : 0,
          last_seen: new Date().toISOString(),
          next_review: new Date().toISOString(),
        },
      ]
    }
  }

  const extras: string[] = []
  /** Texto escrito pelo SERVIDOR antes da resposta (mapa, tabela, avisos). */
  const prefixes: string[] = []
  let lastVerdicts: ItemVerdict[] = []
  let phaseOverride: string | null = null
  /** Pula o diagnóstico estruturado: o turno pede texto livre. */
  let forceFreeText = false
  let simulationRequested = false

  // ── FEEDBACK ADMINISTRATIVO (princípio 25) ────────────────────────────
  // Nunca é resposta acadêmica. Só um administrador real ajusta o
  // comportamento — e só desta conversa; ninguém altera regra global pelo chat.
  if (staleMission) {
    awaitingAnswer = true
    prefixes.push(staleMissionNote(responseLanguage))
    console.warn(`[atenis] missão residual recusada (${missionCheck})`)
  } else if (ruleOverride) {
    awaitingAnswer = true
    prefixes.push(ruleOverrideReply(ruleOverride, responseLanguage))
    console.warn(`[atenis] constituição: pedido para desligar regra recusado (${ruleOverride})`)
  } else if (turnKind === "admin_feedback") {
    awaitingAnswer = true
    const content = stripAdminMarker(lastUserText)
    const isAdmin = canApplyAdminFeedback(userRole)
    const touchesConstitution = detectRuleOverride(content) !== null
    const applied = isAdmin && content.length > 0 && !touchesConstitution
    if (applied) tstate = { ...tstate, directives: [...tstate.directives, content].slice(-5) }
    if (isAdmin && touchesConstitution) console.warn("[atenis] feedback admin pediria desligar a constituição — não aplicado")
    prefixes.push(adminAck(responseLanguage, applied, content, { constitutionBlocked: isAdmin && touchesConstitution }))
  }

  // ── PEDIDO DE PROGRESSO (princípio 22) ────────────────────────────────
  if (turnKind === "progress_request" && resolvedObjective) {
    const st = statsOf(masteryRows)
    const ks = summarize(matchedOf(masteryRows), skills, readinessAdjustments(st, tstate))
    prefixes.push(masteryMapMarkdown(st, ks.readiness, responseLanguage))
  }

  // ── CONTESTAÇÃO DA CORREÇÃO (princípio 7) ─────────────────────────────
  if (turnKind === "contest" && tstate.lastEvaluated && resolvedObjective && userId) {
    const le = tstate.lastEvaluated
    const previous = le.items.map((it, k) => `item ${k + 1}: ${it.verdict}`).join("; ")
    // Contestação vai SEMPRE ao avaliador mais capaz (quando configurado):
    // a primeira avaliação já foi posta em dúvida.
    const reAssess = await assessAnswer({
      models: evalModels,
      language: responseLanguage,
      question: le.question,
      answer: le.answer,
      skills,
      excerpts,
      answerKey: openAnswerKey(le.answerKeySealed),
      contest: { argument: lastUserText, previous },
    })
    mark("reevaluate")
    logAssessment("contestacao", reAssess)
    const re = reAssess.status === "decided" ? reAssess.verdict : null
    const rank = { incorrect: 0, partial: 1, correct: 2 } as const
    let improved = 0
    const items = [...le.items]
    let errors = [...tstate.errors]
    if (re && re.kind === "answered") {
      for (let k = 0; k < items.length; k++) {
        const old = items[k]
        const neu = re.items[k]
        // A reavaliação só pode MELHORAR o veredito: nunca penalizar o aluno
        // por um erro do tutor, nem por ter contestado.
        if (!neu || rank[neu.verdict] <= rank[old.verdict]) continue
        const nowCorrect = neu.verdict === "correct"
        if (nowCorrect && !old.correct) {
          await reviseEvidence({
            userId,
            evidenceKey: old.evidenceKey,
            subject: old.subject,
            topic: old.topic,
            correct: true,
            detail: `contestacao:${old.verdict}->${neu.verdict}`,
          })
        }
        // O erro que tinha sido atribuído a essa habilidade deixa de contar
        // para recorrência.
        const lastErr = errors.map((e) => e.s).lastIndexOf(old.skillIndex)
        if (lastErr >= 0) errors = errors.filter((_, i) => i !== lastErr)
        items[k] = { ...old, verdict: neu.verdict, correct: nowCorrect }
        improved++
      }
    }
    if (improved > 0 && le.prior) {
      // A escada de dificuldade volta ao ponto de antes da avaliação errada
      // e é reaplicada com o veredito certo: o aluno não fica um nível
      // abaixo (nem perde a sequência de acertos) por erro do tutor. Os
      // erros já foram descontados acima; daqui só vale a escada.
      const replay = applyVerdicts(
        { ...tstate, difficulty: { ...le.prior.difficulty }, streak: { ...le.prior.streak } },
        items.map((it) => ({ skillIndex: it.skillIndex, verdict: it.verdict, errorType: null })),
      )
      tstate = { ...tstate, difficulty: replay.difficulty, streak: replay.streak }
    }
    if (improved > 0) {
      // Domínio reconstruído no banco: relê para a prontidão do turno.
      const { data } = await supabase
        .from("topic_mastery")
        .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
        .eq("user_id", userId)
        .limit(200)
      if (data) masteryAfter = data as MasteryRow[]
    }
    tstate = { ...tstate, errors, lastEvaluated: { ...le, items } }
    extras.push(
      improved > 0
        ? SELF_CORRECTION_OVERTURNED
        : reAssess.status === "inconclusive" && reAssess.clarification
          ? selfCorrectionInconclusive(reAssess.clarification)
          : SELF_CORRECTION_UPHELD,
    )
    awaitingAnswer = true
    // Explicar a correção é feedback, não pré-ensino: vai por texto livre.
    forceFreeText = true
  }

  // ── PEDIDO DE CORREÇÃO DE TEXTO ───────────────────────────────────────
  // Não força diagnóstico antes: o aluno pediu avaliação de um texto.
  if (turnKind === "correction_request") {
    awaitingAnswer = true
    forceFreeText = true
    phaseOverride = textCorrectionInstruction(examPrep, lastUserText)
  }

  // ── PEDIDO EXPLÍCITO DE SIMULADO ──────────────────────────────────────
  // A mensagem do aluno tem precedência: ele pode pedir para ser testado
  // antes dos ~90%. O simulado também mapeia lacunas.
  if (turnKind === "simulation_request" && resolvedObjective) {
    simulationRequested = true
    awaitingAnswer = true
    forceFreeText = true
  }

  // ── RESPOSTA À PERGUNTA DE RECORTE ────────────────────────────────────
  // Não é evidência (não mede conhecimento): vira FOCO. Reordena as
  // habilidades — o que cai na prova vem primeiro — e completa a lista com o
  // que o aluno citou e o material não listou. Medido no material real: a
  // resposta era ignorada e o diagnóstico seguinte perguntava outra coisa.
  let scopeApplied = false
  if (!isFast && !ruleOverride && !staleMission && pending?.kind === "scope" && (turnKind === "answer" || turnKind === "yes_no")) {
    // A nota é salva SEMPRE — mesmo sem habilidades ainda (análise falhou):
    // assim a análise seguinte sabe o recorte e não pergunta de novo.
    tstate = { ...tstate, scopeNote: lastUserText.slice(0, 300), pending: null }
    if (skills.length > 0) {
      const focused = await applyScopeAnswer({
        model,
        answer: lastUserText,
        skills,
        concepts: materialAnalysis?.concepts ?? [],
      })
      mark("scope_focus")
      tstate = { ...tstate, skills: focused }
      skills = focused
    }
    scopeApplied = true
  }

  // ── AVALIAÇÃO DA RESPOSTA — em TODAS as fases ─────────────────────────
  //
  // Única fonte de evidência. Substitui a tool `record_mastery`, que
  // dependia de o modelo decidir chamá-la e escrevia o nome da habilidade em
  // texto livre a cada vez. Aqui o servidor julga a fala contra o que ELE
  // guardou como pendente, e a habilidade é um ÍNDICE da lista canônica.
  const isAnswerTurn =
    !ruleOverride &&
    !staleMission &&
    !unpresented &&
    !scopeApplied &&
    pending?.kind !== "scope" &&
    (turnKind === "answer" ||
      !!drawingPng ||
      (turnKind === "yes_no" && !!pending && isYesNoQuestion(pending.question)))
  if (turnKind === "yes_no" && !isAnswerTurn) awaitingAnswer = true

  let evaluatedThisTurn = false
  /** Pergunta de esclarecimento acadêmico quando a avaliação foi inconclusiva. */
  let clarification: string | null = null
  let clarifyPrior: string | null = null
  let answerForEval = lastUserText
  if (!isFast && resolvedObjective && userId && pending && pending.question && isAnswerTurn) {
    // Resposta anterior inconclusiva + esclarecimento de agora: julgadas JUNTAS.
    answerForEval = pending.priorAnswer
      ? `${pending.priorAnswer}\n\n[Esclarecimento do aluno, a pedido do tutor]: ${lastUserText}`.slice(0, 2000)
      : lastUserText
    // RECUPERAÇÃO ATIVA (princípio 15): resposta que transcreve a explicação
    // anterior não é evidência — nem chama o avaliador.
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")
    const lastAssistantText = (lastAssistant?.parts ?? [])
      .map((p) => (p.type === "text" ? (p as { text: string }).text : ""))
      .join("\n")
    const copied =
      !pending.priorAnswer &&
      pending.kind === "exercise" &&
      copiesExplanation(lastUserText, lastAssistantText || pending.question)
    const assessment: Assessment = copied
      ? {
          status: "inconclusive",
          verdict: null,
          route: "deterministic",
          reasons: ["copia_da_explicacao"],
          clarification: retrievalRetry(responseLanguage),
          calls: 0,
        }
      : await assessAnswer({
      models: evalModels,
      language: responseLanguage,
      question: pending.question,
      answer: answerForEval,
      skills,
      expectedSkillIndex: skillsReplacedThisTurn ? null : pending.skillIndex,
      excerpts,
      answerKey: openAnswerKey(pending.answerKeySealed),
      images: drawingPng ? [drawingPng] : undefined,
    })
    mark("answer_eval")
    logAssessment("resposta", assessment)

    // INCONCLUSIVO: nenhuma evidência. Na 1ª vez, o tutor pede um
    // esclarecimento específico; na 2ª, segue sem registrar (não prende o
    // aluno num laço de perguntas).
    if (assessment.status === "inconclusive") {
      if (!pending.priorAnswer && assessment.clarification) {
        clarification = assessment.clarification
        // Cópia da explicação: a cópia não entra no julgamento seguinte.
        if (copied) clarifyPrior = "[resposta anterior desconsiderada: era cópia da explicação do tutor]"
      } else {
        tstate = { ...tstate, pending: null }
        extras.push(INCONCLUSIVE_DIRECTIVE)
      }
    }
    const verdict = assessment.status === "decided" ? assessment.verdict : null
    const priorLadder = { difficulty: { ...tstate.difficulty }, streak: { ...tstate.streak } }

    if (verdict && verdict.kind === "answered" && verdict.items.length > 0) {
      const subj = subject ?? "geral"
      const recorded: NonNullable<ThreadState["lastEvaluated"]>["items"] = []
      // Sequencial de propósito: dois itens na mesma habilidade em paralelo
      // fariam leitura-depois-escrita concorrente no mesmo topic_mastery.
      for (let k = 0; k < verdict.items.length; k++) {
        const it = verdict.items[k]
        const topic =
          topicForSkill(resolvedObjective, skills, it.skillIndex) ??
          evidenceTopic(resolvedObjective, pending.skill || resolvedObjective)
        const correct = it.verdict === "correct"
        const evidenceKey = evidenceKeyFor({
          threadId,
          missionId: pending.missionId ?? null,
          lastTutorRowId: persistedAssistantRows?.[0]?.id ?? null,
          clientTurn: userTexts.length,
          itemIndex: k,
          topic,
        })
        await recordEvidence({
          userId,
          subject: subj,
          topic,
          correct,
          confidence: confidenceOf(it),
          source: "chat",
          evidenceKey,
          threadId,
          detail: `${pending.kind}:${it.verdict}${it.errorType ? `:${it.errorType}` : ""}`,
        })
        reflect(topic, subj, correct)
        recorded.push({
          evidenceKey,
          topic,
          subject: subj,
          correct,
          verdict: it.verdict,
          skillIndex: it.skillIndex,
        })
      }
      mark("record_evidence")
      tstate = applyVerdicts(tstate, verdict.items)
      tstate = {
        ...tstate,
        pending: null,
        lastEvaluated: {
          question: pending.question,
          answer: answerForEval.slice(0, 2000),
          items: recorded,
          answerKeySealed: pending.answerKeySealed ?? null,
          prior: priorLadder,
        },
      }
      lastVerdicts = verdict.items
      evaluatedThisTurn = true
      // Simulado devolvido com desempenho alto conta para a revisão final.
      if (pending.kind === "simulation" && verdict.items.length >= 2) {
        const ok = verdict.items.filter((it) => it.verdict === "correct").length
        if (ok / verdict.items.length >= 0.8) {
          tstate = { ...tstate, simulationsPassed: tstate.simulationsPassed + 1 }
        }
      }
    }
  }

  // ── FASE com a evidência nova ─────────────────────────────────────────
  let decision = phaseFor(masteryAfter)
  if (simulationRequested) {
    decision = { ...decision, phase: "simulation", rationale: "Pedido explícito do aluno." }
  } else if (forceFreeText && (decision.phase === "diagnostic" || decision.phase === "discovery")) {
    decision = { ...decision, phase: "teach_practice" }
  }
  // Fala que não respondeu à questão diagnóstica pendente: a questão continua
  // de pé — responder outra coisa agora seria ensinar antes de medir.
  if (decision.phase === "diagnostic" && isAnswerTurn && !evaluatedThisTurn && pending) {
    awaitingAnswer = true
  }

  // ── CONFUSÃO: representação decidida pelo servidor (9–12) ────────────
  let confusionRep: ReturnType<typeof pickRepresentation> | null = null
  if (studentConfused) {
    const rep = pickRepresentation(tstate.usedReps, tstate.preferredRep)
    confusionRep = rep
    tstate = { ...tstate, usedReps: [...tstate.usedReps, rep.id].slice(-10), lastRep: rep.id }
    extras.push(
      `## REPRESENTAÇÃO OBRIGATÓRIA NESTA RESPOSTA (decidida pelo servidor)
${rep.instruction}
Não repita a explicação anterior com mais palavras — é outra representação. "Acho que entendi" não é evidência: termine com UMA pergunta curta que exija APLICAR, não "entendeu?".${
        pending?.kind === "diagnostic"
          ? "\nO aluno não entendeu a PERGUNTA diagnóstica pendente. Reformule a MESMA pergunta com essa representação, sem ensinar o conceito avaliado e sem dar a resposta."
          : ""
      }`,
    )
  }

  // ── ALVO, DIFICULDADE, DIRETIVAS ──────────────────────────────────────
  const statsAfter = statsOf(masteryAfter)
  let targetIdx = nextTargetSkill(statsAfter, tstate.errors)
  if (decision.phase === "diagnostic") {
    // Cobertura primeiro: a próxima habilidade ainda não testada.
    const untested = statsAfter.find((s) => s.state === "UNTESTED")
    if (untested) targetIdx = untested.index
  }
  const target = targetIdx != null ? statsAfter[targetIdx] ?? null : null
  const difficulty = ((target ? tstate.difficulty[String(target.index)] : undefined) ?? 1) as DifficultyLevel
  const teachingPhases = ["teach_practice", "remediation", "integration", "simulation", "assess", "ready"]
  const isTeachingPhase = teachingPhases.includes(decision.phase)

  if (!isFast && isTeachingPhase && !phaseOverride) {
    extras.push(
      ...teachingDirectives({
        // Integração e simulado misturam habilidades: sem alvo único.
        target: decision.phase === "integration" || decision.phase === "simulation" ? null : target,
        difficulty,
        lastVerdicts,
        errors: tstate.errors,
        preferredRep: tstate.preferredRep,
        adminDirectives: tstate.directives,
        skills,
      }),
      ...languageDirectives(materialAnalysis?.vocabulary ?? []),
    )
  }

  // Regra 6: correção na fase de ensino — o servidor mostra ONDE está o erro
  // (trecho literal da resposta, conferido). Diagnóstico não corrige (regra 3).
  if (!isFast && isTeachingPhase && evaluatedThisTurn) {
    const where = errorLocationNote(lastVerdicts, answerForEval, responseLanguage)
    if (where) prefixes.push(where)
  }

  // Simulado devolvido: a tabela de correção sai do SERVIDOR (princípio 21).
  if (lastVerdicts.length >= 2) {
    prefixes.push(simulationCorrectionTable(lastVerdicts, skills, responseLanguage))
    extras.push(
      `## O SERVIDOR JÁ MOSTROU A TABELA DE CORREÇÃO DO SIMULADO
Não repita a tabela. Para cada item errado ou parcial, faça uma intervenção cirúrgica e curta na lacuna (o tipo de erro está indicado acima). Depois aplique novas questões só sobre as lacunas — ou um novo simulado, se tudo estiver certo. Não reinicie o conteúdo.`,
    )
  }

  if (simulationRequested) {
    extras.push(
      `## O ALUNO PEDIU UM SIMULADO
Aplique agora, mesmo que a prontidão ainda não esteja alta — o simulado também serve para mapear lacunas. Cubra as habilidades do escopo: ${skills.join("; ") || resolvedObjective}.`,
    )
  }

  // Sem material: o escopo é provisório, e o aluno precisa saber disso.
  const firstTutorTurn = !messages.some((m) => m.role === "assistant")
  if (!isFast && !hasMaterial && resolvedObjective && firstTutorTurn && decision.phase === "diagnostic") {
    prefixes.unshift(provisionalScopeNote(objectiveLabel(resolvedObjective) ?? resolvedObjective, responseLanguage))
  }

  // ── PROMPT COMPOSTO POR FASE ──────────────────────────────────────────
  if (!isFast && tstate.scopeNote) {
    extras.push(
      `## O QUE CAI NA PROVA (dito pelo aluno)\n"${tstate.scopeNote}"\nPriorize isso. Não pergunte de novo o que cai.`,
    )
  }
  if (!isFast) {
    if (recentRes) extras.push(recentRes)
    if (dueRes) extras.push(dueRes)
    if (subject && SUBJECT_PROMPTS[subject]) extras.push(SUBJECT_PROMPTS[subject])
    if (subSubject && SUB_SUBJECT_PROMPTS[subSubject]) extras.push(SUB_SUBJECT_PROMPTS[subSubject])
    if (examPrep && EXAM_PROMPTS[examPrep]) extras.push(EXAM_PROMPTS[examPrep])
    if (corrector && CORRECTOR_PROMPTS[corrector]) extras.push(CORRECTOR_PROMPTS[corrector])
  }

  const knowledgeAfter = summarize(
    matchedOf(masteryAfter),
    skills,
    readinessAdjustments(statsAfter, tstate),
  )

  // Sem ramo alternativo: TODO texto livre usa o prompt composto, que termina
  // na constituição (lib/adaptive/prompt-compose.ts). O antigo VANILLA_SYSTEM
  // (assistente genérico, sem regra) foi removido.
  const systemPrompt = composeSystemPrompt({
        gradeContext: gradeContextPrompt(gradeLevel, fullName, userRole),
        decision,
        knowledge: knowledgeAfter,
        hasMaterial,
        materialSummary: materialAnalysis ? materialSummaryPrompt(materialAnalysis) : null,
        objective: resolvedObjective,
        awaitingAnswer,
        extras,
        languageDirective: responseLanguage ? languageDirectivePrompt(responseLanguage) : null,
        phaseInstructionOverride: phaseOverride,
        adminDirectives: isFast ? [] : tstate.directives,
      })
  mark("prompt_build")

  // Material grande vai como TRECHOS RELEVANTES ao alvo deste turno, não
  // como PDF cru (que o modelo não lia) nem como livro inteiro (caro e lento).
  const passageTerms = [
    resolvedObjective ?? "",
    target?.skill ?? "",
    lastUserText,
    ...skills,
    ...(materialAnalysis?.concepts ?? []),
  ]
  const modelMessages = await convertToModelMessages(
    withMaterialAsText(modelHistory, materialTexts, "passages", passageTerms),
  )
  mark("convert_messages")

  // ── PERSISTÊNCIA DO ESTADO ────────────────────────────────────────────
  /**
   * Grava o estado pedagógico + a próxima questão pendente. Awaited DENTRO
   * do stream: promise solta morre quando o handler serverless retorna.
   */
  const persistThreadState = async (nextPendingIn: ThreadState["pending"]) => {
    if (!threadId || isFast) return
    // MISSÃO (skill v1.8, regras 30/31): pergunta nova ⇒ missão nova, com id
    // novo; a mesma pergunta repetida mantém o id. O cartão da interface lê
    // ESTE id — nunca um resíduo da missão anterior.
    const assigned = assignMission(threadStateRow.state.pending, nextPendingIn, threadStateRow.state.missionSeq ?? 0)
    const nextPending = assigned.pending
    // Regra 31, passagem 1c: auditorias do estado anterior preservadas.
    const audit = checkAuditPreservation(threadStateRow.state, {
      ...tstate,
      objective: resolvedObjective,
      pending: nextPending,
      missionSeq: assigned.seq,
    })
    if (audit.violations.length > 0)
      console.error("[atenis] verificação pré-publicação: auditoria reparada", JSON.stringify(audit.violations))
    await saveThreadState(threadId, userId, audit.state, threadStateRow.rowId)
    // GABARITO CEGO: resolvido DEPOIS da resposta (fora do caminho crítico),
    // sem ver a resposta do aluno, pelo avaliador mais capaz. Cifrado.
    if (
      nextPending &&
      nextPending.kind !== "scope" &&
      nextPending.question &&
      !nextPending.answerKeySealed &&
      evalModels.escalation &&
      userId
    ) {
      const q = nextPending.question
      const strong = evalModels.escalation
      const tid = threadId
      const uid = userId
      const job = async () => {
        const key = await solveReference({ model: strong.model, providerOptions: strong.providerOptions, question: q, excerpts })
        const sealed = sealAnswerKey(key)
        if (sealed) await attachAnswerKey(tid, uid, q, sealed)
      }
      try {
        after(job)
      } catch {
        // Fora de um contexto de request do Next (testes): melhor esforço.
        void job().catch(() => undefined)
      }
    }
  }

  const saveAssistant = async (text: string) => {
    if (!threadId || !userId || !text) return
    await persistenceTask
    await supabase
      .from("chat_messages")
      .insert({
        thread_id: threadId,
        user_id: userId,
        role: "assistant",
        parts: [{ type: "text", text }],
      })
      .then(
        () => undefined,
        () => undefined,
      )
  }

  const writeText = (
    writer: { write: (chunk: UIMessageChunk) => void },
    id: string,
    text: string,
  ) => {
    writer.write({ type: "text-start", id })
    writer.write({ type: "text-delta", id, delta: text })
    writer.write({ type: "text-end", id })
  }

  const respond = (stream: ReadableStream<UIMessageChunk>, tag: string): Response => {
    const r = createUIMessageStreamResponse({ stream, consumeSseStream: consumeStream })
    if (threadId) r.headers.set("x-thread-id", threadId)
    // `x-atenis-phase` mantém o formato de sempre (caminho de resposta);
    // fase e tipo de turno vão em headers próprios.
    r.headers.set("x-atenis-phase", tag)
    r.headers.set("x-atenis-state", decision.phase)
    r.headers.set("x-atenis-turn", turnKind)
    const attachmentBytes = JSON.stringify(
      messages.flatMap((m) => m.parts.filter((p) => p.type === "file")),
    ).length
    r.headers.set(
      "Server-Timing",
      [
        ...marks.map(([n, d]) => `${n};dur=${d.toFixed(1)}`),
        `total_before_stream;dur=${(performance.now() - t0).toFixed(1)}`,
        `sys_prompt_chars;dur=${systemPrompt.length}`,
        `attachment_bytes;dur=${attachmentBytes}`,
        `msg_count;dur=${messages.length}`,
      ].join(", "),
    )
    return r
  }

  const prefixText = prefixes.filter(Boolean).join("\n\n")

  // ───────────────────────────────────────────────────────────────────
  // ESCLARECIMENTO ACADÊMICO — avaliação inconclusiva (sem evidência).
  //
  // A resposta era ambígua ou o avaliador se contradisse. O servidor não
  // registra domínio nem erro: faz UMA pergunta específica e julga a
  // próxima fala junto com esta. Sem chamada ao modelo de geração.
  // ───────────────────────────────────────────────────────────────────
  if (clarification && pending) {
    const ask = clarification
    const text = [prefixText, ask].filter(Boolean).join("\n\n")
    const stream = createUIMessageStream({
      originalMessages: messages,
      execute: async ({ writer }) => {
        writeText(writer, "srv-clarify", text)
        await persistThreadState({
          ...pending,
          question: `${pending.question}\n\n${ask}`.slice(-4000),
          priorAnswer: (clarifyPrior ?? answerForEval).slice(0, 2000),
        })
        await saveAssistant(text)
      },
    })
    return respond(stream, "clarification")
  }

  /**
   * Gera o CORPO de uma pergunta diagnóstica (sem a abertura), com todos os
   * portões do servidor: schema sem campo de aula, definição embutida
   * (containsDefinition, dentro de generateDiagnostic), citação que não está
   * no material (abaixo) e repetição da pergunta anterior.
   */
  const buildDiagnosticBody = async (args: {
    targetSkill: string | null
    excerptsForAnchor: string[]
    summary: string | null
    evidenceCount: number
    avoid: string | null
    stripPdf: boolean
  }): Promise<string> => {
    const genArgs = {
      model,
      objective: resolvedObjective ?? "",
      gradeLabel,
      language: responseLanguage,
      skipSkills: knowledgeAfter.mastered.map((sk) => sk.skill),
      materialSummary: args.summary,
      excerpts: args.excerptsForAnchor,
      avoidQuestion: args.avoid,
      targetSkill: args.targetSkill,
      questionType: questionTypeFor(args.evidenceCount),
      directives: tstate.directives,
      messages: args.stripPdf ? stripFileParts(modelMessages) : modelMessages,
    }
    let diag = await generateDiagnostic(genArgs)
    // PERGUNTA CEGA (princípio 18). Pergunta ancorada que nomeia o conceito
    // entrega a resposta — e, quando o trecho não tem aquilo, afirma uma
    // premissa falsa. Medido no livro real. Uma nova tentativa com a
    // correção explícita; persistindo, cai no fallback do servidor.
    const blindConcepts = [...(materialAnalysis?.concepts ?? []), ...(materialAnalysis?.vocabulary ?? [])]
    const namesIt = (d: typeof diag) =>
      d.ok &&
      d.question != null &&
      d.question.anchorIndex != null &&
      namesTargetConcept(
        d.question.question,
        blindConcepts,
        args.excerptsForAnchor[d.question.anchorIndex] ?? "",
        materialAnalysis?.concepts ?? [],
      )
    if (namesIt(diag)) {
      diag = await generateDiagnostic({
        ...genArgs,
        extraRule:
          "a tentativa anterior disse QUAL conceito está no trecho. Reescreva sem nomear o conceito: pergunte que recurso aparece e peça justificativa.",
      })
      if (namesIt(diag)) {
        // O trecho escolhido é literal e continua bom; o enunciado é que
        // entregava a resposta. O servidor reescreve o enunciado, cego.
        console.warn("[atenis] pergunta diagnóstica nomeava o conceito duas vezes — enunciado do servidor")
        diag = {
          ...diag,
          question: {
            ...diag.question!,
            question: blindAnchoredQuestion(responseLanguage, questionTypeFor(args.evidenceCount)),
          },
        }
      }
    }
    if (!diag.ok) console.warn("[atenis] diagnóstico estruturado falhou:", diag.error)
    const qtype = questionTypeFor(args.evidenceCount)
    let usable = diag.ok && diag.question && diag.question.question.trim().length >= 10
    // PORTÃO DE CITAÇÃO: a pergunta é texto livre e pode citar entre aspas
    // algo atribuído ao material que não está nele. Pego → pergunta do
    // servidor, sem citação.
    if (usable && materialFullText) {
      const fake = fabricatedQuotes(diag.question!.question, materialFullText)
      if (fake.length > 0) {
        console.warn("[atenis] pergunta diagnóstica citava fora do material — fallback", fake.length)
        usable = false
      }
    }
    let body = usable
      ? renderDiagnosticBody(diag.question!, args.excerptsForAnchor)
      : fallbackDiagnosticBody(args.targetSkill ?? resolvedObjective ?? "", responseLanguage, qtype)
    // Nunca a MESMA pergunta que acabou de ser respondida.
    if (args.avoid && body.trim() === args.avoid.trim()) {
      body = fallbackDiagnosticBody(
        args.targetSkill ?? resolvedObjective ?? "",
        responseLanguage,
        qtype === "explanation" ? "application" : "explanation",
      )
    }
    return body
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 1 — DIAGNÓSTICO ESTRUTURAL.
  //
  // O modelo NÃO escreve texto livre: preenche um schema sem campo para
  // explicação, definição, gabarito ou feedback, e o SERVIDOR monta o que
  // chega ao aluno. Pré-ensino não é questão de obediência: não há onde
  // escrever uma aula. A pergunta ainda passa pelo portão
  // `containsDefinition` (definição embutida na própria pergunta).
  // ───────────────────────────────────────────────────────────────────
  // RETENTATIVA: a questão pendente não chegou ao aluno. Reapresenta a MESMA
  // (mesmo id de missão — o cartão continua válido), escrita pelo servidor,
  // sem modelo e sem avaliação. Ver lib/skill/integrity.ts.
  if (unpresented && pending?.question) {
    const activity = activitySegment(pending.question) || pending.question
    const full = [prefixText, unpresentedQuestionNote(responseLanguage), activity].filter(Boolean).join("\n\n")
    const body = prePublishText(full, knowledgeAfter.readiness).text
    mark("unpresented_repeat")
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        writeText(writer, "unpresented-repeat", body)
        await persistThreadState(pending)
        await saveAssistant(body)
      },
    })
    return respond(stream, "unpresented-repeat")
  }

  if (!isFast && decision.phase === "diagnostic" && resolvedObjective && !forceFreeText) {
    // A questão anterior continua de pé: reapresenta a MESMA, sem modelo.
    // Fonte: a questão guardada no estado; se o estado não tiver sido salvo
    // (thread antiga, falha de escrita), a última fala do tutor — senão o
    // aluno levaria uma pergunta NOVA por ter dito "sim".
    const lastAssistantText =
      [...messages]
        .reverse()
        .find((m) => m.role === "assistant")
        ?.parts.filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim() ?? ""
    const pendingText = pending?.question || lastAssistantText
    if (awaitingAnswer && pendingText) {
      const repeated = repeatPendingQuestion(pendingText, responseLanguage, { fromState: !!pending?.question })
      if (repeated) {
        mark("repeat_pending_question")
        const full = prefixText ? `${prefixText}\n\n${repeated}` : repeated
        const stream = createUIMessageStream({
          execute: async ({ writer }) => {
            writeText(writer, "diag-repeat", full)
            await persistThreadState(pending)
            await saveAssistant(full)
          },
        })
        return respond(stream, "diagnostic-repeat")
      }
    }

    // Abertura escrita pelo SERVIDOR, enviada antes de o objeto fechar:
    // generateObject não transmite token a token.
    const ack = lastVerdicts.length === 1 ? overallVerdict(lastVerdicts) : null
    const opener = ack ? verdictAcknowledgement(ack, responseLanguage) : diagnosticOpener(responseLanguage)
    const head = prefixText ? `${prefixText}\n\n${opener}` : opener
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const id = "diag-1"
        writer.write({ type: "text-start", id })
        writer.write({ type: "text-delta", id, delta: head + "\n\n" })

        // ÂNCORAS: trechos verificados da análise + frases do texto REAL
        // relevantes ao alvo deste turno. Tudo literal por construção — a
        // pergunta ancorada não depende de a análise ter acertado os trechos.
        const anchors = materialFullText
          ? quoteBank(excerpts, relevantPassages(materialFullText, passageTerms), 14)
          : excerpts
        const rawBody = await buildDiagnosticBody({
          targetSkill: target?.skill ?? null,
          excerptsForAnchor: anchors,
          summary: materialAnalysis ? materialSummaryPrompt(materialAnalysis) : null,
          evidenceCount: knowledgeAfter.evidenceCount,
          avoid: pending?.question ?? null,
          // Com trechos literais em mãos, não reenvia o PDF.
          stripPdf: anchors.length > 0,
        })
        // O trecho em bloco é literal por construção; o ENUNCIADO é do modelo
        // e pode repetir parte do trecho entre aspas — mesma guarda.
        const body = prePublishText(
          materialFullText ? guardText(rawBody, materialFullText).text : rawBody,
          knowledgeAfter.readiness,
        ).text
        writer.write({ type: "text-delta", id, delta: body })
        writer.write({ type: "text-end", id })

        await persistThreadState({
          question: body,
          skill: target?.skill ?? sanitizeLabel(resolvedObjective),
          skillIndex: target?.index ?? null,
          kind: "diagnostic",
          priorAnswer: null, answerKeySealed: null, missionId: null,
        })
        await saveAssistant(`${head}\n\n${body}`)
      },
    })
    mark("diagnostic_stream_start")
    return respond(stream, "diagnostic-structured")
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 2 — MODELAGEM DO ESCOPO A PARTIR DO MATERIAL.
  //
  // SÍNCRONO de propósito: em background a análise competia com a resposta
  // e nem sempre salvava antes do turno seguinte (medido: 6/10). Pagando o
  // custo uma vez aqui, os turnos seguintes não reenviam o PDF.
  // ───────────────────────────────────────────────────────────────────
  if (!isFast && decision.phase === "material_analysis" && threadId && !materialAnalysis) {
    const opener = materialScopeOpener(responseLanguage)
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const id = "scope-1"
        writer.write({ type: "text-start", id })
        writer.write({ type: "text-delta", id, delta: opener + "\n\n" })

        const analysisMessages = await convertToModelMessages(
          withMaterialAsText(modelHistory, materialTexts, "full"),
        )
        const raw = await analyzeMaterial({
          model,
          messages: analysisMessages,
          objective: resolvedObjective,
          gradeLabel,
        })
        mark("analyze_material")
        // Análise sem conteúdo NENHUM é falha, não escopo: antes isso virava
        // "Dei uma olhada no seu material. Ele cobre:" seguido de nada.
        let analysis =
          raw && ((raw.concepts?.length ?? 0) > 0 || (raw.skills?.length ?? 0) > 0) ? raw : null
        // TRECHOS SÓ LITERAIS. O modelo às vezes parafraseia o que deveria
        // copiar; a âncora é exibida como citação, então paráfrase aqui seria
        // citação inventada. Quando há texto extraído, só sobrevive o que
        // está nele.
        if (analysis && materialFullText) {
          analysis = { ...analysis, excerpts: verifyExcerpts(analysis.excerpts ?? [], materialFullText) }
        }
        // AWAIT, não fire-and-forget (serverless congela o processo).
        if (analysis) await saveMaterialAnalysis(threadId, userId, analysis)

        // O OBJETIVO e as HABILIDADES saem do MATERIAL, não da frase do aluno
        // (princípio 1). "Tenho prova disso, me ajuda" não nomeia assunto.
        let fromMaterial = analysis ? canonicalize(analysis.skills ?? []) : []
        // O aluno JÁ disse o que cai (respondeu antes de a análise existir):
        // aplica o recorte agora e não pergunta de novo.
        const scopeKnown = !!tstate.scopeNote
        if (analysis && scopeKnown && fromMaterial.length > 0) {
          fromMaterial = await applyScopeAnswer({
            model,
            answer: tstate.scopeNote!,
            skills: fromMaterial,
            concepts: analysis.concepts ?? [],
          })
        }
        tstate = {
          ...tstate,
          skills: fromMaterial.length > 0 ? fromMaterial : tstate.skills,
          skillsFromMaterial: fromMaterial.length > 0 || tstate.skillsFromMaterial,
        }
        const objectiveNow = analysis?.topic ? sanitizeLabel(analysis.topic, 100) : resolvedObjective

        // RESPOSTA, montada pelo servidor:
        //  • análise ok, recorte desconhecido → o que o material cobre + a
        //    pergunta de recorte (fica PENDENTE e vira foco no turno seguinte);
        //  • análise ok, recorte já dito → o que cobre + a PRIMEIRA questão
        //    diagnóstica, já no que cai (sem perguntar de novo);
        //  • análise falhou → honesto, sem "não consegui ler o arquivo" (o
        //    texto FOI lido; isso empurrava o aluno a reenviar), e a pergunta
        //    de recorte fica pendente do mesmo jeito.
        let body: string
        let nextPending: ThreadState["pending"]
        if (analysis && scopeKnown) {
          const first = tstate.skills[0] ?? null
          const q = await buildDiagnosticBody({
            targetSkill: first,
            excerptsForAnchor: quoteBank(
              analysis.excerpts ?? [],
              relevantPassages(materialFullText, [first ?? "", ...(analysis.concepts ?? [])]),
              14,
            ),
            summary: materialSummaryPrompt(analysis),
            evidenceCount: 0,
            avoid: null,
            stripPdf: true,
          })
          body = `${renderMaterialScopeBody({ ...analysis, scopingQuestion: "" }, responseLanguage).trim()}\n\n${diagnosticOpener(responseLanguage)}\n\n${q}`
          nextPending = { question: q, skill: first ?? "", skillIndex: first ? 0 : null, kind: "diagnostic", priorAnswer: null, answerKeySealed: null, missionId: null }
        } else if (analysis) {
          body = renderMaterialScopeBody(analysis, responseLanguage)
          nextPending = analysis.scopingQuestion?.trim()
            ? { question: analysis.scopingQuestion.trim(), skill: "", skillIndex: null, kind: "scope", priorAnswer: null, answerKeySealed: null, missionId: null }
            : tstate.pending
        } else {
          body = scopeFallbackBody(responseLanguage)
          nextPending = { question: body, skill: "", skillIndex: null, kind: "scope", priorAnswer: null, answerKeySealed: null, missionId: null }
        }

        await saveThreadState(
          threadId,
          userId,
          { ...tstate, objective: objectiveNow, pending: nextPending },
          threadStateRow.rowId,
        )
        writer.write({ type: "text-delta", id, delta: body })
        writer.write({ type: "text-end", id })
        await saveAssistant(`${opener}\n\n${body}`)
      },
    })
    mark("material_scope_stream_start")
    return respond(stream, "material-scope-structured")
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 3 — ENSINO, REMEDIAÇÃO, INTEGRAÇÃO, SIMULADO (texto livre).
  //
  // Sem tools: a evidência é do servidor. O modelo recebe a fase e as
  // diretivas já DECIDIDAS (alvo, nível, tipo do erro, recorrência,
  // representação) e escreve a explicação.
  //
  // VALIDAÇÃO DA RESPOSTA (princípios 13 e 26): se a resposta terminar sem
  // próxima ação — ou devolvendo a condução ("quer fazer um exercício?") —,
  // o servidor acrescenta uma atividade de recuperação ativa. A regra "toda
  // intervenção termina com uma ação" deixa de depender de o modelo lembrar.
  // ───────────────────────────────────────────────────────────────────
  type Writer = Parameters<Parameters<typeof createUIMessageStream>[0]["execute"]>[0]["writer"]

  /**
   * Texto livre com todas as verificações do servidor. `lead` é o que JÁ
   * foi escrito no stream antes (prefixo, abertura) — entra no que é salvo,
   * mas não é reescrito.
   */
  const runFreeText = async (writer: Writer, lead: string) => {
    const result = streamText({
      model,
      system: systemPrompt,
      messages: modelMessages,
      abortSignal: req.signal,
    })
    // GUARDA DE CITAÇÕES NO STREAMING (princípio 1). Medido na regressão do
    // livro real: o modelo citou como exercício uma frase que não está na
    // obra, e ela foi EXIBIDA durante o streaming (a nota de correção só
    // vinha no fim). Agora todo trecho entre aspas/em bloco fica retido até
    // ser conferido contra o texto real; o que não confere nunca é exibido.
    const guard = !isFast && materialFullText ? new QuoteGuard(materialFullText) : null
    // Regra 31 (passagens 1b e 2c): prontidão escrita pelo modelo é
    // conferida com a do servidor; botão/campo falso em Markdown não sai.
    const publish = new PrePublishGuard(knowledgeAfter.readiness, { verdicts: lastVerdicts, language: responseLanguage })
    const textId = "llm-text"
    let text = ""
    writer.write({ type: "text-start", id: textId })
    try {
      for await (const delta of result.textStream) {
        const out = publish.push(guard ? guard.push(delta) : delta)
        if (out) {
          text += out
          writer.write({ type: "text-delta", id: textId, delta: out })
        }
      }
    } catch (e) {
      console.error("[atenis] falha no streaming do texto livre", String((e as Error)?.message ?? e).slice(0, 200))
      if (!text.trim()) {
        const fail =
          responseLanguage === "en"
            ? "I had a problem answering just now. Could you send that again?"
            : responseLanguage === "es"
              ? "Tuve un problema para responder ahora. ¿Puedes enviarlo de nuevo?"
              : "Tive um problema para responder agora. Pode mandar de novo?"
        text = fail
        writer.write({ type: "text-delta", id: textId, delta: fail })
      }
    }
    const tail = publish.push(guard ? guard.flush() : "") + publish.flush()
    if (publish.decisions.length > 0)
      console.warn("[atenis] verificação pré-publicação", JSON.stringify(publish.decisions.map((d) => d.kind)))
    if (tail) {
      text += tail
      writer.write({ type: "text-delta", id: textId, delta: tail })
    }
    writer.write({ type: "text-end", id: textId })

    // Trecho removido pela guarda: o exercício pode ter ficado sem o trecho.
    // O servidor acrescenta uma atividade sobre um trecho VERIFICADO.
    let quoteNote = ""
    if (guard && (guard.removed.length > 0 || guard.repaired.length > 0)) {
      console.warn(
        "[atenis] guarda de citação",
        JSON.stringify({ removed: guard.removed.length, repaired: guard.repaired.length, phase: decision.phase }),
      )
    }
    if (guard && guard.removed.length > 0) {
      const verified = verifyExcerpts(materialAnalysis?.excerpts ?? [], materialFullText)
      quoteNote = removedQuoteActivity(verified, target?.skill ?? null, responseLanguage, text)
      if (quoteNote) writeText(writer, "srv-quote-check", "\n\n" + quoteNote)
    }
    // Rede de segurança: depois da guarda, nada inventado deveria restar.
    if (!isFast && materialFullText) {
      const fake = fabricatedQuotes(text, materialFullText)
      if (fake.length > 0) {
        console.error("[atenis] citação inventada passou pela guarda", JSON.stringify({ n: fake.length }))
      }
    }

    // ELOGIO A RESPOSTA ERRADA. A evidência diz "errou"; se o texto abriu
    // com "você acertou", o aluno sai enganado. Corrige na mesma resposta.
    let praiseNote = ""
    if (!isFast && praisesWrongAnswer(text, lastVerdicts)) {
      praiseNote = praiseCorrectionNote(responseLanguage)
      console.warn("[atenis] texto elogiou resposta julgada errada — correção do servidor")
      writeText(writer, "srv-praise-check", "\n\n" + praiseNote)
    }

    const activityRequired = !isFast && isTeachingPhase && turnKind !== "correction_request"
    let appended = ""
    if (activityRequired && !endsWithActivity(quoteNote || text)) {
      appended = fallbackActivity(target?.skill ?? null, responseLanguage)
      console.warn(
        "[atenis] resposta sem próxima ação — atividade acrescentada pelo servidor",
        JSON.stringify({ phase: decision.phase, turnKind, askedPermission: asksPermissionToContinue(text) }),
      )
      writeText(writer, "srv-activity", "\n\n" + appended)
    }

    // TEACH-BACK no nível 3+ (princípio 16): exigência acrescentada ao MESMO
    // exercício quando o modelo não pediu.
    let teachBack = ""
    if (
      !isFast &&
      !appended &&
      decision.phase === "teach_practice" &&
      !confusionRep &&
      difficulty >= 3 &&
      !asksTeachBack(text)
    ) {
      teachBack = teachBackAddendum(responseLanguage)
      writeText(writer, "srv-teach-back", "\n\n" + teachBack)
    }

    const full = [lead, text, quoteNote, praiseNote, appended, teachBack].filter(Boolean).join("\n\n")
    // A próxima fala do aluno é julgada contra o FINAL desta resposta, que é
    // onde fica o exercício. Correção de texto não deixa questão.
    const nextPending: ThreadState["pending"] =
      isFast || turnKind === "correction_request"
        ? null
        : {
            question: full.slice(-4000),
            skill: target?.skill ?? "",
            skillIndex:
              decision.phase === "integration" || decision.phase === "simulation"
                ? null
                : target?.index ?? null,
            kind:
              decision.phase === "simulation"
                ? "simulation"
                : studentConfused && pending?.kind === "diagnostic"
                  ? "diagnostic"
                  : "exercise",
            priorAnswer: null, answerKeySealed: null, missionId: null,
          }
    await persistThreadState(nextPending)
    await saveAssistant(full)
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 2b — CONFUSÃO: REPRESENTAÇÃO ESTRUTURADA (princípios 9–12).
  //
  // Medido no cenário real: pedida a TABELA, o modelo escreveu a mesma
  // explicação em tópicos; pedida a ANALOGIA, escreveu "passo a passo". Aqui
  // o modelo preenche os campos da representação que o SERVIDOR escolheu, e
  // o servidor monta o formato. Incompleta → texto livre no mesmo stream,
  // com a diretiva e as mesmas verificações. Confusão sobre a PERGUNTA
  // diagnóstica pendente continua no caminho do diagnóstico (reformular sem
  // ensinar o que está sendo medido).
  // ───────────────────────────────────────────────────────────────────
  if (!isFast && confusionRep && pending?.kind !== "diagnostic") {
    const rep = confusionRep
    const stream = createUIMessageStream({
      originalMessages: messages,
      execute: async ({ writer }) => {
        const lead = [prefixText, representationOpener(responseLanguage)].filter(Boolean).join("\n\n")
        writeText(writer, "rep-lead", lead + "\n\n")
        const obj = await generateRepresentation({
          model,
          id: rep.id,
          instruction: rep.instruction,
          skill: target?.skill ?? null,
          objective: resolvedObjective ?? "",
          gradeLabel,
          language: responseLanguage,
          materialSummary: materialAnalysis ? materialSummaryPrompt(materialAnalysis) : null,
          vocabulary: materialAnalysis?.vocabulary ?? [],
          materialText: materialFullText,
          directives: tstate.directives,
          messages: modelMessages,
        })
        mark("representation_structured")
        let body = obj ? renderRepresentation(rep.id, obj, responseLanguage) : null
        if (body && materialFullText && fabricatedQuotes(body, materialFullText).length > 0) body = null
        // Regra 31 também no corpo montado (antes saía sem a verificação).
        if (body) body = prePublishText(body, knowledgeAfter.readiness).text
        if (body) {
          writeText(writer, "rep-body", body)
          await persistThreadState({
            question: body.slice(-4000),
            skill: target?.skill ?? "",
            skillIndex: target?.index ?? null,
            kind: "exercise",
            priorAnswer: null, answerKeySealed: null, missionId: null,
          })
          await saveAssistant(`${lead}\n\n${body}`)
          return
        }
        console.warn("[atenis] representação estruturada incompleta — texto livre", rep.id)
        await runFreeText(writer, lead)
      },
    })
    return respond(stream, "representation-structured")
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 3a — SIMULADO ESTRUTURADO (quando há material).
  //
  // O simulado em texto livre inventava trechos atribuídos ao livro (medido:
  // 5 num único simulado). Aqui o modelo escolhe trechos VERIFICADOS por
  // índice e escreve só os enunciados; o servidor monta. Se não sair um
  // simulado válido, cai no texto livre — no MESMO stream, com as mesmas
  // verificações.
  // ───────────────────────────────────────────────────────────────────
  if (!isFast && decision.phase === "simulation" && materialFullText) {
    const opener =
      responseLanguage === "en"
        ? "Here's a mock test built from your material."
        : responseLanguage === "es"
          ? "Aquí va un simulacro a partir de tu material."
          : "Montei um simulado a partir do seu material."
    const stream = createUIMessageStream({
      originalMessages: messages,
      execute: async ({ writer }) => {
        const lead = [prefixText, opener].filter(Boolean).join("\n\n")
        writeText(writer, "sim-lead", lead + "\n\n")
        const passages = relevantPassages(materialFullText, passageTerms)
        const bank = quoteBank(materialAnalysis?.excerpts ?? [], passages)
        const qs = await generateSimulation({
          model,
          objective: resolvedObjective ?? "",
          gradeLabel,
          language: responseLanguage,
          skills,
          bank,
          questionStyle: materialAnalysis?.questionStyle ?? null,
          materialText: materialFullText,
          concepts: [...(materialAnalysis?.concepts ?? []), ...(materialAnalysis?.vocabulary ?? [])],
          broadConcepts: materialAnalysis?.concepts ?? [],
        })
        mark("simulation_structured")
        if (qs) {
          const body = prePublishText(
            guardText(renderSimulation(qs, bank, responseLanguage), materialFullText).text,
            knowledgeAfter.readiness,
          ).text
          writeText(writer, "sim-body", body)
          await persistThreadState({ question: body.slice(-4000), skill: "", skillIndex: null, kind: "simulation", priorAnswer: null, answerKeySealed: null, missionId: null })
          await saveAssistant(`${lead}\n\n${body}`)
          return
        }
        console.warn("[atenis] simulado estruturado sem questões válidas — texto livre")
        await runFreeText(writer, lead)
      },
    })
    return respond(stream, "simulation-structured")
  }

  // ───────────────────────────────────────────────────────────────────
  // CAMINHO 3b — ENSINO, REMEDIAÇÃO, INTEGRAÇÃO, SIMULADO sem material.
  //
  // Sem tools: a evidência é do servidor. O modelo recebe a fase e as
  // diretivas já DECIDIDAS (alvo, nível, tipo do erro, recorrência,
  // representação) e escreve a explicação. VALIDAÇÃO DA RESPOSTA
  // (princípios 1, 13 e 26) em runFreeText.
  // ───────────────────────────────────────────────────────────────────
  const stream = createUIMessageStream({
    originalMessages: messages,
    execute: async ({ writer }) => {
      if (prefixText) writeText(writer, "srv-prefix", prefixText + "\n\n")
      await runFreeText(writer, prefixText)
    },
  })
  mark("stream_start")
  return respond(stream, "free-text")
}
