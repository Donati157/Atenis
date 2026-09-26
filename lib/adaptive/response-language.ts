// lib/adaptive/response-language.ts
//
// Decide, no servidor, em que idioma a resposta deve sair.
//
// POR QUE EXISTE
// Só dizer "espelhe o idioma do aluno" no prompt não funcionou: o stack
// inteiro (BASE_SYSTEM, VOICE_PROMPT, gradeContextPrompt,
// TEACHING_METHODS_PROMPT com ~600 linhas e frases-modelo literais) está
// escrito em português. Testado em produção: pergunta em inglês recebia
// resposta em português.
//
// Então a decisão sai do modelo e vem pro código — mesma ideia da fase
// pedagógica. Heurística simples de stopwords, sem dependência nova, e uma
// diretiva explícita injetada como ÚLTIMA camada do system prompt (a mais
// saliente).

export type ResponseLanguage = "pt" | "en" | "es"

// Afirmações curtas ("sim", "ok", "yes") ficam FORA de propósito: elas não
// devem decidir idioma sozinhas — nesses casos o caller cai no contexto
// recente da conversa.
const STOPWORDS: Record<ResponseLanguage, readonly string[]> = {
  pt: [
    "que", "não", "nao", "com", "uma", "para", "pra", "você", "voce", "meu",
    "minha", "sobre", "como", "quero", "preciso", "tenho", "estudar", "ajuda",
    "ajudar", "prova", "aula", "por", "isso", "está", "esta", "são", "sao",
    "mais", "também", "tambem", "então", "entao", "muito", "obrigado",
    "explica", "explicar", "favor", "esse", "essa", "aqui", "agora", "fazer",
    "faz", "entendi", "entender", "dúvida", "duvida", "capítulo", "capitulo",
  ],
  en: [
    "the", "and", "for", "you", "your", "with", "this", "that", "have",
    "help", "study", "test", "exam", "about", "what", "how", "can", "could",
    "would", "please", "thanks", "understand", "explain", "want", "need",
    "my", "is", "are", "was", "does", "chapter", "again", "question",
  ],
  es: [
    "con", "una", "usted", "quiero", "necesito", "tengo", "estudiar",
    "ayuda", "ayúdame", "ayudame", "examen", "clase", "esto", "también",
    "tambien", "entonces", "gracias", "puedes", "capítulo", "pregunta",
  ],
}

// Palavras que existem em pt e es — não servem pra desempatar.
const PT_ES_AMBIGUOUS = new Set([
  "que", "con", "para", "sobre", "como", "por", "esto", "esta", "está",
  "son", "muy", "mas", "más", "também", "tambien", "entonces",
  "capítulo", "capitulo", "una", "pregunta",
])

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\s']+/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * Detecta o idioma de um texto. Devolve null quando não há sinal
 * suficiente (texto curto tipo "sim", "ok", "continua").
 */
export function detectLanguage(text: string): ResponseLanguage | null {
  const tokens = tokenize(text)
  if (tokens.length === 0) return null

  const score: Record<ResponseLanguage, number> = { pt: 0, en: 0, es: 0 }
  for (const t of tokens) {
    for (const lang of ["pt", "en", "es"] as const) {
      if (!STOPWORDS[lang].includes(t)) continue
      // Palavra ambígua entre pt/es pontua menos, pra não decidir sozinha.
      score[lang] += PT_ES_AMBIGUOUS.has(t) ? 0.3 : 1
    }
  }

  // Marcadores ortográficos fortes — resolvem pt vs es sem depender de
  // contagem de stopwords.
  if (/[ñ¿¡]/.test(text) || /\b(examen|ayúdame|ayudame|quiero|necesito|gracias)\b/i.test(text)) {
    score.es += 2
  }
  // ç, ã, õ praticamente só existem em português.
  if (/[çãõ]/i.test(text)) score.pt += 2

  const ranked = [...(["pt", "en", "es"] as const)].sort(
    (a, b) => score[b] - score[a],
  )
  const top = ranked[0]
  const second = ranked[1]

  // Sem sinal, ou empate: devolve null e o caller usa o contexto recente.
  if (score[top] < 1) return null
  if (score[top] === score[second]) return null
  return top
}

/**
 * Idioma da resposta a partir do histórico. Usa a última mensagem do aluno;
 * se ela for curta/ambígua ("sim", "ok"), cai nas anteriores — é isso que
 * faz "continua" seguir o idioma da conversa em vez de resetar.
 */
export function resolveResponseLanguage(
  userTexts: readonly string[],
): ResponseLanguage | null {
  for (let i = userTexts.length - 1; i >= 0; i--) {
    const found = detectLanguage(userTexts[i])
    if (found) return found
  }
  return null
}

const LABEL: Record<ResponseLanguage, string> = {
  pt: "PORTUGUÊS (português brasileiro)",
  en: "ENGLISH",
  es: "ESPAÑOL",
}

/**
 * Diretiva explícita de idioma. Vai como ÚLTIMA camada do system prompt
 * justamente pra vencer o viés das camadas anteriores, que são em português.
 */
export function languageDirectivePrompt(lang: ResponseLanguage): string {
  return `## IDIOMA DA RESPOSTA — OBRIGATÓRIO

O servidor detectou o idioma da mensagem do aluno. Sua resposta DEVE ser
inteiramente em **${LABEL[lang]}**.

- Vale para a resposta COMPLETA: títulos, enunciados de questão, feedback,
  tudo. Não só a primeira frase.
- As instruções que você recebeu acima estão em português por conveniência
  interna do sistema. Elas NÃO definem o idioma da resposta, e você NUNCA
  deve copiar frases-modelo delas literalmente — traduza a intenção.
- O idioma do MATERIAL anexado também não define o idioma da resposta.
  Pode preservar termos técnicos do material quando fizer diferença
  pedagógica.
${
  lang === "en"
    ? "\nWrite the entire reply in English."
    : lang === "es"
      ? "\nEscribe toda la respuesta en español."
      : "\nEscreva a resposta inteira em português."
}`
}
