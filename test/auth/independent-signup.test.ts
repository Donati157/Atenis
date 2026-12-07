// test/auth/independent-signup.test.ts
//
// Cadastro do ALUNO INDEPENDENTE (sem escola).
//
// Dois travamentos reais encontrados na auditoria:
//
//  1. /auth/complete tratava "sem série" como perfil INCOMPLETO e mandava o
//     aluno pra um formulário exigindo a série — a mesma série que o cadastro
//     aberto marca como "(opcional)". Bastava o localStorage sumir (outro
//     navegador, aba anônima, voltar depois) pra cair nessa armadilha.
//
//  2. O formulário de completar perfil validava `!gradeLevel` e barrava.
//
// Estes testes leem o código-fonte porque o que está sendo travado é uma
// REGRA DE ADMISSÃO, não a saída de uma função — e foi exatamente numa regra
// dessas que o aluno ficou preso.

import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dirname, "..", "..")
const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

const complete = read("components/complete-signup-client.tsx")
const signup = read("components/sign-up-form.tsx")

describe("série é opcional para o aluno, do cadastro à entrada", () => {
  it("o cadastro aberto marca a série como opcional", () => {
    expect(signup).toMatch(/other_grade/)
    expect(signup).toMatch(/\(opcional\)/)
  })

  it("o cadastro aberto NÃO valida a série do aluno independente", () => {
    const i = signup.indexOf('if (school === "other")')
    const outro = signup.slice(i, signup.indexOf("} else {", i))
    expect(outro).not.toMatch(/Selecione sua série/)
  })

  it("/auth/complete NÃO exige série para considerar o aluno completo", () => {
    expect(complete).toMatch(/const studentOk = role === "student"/)
    expect(complete).not.toMatch(/role === "student" && \(profile\?\.grade_level/)
  })

  it("o formulário de completar perfil não barra aluno sem série", () => {
    expect(complete).not.toMatch(/formRole === "student" && !gradeLevel/)
    expect(complete).not.toMatch(/setFormError\("Selecione sua série\."\)/)
  })

  it("/dashboard NÃO devolve o aluno sem série para /auth/complete (loop)", () => {
    // Medido no navegador em dez/2026: /auth/complete dizia "Tudo pronto!" e
    // mandava para /dashboard; /dashboard mandava de volta. 88 requisições em
    // loop, aluno preso. As duas pontas precisam da MESMA regra.
    const dash = read("app/dashboard/page.tsx")
    expect(dash).not.toMatch(/role === "student" && !profile\.grade_level/)
    expect(dash).not.toMatch(/studentMissingGrade/)
    // professor continua precisando das séries que leciona
    expect(dash).toMatch(/teacherMissingGrades/)
  })

  it("professor e liderança CONTINUAM com seus requisitos", () => {
    expect(complete).toMatch(/formRole === "professor" && totalAssignments === 0/)
    expect(complete).toMatch(/formRole === "leadership" && !leadershipTitle\.trim\(\)/)
    expect(complete).toMatch(/emailIsLeadership/)
  })
})

describe("nenhum vínculo institucional é exigido", () => {
  it("o esquema não tem school_id nem organization_id obrigatórios", () => {
    // Varre todas as migrations: se alguém adicionar vínculo institucional
    // obrigatório, este teste quebra antes de chegar em produção.
    const dir = join(ROOT, "scripts")
    const sqls = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n")
    expect(sqls).not.toMatch(/add column[^\n]*school_id/i)
    expect(sqls).not.toMatch(/add column[^\n]*organization_id/i)
    expect(sqls).not.toMatch(/school_id uuid not null/i)
  })

  it("o intent do aluno independente não carrega dado institucional", () => {
    const bloco = signup.slice(signup.indexOf("const intent ="), signup.indexOf("try {"))
    expect(bloco).toMatch(/school: "other"/)
    expect(bloco).toMatch(/teaching_grades: null/)
    expect(bloco).toMatch(/leadership_title: null/)
  })

  it("o chat não consulta professor, turma ou escola", () => {
    const route = read("app/api/chat/route.ts")
    expect(route).not.toMatch(/from\(["']teacher/)
    expect(route).not.toMatch(/teaching_grades/)
    expect(route).not.toMatch(/school_id|organization_id/)
  })

  it("ler o próprio modelo não exige ser staff", () => {
    const nextStep = read("app/api/adaptive/next-step/route.ts")
    // A checagem de staff só existe pra ler o modelo de OUTRO aluno.
    const i = nextStep.indexOf('requested !== user.id')
    expect(i).toBeGreaterThan(-1)
    const guarda = nextStep.indexOf('role !== "professor"')
    expect(guarda).toBeGreaterThan(i)
  })
})

describe("nenhum gate de assinatura bloqueia o estudo", () => {
  it("as rotas do aluno não checam entitlement", () => {
    for (const f of [
      "app/api/chat/route.ts",
      "app/api/adaptive/next-step/route.ts",
      "app/api/threads/[id]/route.ts",
    ]) {
      const src = read(f)
      expect(src, f).not.toMatch(/isEntitled|subscription_status|requireSubscription/)
    }
  })
})

describe("login e cadastro", () => {
  it("o login aceita e-mail/senha e Google", () => {
    const login = read("components/login-form.tsx")
    expect(login).toMatch(/signInWithPassword/)
    expect(login).toMatch(/provider: "google"/)
  })

  it("o cadastro aceita e-mail/senha E Google", () => {
    // Este teste era o inverso: travava que o cadastro era SÓ Google, pra
    // avisar se a tela mudasse de natureza. Ele disparou — e por um bom
    // motivo. A auditoria mostrou que o provider Google está DESLIGADO no
    // Supabase (`/auth/v1/settings` lista apenas `email`), então o único
    // caminho de entrada do produto não funcionava: ninguém conseguia criar
    // conta.
    //
    // Agora os dois caminhos existem, e é isso que fica travado: tirar o
    // cadastro por e-mail deixaria o produto dependente outra vez de um
    // provider que pode estar desligado.
    expect(signup).toMatch(/signInWithOAuth/)
    expect(signup).toMatch(/supabase\.auth\.signUp\(/)
  })
})
