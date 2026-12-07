// lib/navigation/sidebar.ts
//
// A NAVEGAÇÃO DO ATENIS, como função pura do papel do usuário.
//
// Decisão de produto (dez/2026): a sidebar é UMA SÓ, igual para todo mundo,
// com exatamente quatro seções nesta ordem:
//
//   CONVERSAS · PREPARAÇÃO · CORREÇÃO · CONTA
//
// A conversa é o centro: o aluno entra escrevendo "tenho prova de química
// semana que vem", não escolhendo matéria, trilha ou módulo. Tudo o que não
// é uma dessas quatro seções saiu da navegação principal — "Meu tutor",
// "Matérias", "Revisar hoje", "Trilha", "Insights".
//
// O que NÃO mudou, e não pode mudar por causa de navegação:
//   • As rotas continuam existindo e protegidas no servidor. Sumir do menu
//     nunca foi, e não é, controle de acesso.
//   • Staff continua chegando às páginas de gestão — por um menu separado no
//     cabeçalho, fora da experiência de estudo (`showGestaoMenu`). As
//     páginas de gestão não linkam entre si; sem esse menu, um admin ficaria
//     sem caminho para Professores, Liderança e Admins.
//
// Regra dura herdada: diferença por papel é de RENDERIZAÇÃO, nunca de CSS.
// Item que alguém não deve ver não é montado.

export type UserRole = string | null | undefined

const STAFF_ROLES = ["professor", "leadership", "admin"] as const
const ADMIN_OR_LEADER_ROLES = ["admin", "leadership"] as const

/** As seções da sidebar, na ordem em que aparecem. Não há outras. */
export const SIDEBAR_SECTIONS = ["conversas", "preparacao", "correcao", "conta"] as const
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number]

export const SECTION_TITLES: Record<SidebarSection, string> = {
  conversas: "Conversas",
  preparacao: "Preparação",
  correcao: "Correção",
  conta: "Conta",
}

/** Itens fixos da seção CONTA, na ordem. */
export const ACCOUNT_ITEMS = [
  { id: "plano", label: "Plano", href: "/dashboard/plano" },
  { id: "ajuda", label: "Ajuda & FAQ", href: "/ajuda" },
  { id: "sair", label: "Sair", href: null },
] as const

export interface SidebarNav {
  /** professor, leadership ou admin. */
  isStaff: boolean
  /** admin ou leadership — subconjunto de staff com gestão ampliada. */
  isAdminOrLeader: boolean
  /** Seções da sidebar, em ordem. Igual para todos os papéis. */
  sections: readonly SidebarSection[]
  primaryActionLabel: string
  threadsLabel: string
  threadsEmptyLabel: string
  /** Menu de gestão no CABEÇALHO, separado da experiência de estudo. */
  showGestaoMenu: boolean
}

function normalizeRole(role: UserRole): string {
  return typeof role === "string" ? role.trim().toLowerCase() : ""
}

export function sidebarNav(role: UserRole): SidebarNav {
  const normalized = normalizeRole(role)
  const isStaff = (STAFF_ROLES as readonly string[]).includes(normalized)
  const isAdminOrLeader = (ADMIN_OR_LEADER_ROLES as readonly string[]).includes(normalized)

  return {
    isStaff,
    isAdminOrLeader,
    // Mesma sidebar para aluno de escola, aluno independente e staff.
    sections: SIDEBAR_SECTIONS,
    primaryActionLabel: "Nova conversa",
    threadsLabel: SECTION_TITLES.conversas,
    threadsEmptyLabel: "Suas conversas aparecem aqui. Comece escrevendo o que você precisa estudar.",
    showGestaoMenu: isStaff,
  }
}

/**
 * RÓTULO DO PAPEL REAL, para o rodapé da sidebar.
 *
 * Vem do `profiles.role` do usuário autenticado — nunca de um valor fixo.
 * `null` quando não há papel: preferimos não mostrar nada a inventar
 * "Aluno" para uma conta cujo papel não sabemos. Papel desconhecido aparece
 * como veio, porque é dado real e escondê-lo esconderia um problema.
 */
export function roleLabel(role: UserRole, isSuperAdmin = false): string | null {
  const r = normalizeRole(role)
  if (!r) return null
  if (r === "admin") return isSuperAdmin ? "Super-admin" : "Administrador"
  const labels: Record<string, string> = {
    student: "Aluno",
    professor: "Professor",
    leadership: "Liderança",
  }
  return labels[r] ?? r
}
