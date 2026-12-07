// test/navigation/sidebar.test.ts
//
// A NAVEGAÇÃO DEFINITIVA (dez/2026): uma sidebar só, igual para todos, com
// EXATAMENTE quatro seções nesta ordem — Conversas · Preparação · Correção ·
// Conta — e a identidade real (papel + e-mail) no rodapé. Gestão sai da
// sidebar e vai para um menu do cabeçalho, só para staff.
//
// Estes testes travam a decisão (função pura) e o componente (código-fonte),
// porque o que importa aqui é o que é MONTADO — item escondido com CSS
// continua no DOM.

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  ACCOUNT_ITEMS,
  SECTION_TITLES,
  SIDEBAR_SECTIONS,
  roleLabel,
  sidebarNav,
} from "../../lib/navigation/sidebar"
import { EXAM_PREPS, CORRECTORS } from "../../lib/subjects"

const SRC = readFileSync(
  join(import.meta.dirname, "..", "..", "components", "chat-dashboard.tsx"),
  "utf8",
)
const ASIDE = SRC.slice(SRC.indexOf("<aside"), SRC.indexOf("</aside>"))

describe("estrutura da sidebar", () => {
  it("tem EXATAMENTE quatro seções, nesta ordem", () => {
    expect([...SIDEBAR_SECTIONS]).toEqual(["conversas", "preparacao", "correcao", "conta"])
  })

  it("a sidebar é a MESMA para todos os papéis", () => {
    for (const role of ["student", "professor", "leadership", "admin", null, "hacker"]) {
      expect(sidebarNav(role).sections, String(role)).toEqual(SIDEBAR_SECTIONS)
    }
  })

  it("o componente monta as quatro seções na ordem — e nenhuma outra", () => {
    const ids = [...ASIDE.matchAll(/aria-labelledby="sb-([a-z]+)"/g)].map((m) => m[1])
    expect(ids).toEqual(["conversas", "preparacao", "correcao", "conta"])
    const titles = [...ASIDE.matchAll(/<h3[\s\S]*?>\s*(?:<[^>]+\/>\s*)?([^<{]+?|\{nav\.threadsLabel\})\s*<\/h3>/g)]
      .map((m) => m[1].trim())
    expect(titles).toEqual(["{nav.threadsLabel}", "Preparação", "Correção", "Conta"])
    expect(SECTION_TITLES.conversas).toBe("Conversas")
  })

  it("os módulos antigos SAÍRAM da sidebar", () => {
    for (const fora of [
      "Meu tutor",
      "Matérias",
      "Revisar hoje",
      "Trilha de estudos",
      "Insights",
      "Sessão guiada",
      "/dashboard/plan\"",
      "/dashboard/insights",
      "/dashboard/estudar",
      "Gestão",
    ]) {
      expect(ASIDE, fora).not.toContain(fora)
    }
  })

  it("Preparação lista ENEM, Vestibular e AP College Board", () => {
    expect(EXAM_PREPS.map((e) => e.label)).toEqual(["ENEM", "Vestibular", "AP College Board"])
    expect(ASIDE).toMatch(/EXAM_PREPS\.map/)
  })

  it("Correção lista Redação ENEM, Correção AP e Ensaio GCD", () => {
    expect(CORRECTORS.map((c) => c.label)).toEqual(["Redação ENEM", "Correção AP", "Ensaio GCD"])
    expect(ASIDE).toMatch(/CORRECTORS\.map/)
  })

  it("Conta tem Plano, Ajuda & FAQ e Sair — nesta ordem", () => {
    expect(ACCOUNT_ITEMS.map((i) => i.label)).toEqual(["Plano", "Ajuda & FAQ", "Sair"])
    const conta = ASIDE.slice(ASIDE.indexOf('aria-labelledby="sb-conta"'))
    const iPlano = conta.indexOf("<span>Plano</span>")
    const iAjuda = conta.indexOf("<span>Ajuda &amp; FAQ</span>")
    const iSair = conta.indexOf("<span>Sair</span>")
    expect(iPlano).toBeGreaterThan(-1)
    expect(iAjuda).toBeGreaterThan(iPlano)
    expect(iSair).toBeGreaterThan(iAjuda)
  })
})

describe("Conversas é o centro", () => {
  it('"Nova conversa" para todos', () => {
    for (const role of ["student", "admin", null]) {
      expect(sidebarNav(role).primaryActionLabel).toBe("Nova conversa")
      expect(sidebarNav(role).threadsLabel).toBe("Conversas")
    }
  })

  it("o botão de nova conversa fica DENTRO da seção Conversas, visível sempre", () => {
    const conversas = ASIDE.slice(
      ASIDE.indexOf('aria-labelledby="sb-conversas"'),
      ASIDE.indexOf('aria-labelledby="sb-preparacao"'),
    )
    expect(conversas).toMatch(/onClick=\{newChat\}/)
    expect(conversas).not.toMatch(/sm:hidden/)
  })

  it("cada conversa mostra o OBJETIVO de estudo associado", () => {
    expect(ASIDE).toMatch(/t\.objective && \(/)
    expect(ASIDE).toMatch(/\{t\.objective\}/)
  })
})

describe("identidade real no rodapé", () => {
  it("papel REAL, nunca valor fixo", () => {
    expect(roleLabel("student")).toBe("Aluno")
    expect(roleLabel("professor")).toBe("Professor")
    expect(roleLabel("leadership")).toBe("Liderança")
    expect(roleLabel("admin")).toBe("Administrador")
    expect(roleLabel("admin", true)).toBe("Super-admin")
  })

  it("sem papel: não inventa 'Aluno'", () => {
    expect(roleLabel(null)).toBeNull()
    expect(roleLabel("")).toBeNull()
  })

  it("papel desconhecido aparece como veio (é dado real)", () => {
    expect(roleLabel("coordenador")).toBe("coordenador")
  })

  it("o rodapé lê papel do profile e e-mail do usuário autenticado", () => {
    expect(SRC).toMatch(/roleLabelFor\(profile\?\.role, isSuperAdmin\(user\.id\)\)/)
    expect(ASIDE).toMatch(/data-testid="sidebar-role"/)
    expect(ASIDE).toMatch(/\{user\.email\}/)
    // a série não entra mais no rodapé: só papel + e-mail
    expect(ASIDE).not.toMatch(/gradeLabel/)
  })
})

describe("gestão continua acessível a staff — fora da sidebar", () => {
  it("aluno não vê o menu de gestão", () => {
    expect(sidebarNav("student").showGestaoMenu).toBe(false)
    expect(sidebarNav(null).showGestaoMenu).toBe(false)
    expect(sidebarNav("hacker").showGestaoMenu).toBe(false)
  })

  it("professor, liderança e admin veem", () => {
    for (const role of ["professor", "leadership", "admin"]) {
      expect(sidebarNav(role).showGestaoMenu, role).toBe(true)
    }
  })

  it("o menu é MONTADO condicionalmente, não escondido com CSS", () => {
    expect(SRC).toMatch(/\{nav\.showGestaoMenu && \(/)
    const menu = SRC.slice(SRC.indexOf("{nav.showGestaoMenu && ("), SRC.indexOf("{/* Ação principal"))
    // Nenhum ITEM de gestão é escondido por CSS. (O rótulo "Gestão" usa
    // `hidden sm:inline` — esconde só o texto no celular, o botão continua;
    // isso é responsividade, não controle de quem vê.)
    const links = [...menu.matchAll(/<Link[\s\S]*?<\/Link>/g)].map((m) => m[0])
    expect(links.length).toBe(5)
    for (const l of links) {
      expect(l).not.toMatch(/\bhidden\b/)
      expect(l).not.toMatch(/display:\s*none/)
    }
  })

  it("mantém as mesmas guardas de papel de antes", () => {
    const menu = SRC.slice(SRC.indexOf("{nav.showGestaoMenu && ("), SRC.indexOf("<aside"))
    expect(menu).toMatch(/href="\/dashboard\/students"/)
    expect(menu).toMatch(/isAdminOrLeader && \([\s\S]*?\/dashboard\/teachers/)
    expect(menu).toMatch(/profile\?\.role === "admin" && isSuperAdmin\(user\.id\) && \([\s\S]*?\/dashboard\/admins/)
    expect(menu).toMatch(/isStaff && \([\s\S]*?\/dashboard\/material/)
  })
})
