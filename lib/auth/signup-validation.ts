// lib/auth/signup-validation.ts
//
// Validação e MENSAGENS DE ERRO do cadastro por e-mail/senha.
//
// POR QUE É UM MÓDULO SEPARADO
// Duas razões. A primeira é testabilidade: são funções puras, e o que elas
// decidem (quem entra, o que o usuário lê quando falha) é exatamente o tipo
// de regra que não deveria viver dentro de um componente de 500 linhas.
//
// A segunda é a mais importante: MENSAGEM DE ERRO É SUPERFÍCIE DE ATAQUE.
// "Esse e-mail já está cadastrado" confirma, para qualquer um, que uma
// pessoa tem conta no Atenis — é enumeração de usuários, e com alunos
// menores de idade isso não é um detalhe. Toda mensagem daqui é genérica de
// propósito, e a tradução acontece num lugar só para não haver a variante
// descuidada em algum caminho esquecido.

/** Resultado de validação. `null` = passou. */
export type ValidationError = string | null

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function validateEmail(raw: string): ValidationError {
  const email = raw.trim()
  if (!email) return "Digite seu e-mail."
  if (email.length > 254) return "E-mail muito longo."
  if (!EMAIL_RE.test(email)) return "Esse e-mail não parece válido."
  return null
}

/**
 * Política de senha.
 *
 * Mínimo 8 com letra e número. Não exijo símbolo: para o público do Atenis
 * (6º ao 12º ano) exigir símbolo empurra para senha anotada no caderno ou
 * reutilizada, que é pior do que uma senha de 8 caracteres só deste site.
 * O Supabase ainda aplica a política dele por cima — esta checagem existe
 * para dar erro imediato em vez de round trip.
 */
export const PASSWORD_MIN = 8

export function validatePassword(pw: string): ValidationError {
  if (!pw) return "Escolha uma senha."
  if (pw.length < PASSWORD_MIN) return `A senha precisa ter pelo menos ${PASSWORD_MIN} caracteres.`
  if (pw.length > 72) return "A senha pode ter no máximo 72 caracteres."
  if (!/[a-zA-Z]/.test(pw)) return "A senha precisa ter pelo menos uma letra."
  if (!/[0-9]/.test(pw)) return "A senha precisa ter pelo menos um número."
  return null
}

export function validatePasswordMatch(pw: string, confirm: string): ValidationError {
  if (!confirm) return "Repita a senha."
  if (pw !== confirm) return "As duas senhas não são iguais."
  return null
}

export function validateFullName(raw: string): ValidationError {
  const name = raw.trim()
  if (!name) return "Digite seu nome."
  if (name.length < 2) return "Nome muito curto."
  if (name.length > 120) return "Nome muito longo."
  return null
}

/**
 * MENSAGEM SEGURA para erro do Supabase Auth.
 *
 * Regra: nunca revelar se um e-mail existe. O Supabase, com confirmação de
 * e-mail ligada, já devolve sucesso fingido para e-mail repetido — mas
 * algumas configurações devolvem "User already registered", e esse texto
 * não pode chegar à tela.
 *
 * Também não repassa texto cru do provedor: mensagem de infraestrutura em
 * inglês no meio de um cadastro em português não ajuda ninguém e às vezes
 * vaza detalhe de implementação.
 */
export function safeAuthErrorMessage(raw: string | null | undefined): string {
  const msg = (raw ?? "").toLowerCase()

  // Já cadastrado → mensagem NEUTRA, idêntica ao caminho de sucesso do
  // ponto de vista de quem está sondando.
  if (msg.includes("already registered") || msg.includes("already been registered") ||
      msg.includes("user already exists")) {
    return "Se esse e-mail ainda não tiver conta, você vai receber um link de confirmação. Se já tiver, use “Entrar”."
  }
  if (msg.includes("rate limit") || msg.includes("too many requests") ||
      msg.includes("email rate limit exceeded")) {
    return "Muitas tentativas em pouco tempo. Espere alguns minutos e tente de novo."
  }
  if (msg.includes("password") && (msg.includes("weak") || msg.includes("short") ||
      msg.includes("at least"))) {
    return `Escolha uma senha mais forte (mínimo ${PASSWORD_MIN} caracteres, com letra e número).`
  }
  if (msg.includes("invalid email") || msg.includes("email address") && msg.includes("invalid")) {
    return "Esse e-mail não parece válido."
  }
  if (msg.includes("signup") && msg.includes("disabled")) {
    return "Os cadastros estão temporariamente fechados. Tente mais tarde."
  }
  if (msg.includes("captcha")) {
    return "Não foi possível validar que você não é um robô. Recarregue a página e tente de novo."
  }
  // Fallback: nada de texto cru.
  return "Não consegui criar sua conta agora. Tente de novo em alguns instantes."
}

/**
 * MENSAGEM SEGURA para erro de LOGIN.
 *
 * Aqui a regra é ainda mais estrita: "senha incorreta" e "e-mail não
 * cadastrado" têm de produzir A MESMA frase, senão o formulário de login
 * vira um verificador de quem tem conta.
 */
export function safeLoginErrorMessage(raw: string | null | undefined): string {
  const msg = (raw ?? "").toLowerCase()
  if (msg.includes("email not confirmed") || msg.includes("not confirmed")) {
    return "Confirme seu e-mail antes de entrar. Procure o link que enviamos (olhe no spam também)."
  }
  if (msg.includes("rate limit") || msg.includes("too many")) {
    return "Muitas tentativas em pouco tempo. Espere alguns minutos e tente de novo."
  }
  // Credencial inválida E usuário inexistente caem aqui, de propósito.
  return "E-mail ou senha incorretos."
}

/**
 * O cadastro criou sessão ou está esperando confirmação de e-mail?
 *
 * Com `mailer_autoconfirm` desligado (o caso do Atenis em produção), o
 * `signUp` devolve `session: null` e o aluno precisa clicar no link. Tratar
 * isso como falha mandaria a pessoa de volta pro formulário achando que não
 * deu certo — quando a conta foi criada.
 */
export function needsEmailConfirmation(session: unknown): boolean {
  return session === null || session === undefined
}
