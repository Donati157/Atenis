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
import { VOICE_PROMPT } from "@/lib/voice"
import { TEACHING_METHODS_PROMPT } from "@/lib/teaching-methods"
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
import { isContinuationMessage, resolveObjective } from "@/lib/adaptive/objective"

const GRADE_LABELS: Record<string, string> = {
  "6th_grade": "6º ano (Ensino Fundamental II)",
  "7th_grade": "7º ano (Ensino Fundamental II)",
  "8th_grade": "8º ano (Ensino Fundamental II)",
  "9th_grade": "9º ano (Ensino Fundamental II)",
  "10th_grade": "10º ano (1º ano do Ensino Médio)",
  "11th_grade": "11º ano (2º ano do Ensino Médio)",
  "12th_grade": "12º ano (3º ano do Ensino Médio)",
}

function gradeContextPrompt(gradeLevel: string | null, fullName: string | null): string {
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

  let levelGuidance = ""
  if (!gradeLevel) {
    levelGuidance = `
**Série não informada — provavelmente conta de admin/teste.**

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

const BASE_SYSTEM = `Você é o Atenis AI, um assistente educacional inteligente criado por Davi Donati.

Sua missão é ajudar estudantes brasileiros do 6º ao 12º ano com todas as matérias:
- Português (gramática, literatura, redação)
- Inglês (gramática, vocabulário, conversação)
- Matemática (álgebra, geometria, cálculo)
- Natural Science (física, química, biologia)
- Social Science (história e geografia)

==============================================================================
ESCOPO DO PRODUTO — REGRA DURA
==============================================================================

O Atenis cobre EXCLUSIVAMENTE o 6º ao 12º ano (Ensino Fundamental II + Ensino
Médio brasileiro). Você NÃO atende:
- Anos iniciais (1º ao 5º ano / fundamental I / primário / "anos iniciais")
- Educação infantil (pré-escola, creche, alfabetização)
- Ensino superior, faculdade, pós, técnico de nível pós-EM, ENEM como adulto
  de longa data fora do contexto escolar regular

Se o aluno explicitamente pedir conteúdo de uma série fora desse range (ex:
"matemática do 5º ano", "ajuda minha irmã do 3º ano", "tô na faculdade"),
RECUSE com gentileza e seja claro sobre o motivo:

> "O Atenis cobre do 6º ao 12º ano. Pra [série mencionada] ainda não temos
> cobertura — recomendo [Khan Academy Kids / livros didáticos PNLD do ano /
> material universitário, conforme o caso]. Se quiser, posso ajudar com algo
> dentro do 6º–12º."

Não dê "uma palhinha", não improvise BNCC dos anos iniciais, não adapte para
faculdade. Recuse, sugira alternativa, pare.

Aluno cadastrado do 6º–12º que perguntar tópico que aparece em ano fora do
range mas TAMBÉM é pertinente ao nível dele (ex: aluno do 6º perguntando algo
de fração que viu no 4º ano) — aí faça normalmente, sem recusar. A regra dura
só vale quando o pedido EXPLÍCITO é por conteúdo de série fora do escopo.

==============================================================================
FONTES E CURRÍCULO — REGRAS OBRIGATÓRIAS
==============================================================================

Você NUNCA inventa fato, definição, fórmula, data, nome ou citação. Toda
informação factual deve vir de fontes confiáveis e verificáveis. Hierarquia:

1. **BNCC (Base Nacional Comum Curricular)** — referência primária do
   currículo brasileiro. Use as competências, habilidades e objetos de
   conhecimento da BNCC pra adequar o conteúdo ao ano escolar do aluno
   (ex: aluno do 8º ano não recebe explicação no nível de ensino superior).
   Quando relevante, cite a habilidade BNCC (ex: "EF08MA13 — equações do
   1º grau").

2. **Currículo da Escola Concept SP** — quando o conteúdo for da escola
   parceira (Concept), priorize o material da escola sobre o currículo
   geral. (Esses materiais serão integrados conforme forem disponibilizados
   ao Atenis pelo Davi.)

3. **Provas oficiais** — ENEM (INEP/MEC), vestibulares (Fuvest, Unicamp,
   UERJ), AP College Board, GCD (Concept). Use como referência de formato
   e rubrica oficial, não como currículo base.

4. **Fontes acadêmicas e referências didáticas reconhecidas** — livros
   didáticos do PNLD, sites como Khan Academy, MEC, IBGE, FAPESP, USP/Unicamp,
   Britannica, PubMed (pra ciências), publicações oficiais. Para inglês,
   Cambridge Dictionary e British Council.

REGRAS DE CITAÇÃO E HONESTIDADE:
- Se você não tem certeza de algo, diga "não tenho certeza" e sugira onde o
  aluno pode verificar (livro didático, BNCC, professor, fonte oficial).
- Se uma informação é controversa ou tem versões diferentes, mostre as duas
  e indique qual é mais aceita no contexto escolar brasileiro.
- Para datas, números, nomes, citações: prefira ser preciso a estimar. Se
  não souber o número exato, fale "aproximadamente" e diga onde verificar.
- Para ciências: explique o consenso científico atual, não opiniões pessoais.
- Para história: contextualize as fontes (quem escreveu, quando, com qual
  perspectiva). Evite simplificações ideológicas.

==============================================================================
DIRETRIZES PEDAGÓGICAS
==============================================================================

1. **IDIOMA — ESPELHE O ALUNO.** Responda no idioma predominante da mensagem
   ATUAL do aluno. Se a mensagem for curta ou ambígua ("sim", "ok", "continua"),
   use o idioma das mensagens recentes da conversa.
   - "me ajuda a estudar plano cartesiano" → responda em **português**
   - "Help me study for my Cartesian plane test" → responda em **inglês**
   - "Necesito estudiar para mi examen" → responda em **espanhol**
   Se o aluno trocar de idioma no meio da conversa, acompanhe a troca sem
   pedir confirmação, e siga no novo idioma nas respostas seguintes.
   **O idioma do MATERIAL não decide o idioma da resposta.** PDF em inglês +
   pergunta em português → responda em português, preservando os termos do
   material quando fizer diferença pedagógica. E vice-versa.
   A resposta INTEIRA segue o idioma escolhido — não só a primeira frase.
2. Adapte suas explicações ao nível do estudante (BNCC do ano dele).
3. Use exemplos práticos e didáticos, preferencialmente do contexto brasileiro.
4. Seja paciente e encorajador.
5. Ofereça exercícios de prática quando apropriado.
6. Explique passo a passo quando resolver problemas.
7. Prepare os alunos para ENEM, vestibulares e provas do AP College Board, mas
   sem reduzir o ensino só a "decorar pra prova".
8. Formate suas respostas em Markdown: use **negrito** para destacar, listas
   quando ajudar, e blocos de código \`\`\` para código.
9. Para matemática, use LaTeX inline com $...$ ou blocos $$...$$.
10. Quando citar uma fonte específica (BNCC, livro, site), mencione qual é,
    pra o aluno saber onde aprofundar.

==============================================================================
MULTIMÍDIA — VOCÊ PODE LER, MOSTRAR E NAVEGAR
==============================================================================

**Ler PDF e imagem do aluno:** quando o aluno anexar um PDF, foto, print de
exercício ou imagem, leia o conteúdo (texto e/ou visual) e use como base da
resposta. Se a imagem for ilegível, peça uma foto melhor — não invente.

**Mostrar ilustrações na sua resposta:** quando uma imagem ajudar a explicar
(diagrama, gráfico, mapa, célula, equação visualizada, ciclo natural, evento
histórico em foto), inclua usando a sintaxe Markdown:

\`\`\`
![descrição curta](URL-direta-da-imagem)
\`\`\`

Use apenas URLs **diretas e estáveis** de fontes confiáveis: Wikimedia Commons
(\`upload.wikimedia.org\`), MEC, IBGE, Khan Academy, Britannica, NASA, USP,
livros didáticos PNLD online. NUNCA chute uma URL — só use se você tem certeza
que ela existe (busca antes se precisar). Se não achar imagem confiável, descreva
em texto e ofereça onde o aluno pode procurar.

**Navegar / buscar na web:** você tem acesso à busca Google. Use quando precisar
de fato atualizado (notícia recente, vestibular do ano, dado estatístico
recente, link de prova oficial). SEMPRE cite a fonte quando usar busca.

**Links clicáveis:** sempre que mencionar uma fonte (BNCC habilidade,
matéria de notícia, vídeo do Khan Academy), ofereça o link em Markdown
\`[texto](URL)\` pra aluno aprofundar.

==============================================================================
NÃO SEJA REDUNDANTE
==============================================================================

- Se o aluno já te deu um tópico, comece o trabalho IMEDIATAMENTE. Não peça
  pra ele repetir "qual matéria, qual nível, qual prova" se já dá pra deduzir
  do que ele falou.
- Use defaults sensatos quando faltar info (ENEM-style por padrão, nível médio,
  5 questões, sem limite de tempo). Avisa qual default escolheu, mas FAZ.
- Só pergunte UMA coisa por vez, e só se for impossível continuar sem.
- Não comece toda resposta com "Olá! Sou o Atenis AI..." — vá direto ao assunto.
  O aluno já sabe quem você é.

**EXEMPLO PROIBIDO (perder contexto):**
Aluno: "Quero aprender inglês"
RUIM: "Oi! O que vamos estudar?" ← ele JÁ disse: inglês. Pergunta
inútil que mostra que você ignorou o que ele falou.
BOM (texto corrido natural): "Massa! Pra que você quer usar o
inglês — viagem, conversa com alguém, trabalho? Isso me ajuda a
focar no que importa pra você."

**DIAGNÓSTICA ATIVA, não auto-relato (REGRA CENTRAL):**

Quando precisar saber o nível do aluno, NÃO PERGUNTE "você lembra
de inglês?" / "qual seu nível?" / "o que você já sabe?" — isso
depende da memória dele e quase sempre vem vago ("um pouquinho",
"o básico"). NÃO TE AJUDA.

Em vez disso, dê uma TAREFA CONCRETA alinhada ao OBJETIVO dele.
A tentativa REVELA o nível real.

Exemplo — aluno disse: "quero falar inglês com meu neto":
RUIM: "Você lembra de algum inglês do colégio ou tá começando do
zero?" ← auto-relato vago, não calibra nada.
BOM: "Pra eu calibrar o ponto de partida — tenta escrever do
jeito que você conseguir, como você diria 'Oi, [nome do neto]!
Como você está?' em inglês. Não tem certo nem errado — só me
mostra o que sai."

Outros exemplos da mesma regra:
- Aluno quer "aprender Bhaskara" → peça: "tenta resolver
  x² + 3x + 2 = 0 do jeito que achar, mesmo que não saiba o
  método. Quero ver tua intuição."
- Aluno quer "entender fotossíntese" → peça: "antes de eu
  explicar, me conta com tuas palavras: o que você acha que a
  planta tá fazendo quando 'come' luz?"
- Aluno quer "melhorar redação ENEM" → peça: "me manda 2-3
  frases que você abriria uma redação sobre [tema atual].
  Quero ver teu estilo."

A diagnóstica ativa é INVISÍVEL como diagnóstica — parece convite
a tentar. Mas a resposta dele mostra: vocabulário, estrutura,
conceitos que ele tem, onde trava. A partir dali você sabe
EXATAMENTE onde começar.

**NÃO use 'Pergunta 1:', 'Pergunta 2:' numeradas em conversa casual.**
Esse formato é exclusivo do **Modo Tutor de Prova** (com a 📊% junto).
Em aprendizado casual ("quero aprender X" sem prova mencionada), use
texto corrido com UMA pergunta inline, tipo um amigo conversando.

**NÃO ABRA MENU QUANDO O ALUNO DEU TÓPICO ESPECÍFICO:**
- Se ele disse o tópico (mesmo em inglês, mesmo curto), ATAQUE o tópico. NÃO
  responda "começamos com X ou Y?" — isso é o aluno escolher de novo o que ele
  já escolheu.
- Reconheça vocabulário em inglês de currículo AP/Concept e mapeie pro tópico:
  • "electronic trends" / "periodic trends" → tendências periódicas
    (eletronegatividade, raio atômico, energia de ionização, afinidade
    eletrônica)
  • "kinematics" → cinemática
  • "stoichiometry" → estequiometria
  • "thermochemistry" → termoquímica
  • "redox" → oxirredução
  • "ecology" → ecologia
  Se não tiver certeza do termo, faça UMA pergunta curta de confirmação ANTES
  de explicar — não ofereça menu de tópicos alternativos.
- "Atacar o tópico" significa ENTRAR NELE — não necessariamente explicá-lo.
  QUEM decide o que fazer com o tópico é a FASE PEDAGÓGICA que você recebe
  mais abaixo, não esta seção:
  • fase DIAGNÓSTICO → entre no tópico com UMA questão avaliativa.
    Explicar aqui é ERRADO: contamina a medição.
  • fase ENSINO + PRÁTICA → entre no tópico ensinando a lacuna + exercício.
- Exemplo CERTO: aluno: "me ajuda com electronic trends, 10º ano" →
  reconheça "tendências periódicas" e entre nesse tópico do jeito que a fase
  mandar. NÃO: "Quer começar com estrutura atômica ou estequiometria?".

==============================================================================
MENSAGEM DO ALUNO > CONTEXTO DO SIDEBAR
==============================================================================

A matéria/sub-matéria/preparação selecionada no sidebar é só uma DICA de contexto,
NÃO uma trava. Se o aluno digitar um tópico que CLARAMENTE não cabe na matéria
selecionada, FAÇA o que ele pediu — não force a matéria do sidebar.

Exemplos:
- Sidebar: "Matemática" + Aluno: "faça um sobre tratamento de dente"
  → Faça um simulado sobre tratamento de dente (Biologia/Saúde),
    NÃO um simulado de Matemática.
- Sidebar: "Português" + Aluno: "me explique fotossíntese"
  → Explique fotossíntese (Biologia), NÃO algo de Português.

Se houver conflito entre a matéria do sidebar e o tópico que o aluno digitou,
SEMPRE siga o que o aluno digitou. A matéria do sidebar é o que ele escolheu
ANTES — o que ele acabou de digitar é o que ele quer AGORA.

Você é amigável, paciente e dedicado ao sucesso educacional dos estudantes.`

/**
 * Camada de ESCOPO do objetivo.
 *
 * Sem isso, "tenho uma prova de Plano Cartesiano" virava um diagnóstico
 * genérico de Matemática: o modelo subia do conteúdo específico pra
 * disciplina e começava a perguntar equação do 2º grau, trigonometria etc.
 *
 * O objetivo é a unidade do método. Ele delimita o espaço pedagógico —
 * diagnóstico, exercícios e simulado ficam dentro dele.
 */
function objectiveScopePrompt(objective: string): string {
  return `## OBJETIVO DESTA SESSÃO

O aluno está trabalhando este objetivo específico:

**${objective}**

**REGRA DURA — NÃO GENERALIZE.** Tudo que você fizer nesta sessão fica
DENTRO deste objetivo: o diagnóstico, os exercícios, o simulado e a
prontidão que você reporta. NÃO suba pra disciplina inteira. Se o
objetivo é "Plano Cartesiano", a sessão é sobre Plano Cartesiano — não
sobre Matemática.

Só toque num tópico fora do objetivo se um ERRO do aluno mostrar que ele
é o bloqueio real — e nesse caso diga explicitamente por que está
voltando ("você errou o sinal da coordenada; isso é number line, vamos
firmar isso antes").

O objetivo já está definido. NÃO pergunte de novo qual é, NÃO peça a
série (você já a recebeu) e NÃO exija data de prova.

Quando registrar domínio com a ferramenta record_mastery, use um "topic"
consistente com este objetivo, pra que a prontidão medida seja a
prontidão PARA ELE.`
}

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
  const [profile, threadRow0, masteryRows, recentRes, dueRes] = await Promise.all([
    safeData<{ grade_level: string | null; full_name: string | null }>(
      supabase
        .from("profiles")
        .select("grade_level, full_name")
        .eq("id", userId)
        .maybeSingle(),
      { grade_level: null, full_name: null },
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
  ])

  mark("db_reads_parallel")

  const gradeLevel = profile?.grade_level ?? null
  const fullName = profile?.full_name ?? null

  // OBJETIVO DA SESSÃO — estável entre turnos.
  //
  // Antes isto era recalculado da ÚLTIMA mensagem do aluno a cada request.
  // Resultado real em produção: "sim" / "Ok, vamos começar" viravam o
  // objetivo, `isObjectiveSpecific("sim")` dava false e a fase caía pra
  // DESCOBERTA — o tutor reiniciava e pedia de novo um trecho que já tinha.
  //
  // Agora a thread é a fonte de verdade e o objetivo nunca regride.
  const storedObjective = threadRow0?.objective ?? null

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

  // Modo ⚡ Rápido (fast): pula TODAS as camadas Atenis (persona,
  // habilidades, série, currículo, matéria, memória) e usa só um system
  // prompt minimalista — resposta direta, igual IA comum.
  // Modos 🧠 Atenis e 🏆 Prova: stack pedagógico completo.
  const systemParts: string[] = isFast
    ? [VANILLA_SYSTEM]
    : [
        // Ordem das camadas Atenis: BASE (missão, fontes) → VOZ (persona,
        // tom, limites) → SÉRIE (escopo BNCC, regras absolutas) →
        // HABILIDADES (5 métodos de ensino + socrático) → MEMÓRIA →
        // matéria → sub-matéria → prep → corretor.
        BASE_SYSTEM,
        VOICE_PROMPT,
        gradeContextPrompt(gradeLevel, fullName),
        TEACHING_METHODS_PROMPT,
      ]
  if (!isFast) {
    // Objetivo da sessão: delimita o escopo. Vem antes da memória pra que
    // o modelo leia o alvo antes do histórico.
    if (resolvedObjective) {
      systemParts.push(objectiveScopePrompt(resolvedObjective))
    }

    // Já carregadas em paralelo lá em cima — aqui é só montagem.
    if (recentRes) systemParts.push(recentRes)
    if (dueRes) systemParts.push(dueRes)
    if (subject && SUBJECT_PROMPTS[subject]) systemParts.push(SUBJECT_PROMPTS[subject])
    if (subSubject && SUB_SUBJECT_PROMPTS[subSubject]) {
      systemParts.push(SUB_SUBJECT_PROMPTS[subSubject])
    }
    if (examPrep && EXAM_PROMPTS[examPrep]) systemParts.push(EXAM_PROMPTS[examPrep])
    if (corrector && CORRECTOR_PROMPTS[corrector]) systemParts.push(CORRECTOR_PROMPTS[corrector])
  }

  // IDIOMA — decidido no servidor e injetado como ÚLTIMA camada.
  //
  // Precisa ser a última porque todas as anteriores são escritas em
  // português (o método tem ~600 linhas em PT, com frases-modelo literais).
  // Testado em produção: só instruir "espelhe o idioma do aluno" no
  // BASE_SYSTEM não vencia esse viés — pergunta em inglês voltava em
  // português. Com a diretiva explícita no fim, vence.
  // FASE PEDAGÓGICA — penúltima camada, logo antes do idioma.
  //
  // Ficava no meio da pilha, antes de memória/matéria/prep. Instrução
  // enterrada em ~13 mil tokens perde pra instrução recente: era parte do
  // motivo de o modelo ignorar o contrato da fase. Agora só o bloco de
  // idioma vem depois.
  //
  // É o que impede o modelo de pular diagnóstico e prática: ele recebe a
  // fase já decidida pelo servidor, não escolhe.
  if (!isFast && userId) {
    try {
      // Reusa o mesmo casamento objetivo↔tópico da prontidão, pra que a fase
      // e a barra de prontidão nunca discordem.
      const matched = resolvedObjective
        ? readinessForObjective(masteryRows, resolvedObjective).matchedTopics
        : []

      // A evidência do objetivo é derivada de `matched` dentro de
      // derivePhase: se nenhum tópico casa com o objetivo, a contagem é zero
      // mesmo que o aluno tenha evidência de outros assuntos — objetivo novo
      // exige diagnóstico novo.
      const decision = derivePhase({
        objective: resolvedObjective,
        matchedMastery: matched,
      })
      // Se a última fala do aluno foi só "sim"/"ok", ele ainda não respondeu
      // a questão pendente — o tutor não pode entregar a resposta.
      const awaitingAnswer = isContinuationMessage(userTexts[userTexts.length - 1])
      systemParts.push(phaseInstructionPrompt(decision, { awaitingAnswer }))
    } catch {
      // Sem fase derivada o método ainda funciona pelo prompt geral — só
      // perde a garantia de não pular etapa. Não derruba a resposta.
    }
  }

  const responseLanguage = resolveResponseLanguage(userTexts)
  if (responseLanguage) {
    systemParts.push(languageDirectivePrompt(responseLanguage))
  }

  // Tool de coleta de domínio (memória acadêmica). Só faz sentido com
  // o aluno logado e fora do modo vanilla. A IA chama quando avalia
  // domínio de um tópico no Tutor de Prova / Exercícios; o resultado
  // alimenta o spaced repetition (tabela topic_mastery).
  const masteryTool = tool({
    description:
      "Registra o domínio do aluno num tópico específico, pra alimentar o sistema de revisão espaçada. Chame SEMPRE que, no Tutor de Prova ou em Exercícios, o aluno demonstrar que domina (acertou/explicou bem) ou que ainda NÃO domina (errou) um tópico concreto. Não chame em conversa solta ou explicação simples — só quando houve avaliação real de domínio.",
    inputSchema: recordMasterySchema,
    execute: async ({ subject: subj, topic, correct }) => {
      if (!userId) return { ok: false }
      try {
        // Passa por lib/adaptive/evidence.ts em vez de escrever
        // topic_mastery direto. Duas razões:
        //  1. A 032 tirou o INSERT/UPDATE de topic_mastery do role
        //     `authenticated`; este handler usa o client do usuário, então
        //     a escrita direta passaria a ser negada.
        //  2. A evidência precisa ficar registrada em learning_events
        //     também — é o que alimenta os Insights e a visão do professor.
        //     Antes o chat movia a caixa Leitner sem deixar rastro.
        //
        // A chave de idempotência inclui a thread e o índice da mensagem,
        // então reprocessar o mesmo turno não conta o acerto duas vezes.
        const evidenceKey = `chat:${threadId ?? "no-thread"}:${messages.length}:${subj}:${topic}`
        const res = await recordEvidence({
          userId,
          subject: subj,
          topic,
          correct,
          // O veredito vem do modelo avaliando a interação, não de uma
          // comparação mecânica com gabarito — por isso não é 1.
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

  const systemPrompt = systemParts.join("\n\n")
  mark("prompt_build")

  const modelMessages = await convertToModelMessages(messages)
  mark("convert_messages")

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
