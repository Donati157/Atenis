// test/navigation/sidebar.test.ts
//
// A sidebar do aluno foi corrigida na ORIGEM: itens de staff não são
// renderizados pra aluno. Estes testes travam duas coisas:
//
//   1. a decisão por papel (função pura);
//   2. o componente realmente usa essa decisão e NÃO esconde nada com CSS.
//
// Evidência de produção (HTML por papel no domínio oficial) é separada —
// isto aqui é a rede de regressão.

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { sidebarNav } from "../../lib/navigation/sidebar"

const SRC = readFileSync(
  join(import.meta.dirname, "..", "..", "components", "chat-dashboard.tsx"),
  "utf8",
)

describe("sidebarNav — aluno", () => {
  const aluno = sidebarNav("student")

  it("não vê o menu antigo: Meu tutor e Matérias", () => {
    expect(aluno.showMeuTutor).toBe(false)
    expect(aluno.showMaterias).toBe(false)
  })

  it("não vê Gestão", () => {
    expect(aluno.showGestao).toBe(false)
    expect(aluno.isStaff).toBe(false)
    expect(aluno.isAdminOrLeader).toBe(false)
  })

  it("vê Preparação, Correção e Conta", () => {
    expect(aluno.showPreparacao).toBe(true)
    expect(aluno.showCorrecao).toBe(true)
    expect(aluno.showConta).toBe(true)
  })

  it('a ação principal é "Novo objetivo", não "Nova conversa"', () => {
    expect(aluno.primaryActionLabel).toBe("Novo objetivo")
    expect(aluno.threadsLabel).toBe("Objetivos")
    expect(aluno.threadsEmptyLabel).toContain("objetivos")
  })

  it("papel ausente, vazio ou desconhecido cai no menu de ALUNO (fail-closed)", () => {
    for (const role of [null, undefined, "", "   ", "aluno", "Student", "hacker"]) {
      const nav = sidebarNav(role)
      expect(nav.isStaff, `role=${JSON.stringify(role)}`).toBe(false)
      expect(nav.showMeuTutor).toBe(false)
      expect(nav.showMaterias).toBe(false)
      expect(nav.primaryActionLabel).toBe("Novo objetivo")
    }
  })
})

describe("sidebarNav — staff", () => {
  it("professor mantém a navegação administrativa", () => {
    const nav = sidebarNav("professor")
    expect(nav.isStaff).toBe(true)
    expect(nav.showGestao).toBe(true)
    expect(nav.showMeuTutor).toBe(true)
    expect(nav.showMaterias).toBe(true)
    expect(nav.primaryActionLabel).toBe("Nova conversa")
    expect(nav.threadsLabel).toBe("Conversas")
  })

  it("admin e leadership também, com gestão ampliada", () => {
    for (const role of ["admin", "leadership"]) {
      const nav = sidebarNav(role)
      expect(nav.isStaff, role).toBe(true)
      expect(nav.isAdminOrLeader, role).toBe(true)
      expect(nav.showGestao).toBe(true)
      expect(nav.showMaterias).toBe(true)
    }
  })

  it("professor NÃO é admin/leadership", () => {
    expect(sidebarNav("professor").isAdminOrLeader).toBe(false)
  })

  it("papel vem com espaço/caixa diferente do banco e ainda funciona", () => {
    expect(sidebarNav(" Admin ").isStaff).toBe(true)
  })
})

describe("chat-dashboard usa a decisão — e não CSS", () => {
  it("as seções de staff são montadas condicionalmente", () => {
    expect(SRC).toContain("{nav.showGestao && (")
    expect(SRC).toContain("{nav.showMeuTutor && (")
    expect(SRC).toContain("{nav.showMaterias && (")
  })

  it('os rótulos vêm de nav, sem ternário solto de "Nova conversa"', () => {
    expect(SRC).toContain("nav.primaryActionLabel")
    expect(SRC).toContain("{nav.threadsLabel}")
    expect(SRC).not.toMatch(/isStaff\s*\?\s*"Nova conversa"/)
    expect(SRC).not.toMatch(/isStaff\s*\?\s*"Conversas"/)
  })

  it("nenhuma seção de staff é escondida com hidden/display:none", () => {
    // Se alguém "corrigir" a sidebar com CSS, o link continua no HTML e no
    // DOM. Olhamos o wrapper de cada seção — do gate até a heading.
    const sections: Array<[string, string]> = [
      ["Gestão", "{nav.showGestao && ("],
      ["Meu tutor", "{nav.showMeuTutor && ("],
      ["Matérias", "{nav.showMaterias && ("],
    ]
    for (const [heading, gate] of sections) {
      const start = SRC.indexOf(gate)
      expect(start, gate).toBeGreaterThan(-1)
      const end = SRC.search(new RegExp(`\\n\\s*${heading}\\n`))
      expect(end, heading).toBeGreaterThan(start)

      const wrapper = SRC.slice(start, end)
      // `hidden` puro (não a variante responsiva `sm:hidden`) esconderia a
      // seção mantendo-a no HTML.
      expect(wrapper, heading).not.toMatch(/className="[^"]*(^|[\s"])hidden[\s"]/)
      expect(wrapper, heading).not.toMatch(/display:\s*none/)
      expect(wrapper, heading).not.toMatch(/\binvisible\b/)
    }
  })

  it("a entrada de Plano existe e aponta pra página que lê o banco", () => {
    expect(SRC).toContain('href="/dashboard/plano"')
  })

  it("o botão mobile de nova thread também respeita o papel", () => {
    // Era o ponto que tinha ficado pra trás: existem DOIS botões
    // (header sm+ e o sm:hidden dentro da sidebar).
    const hits = SRC.match(/nav\.primaryActionLabel/g) ?? []
    expect(hits.length).toBeGreaterThanOrEqual(3)
  })
})
