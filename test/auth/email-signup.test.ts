// CADASTRO POR E-MAIL/SENHA.
//
// Existe porque o Google era o ÚNICO caminho de entrada do Atenis — e o
// provider Google está DESLIGADO no Supabase (`/auth/v1/settings` lista só
// `email`). Nenhum aluno conseguia se cadastrar.
//
// O foco destes testes é o que pode machucar: mensagem de erro que vaza
// quem tem conta, e senha fraca passando.

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  PASSWORD_MIN,
  needsEmailConfirmation,
  safeAuthErrorMessage,
  safeLoginErrorMessage,
  validateEmail,
  validateFullName,
  validatePassword,
  validatePasswordMatch,
} from "@/lib/auth/signup-validation"

const ROOT = join(import.meta.dirname, "..", "..")
const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

describe("validação de e-mail", () => {
  it("aceita e-mail comum", () => {
    expect(validateEmail("aluno@exemplo.com")).toBeNull()
    expect(validateEmail("  aluno.silva+tag@sub.exemplo.com.br  ")).toBeNull()
  })
  for (const bad of ["", "aluno", "aluno@", "@exemplo.com", "aluno@exemplo", "a b@c.com"]) {
    it(`rejeita ${JSON.stringify(bad)}`, () => {
      expect(validateEmail(bad)).not.toBeNull()
    })
  }
  it("rejeita e-mail absurdamente longo", () => {
    expect(validateEmail("a".repeat(250) + "@exemplo.com")).not.toBeNull()
  })
})

describe("política de senha", () => {
  it("aceita senha com letra e número no mínimo exigido", () => {
    expect(validatePassword("atenis2026")).toBeNull()
  })
  it(`rejeita menos de ${PASSWORD_MIN} caracteres`, () => {
    expect(validatePassword("aten26")).not.toBeNull()
  })
  it("rejeita só letras", () => {
    expect(validatePassword("atenistutor")).not.toBeNull()
  })
  it("rejeita só números", () => {
    expect(validatePassword("12345678")).not.toBeNull()
  })
  it("rejeita vazio", () => {
    expect(validatePassword("")).not.toBeNull()
  })
  it("rejeita acima do limite do bcrypt (72 bytes)", () => {
    expect(validatePassword("a1".repeat(40))).not.toBeNull()
  })
  it("exige que as duas senhas batam", () => {
    expect(validatePasswordMatch("atenis2026", "atenis2026")).toBeNull()
    expect(validatePasswordMatch("atenis2026", "atenis2027")).not.toBeNull()
    expect(validatePasswordMatch("atenis2026", "")).not.toBeNull()
  })
})

describe("validação de nome", () => {
  it("aceita nome normal e rejeita vazio ou curto", () => {
    expect(validateFullName("Davi Donati")).toBeNull()
    expect(validateFullName("  ")).not.toBeNull()
    expect(validateFullName("D")).not.toBeNull()
  })
})

describe("mensagens de erro NÃO revelam quem tem conta", () => {
  it("e-mail já cadastrado não é confirmado ao visitante", () => {
    const msg = safeAuthErrorMessage("User already registered")
    expect(msg).not.toMatch(/já (está|existe|tem)\s+(cadastrad|conta)/i)
    expect(msg).toMatch(/se esse e-mail ainda não tiver conta/i)
  })

  it("senha errada e usuário inexistente dão a MESMA frase no login", () => {
    const a = safeLoginErrorMessage("Invalid login credentials")
    const b = safeLoginErrorMessage("User not found")
    expect(a).toBe(b)
    expect(a).toBe("E-mail ou senha incorretos.")
  })

  it("nunca repassa texto cru do provedor", () => {
    for (const cru of [
      "Database error saving new user",
      "unexpected_failure: connection refused at 10.0.0.3:5432",
      "AuthApiError: invalid JWT signature",
    ]) {
      const msg = safeAuthErrorMessage(cru)
      expect(msg).not.toContain(cru)
      expect(msg).toMatch(/^[^A-Z]*[A-ZÀ-Ú]/) // português, frase própria
    }
  })

  it("traduz limite de tentativas em instrução útil", () => {
    expect(safeAuthErrorMessage("email rate limit exceeded")).toMatch(/muitas tentativas/i)
    expect(safeLoginErrorMessage("Too many requests")).toMatch(/muitas tentativas/i)
  })

  it("e-mail não confirmado explica o que fazer", () => {
    expect(safeLoginErrorMessage("Email not confirmed")).toMatch(/confirme seu e-mail/i)
  })
})

describe("confirmação de e-mail não é tratada como falha", () => {
  it("sessão nula significa 'confira seu e-mail', não erro", () => {
    expect(needsEmailConfirmation(null)).toBe(true)
    expect(needsEmailConfirmation(undefined)).toBe(true)
    expect(needsEmailConfirmation({ access_token: "x" })).toBe(false)
  })
})

describe("o formulário usa o caminho seguro", () => {
  const form = read("components/sign-up-form.tsx")
  const login = read("components/login-form.tsx")

  it("chama signUp do Supabase, sem endpoint próprio de senha", () => {
    expect(form).toMatch(/supabase\.auth\.signUp\(/)
  })

  it("manda role e grade_level em options.data (a trigger valida)", () => {
    const i = form.indexOf("supabase.auth.signUp(")
    const bloco = form.slice(i, i + 700)
    expect(bloco).toMatch(/emailRedirectTo/)
    expect(bloco).toMatch(/full_name/)
    expect(bloco).toMatch(/role: intent\.role/)
    expect(bloco).toMatch(/grade_level/)
  })

  it("NUNCA pede 'admin' no cadastro", () => {
    expect(form).not.toMatch(/role:\s*["']admin["']/)
  })

  it("todo erro de auth passa pela tradução segura", () => {
    expect(form).toMatch(/safeAuthErrorMessage\(/)
    expect(form).not.toMatch(/setError\((?:signUpError|oauthError)\.message\)/)
    expect(login).toMatch(/safeLoginErrorMessage\(/)
    expect(login).not.toMatch(/setError\(error\.message\)/)
  })

  it("mostra tela de confirmação em vez de mandar pro dashboard", () => {
    expect(form).toMatch(/needsEmailConfirmation\(data\.session\)/)
    expect(form).toMatch(/Confirme seu e-mail/)
  })

  it("o erro aparece UMA vez só na tela", () => {
    expect((form.match(/role="alert"/g) ?? []).length).toBe(1)
  })
})

describe("recuperação de senha existe e usa o Supabase", () => {
  it("há tela de esqueci a senha e de redefinir", () => {
    expect(() => read("app/auth/forgot-password/page.tsx")).not.toThrow()
    expect(() => read("app/auth/reset-password/page.tsx")).not.toThrow()
  })
})
