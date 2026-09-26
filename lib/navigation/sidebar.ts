// lib/navigation/sidebar.ts
//
// Quem vê o quê na sidebar, como função pura do papel do usuário.
//
// Por que isto existe como módulo em vez de booleanos soltos no componente:
// a navegação do ALUNO é decisão de produto, não detalhe de layout. O aluno
// entra pelo OBJETIVO ("tenho prova de Plano Cartesiano"), não pela taxonomia
// escolar — então "Meu tutor" e "Matérias" saíram do menu dele. Staff continua
// com a navegação completa porque precisa navegar por turma/matéria.
//
// Regra dura: a diferença é de RENDERIZAÇÃO, nunca de CSS. Item que o aluno
// não deve ver não é escondido com `hidden` — ele não é montado. Esconder com
// classe deixaria o link no HTML e no DOM.
//
// As rotas continuam existindo e protegidas no servidor; sumir do menu não é,
// e nunca foi, controle de acesso.

export type UserRole = string | null | undefined

const STAFF_ROLES = ["professor", "leadership", "admin"] as const
const ADMIN_OR_LEADER_ROLES = ["admin", "leadership"] as const

export interface SidebarNav {
  /** professor, leadership ou admin. */
  isStaff: boolean
  /** admin ou leadership — subconjunto de staff com gestão ampliada. */
  isAdminOrLeader: boolean
  /** Ação principal do header e do botão mobile. */
  primaryActionLabel: string
  /** Título da lista de threads. */
  threadsLabel: string
  /** Texto de lista vazia, coerente com threadsLabel. */
  threadsEmptyLabel: string
  showGestao: boolean
  showMeuTutor: boolean
  showMaterias: boolean
  showPreparacao: boolean
  showCorrecao: boolean
  showConta: boolean
}

export function sidebarNav(role: UserRole): SidebarNav {
  const normalized = typeof role === "string" ? role.trim().toLowerCase() : ""
  const isStaff = (STAFF_ROLES as readonly string[]).includes(normalized)
  const isAdminOrLeader = (ADMIN_OR_LEADER_ROLES as readonly string[]).includes(
    normalized,
  )

  return {
    isStaff,
    isAdminOrLeader,
    // Pro aluno o ponto de partida é um objetivo, não um chat.
    primaryActionLabel: isStaff ? "Nova conversa" : "Novo objetivo",
    threadsLabel: isStaff ? "Conversas" : "Objetivos",
    threadsEmptyLabel: isStaff
      ? "Suas conversas aparecem aqui."
      : "Seus objetivos aparecem aqui.",
    showGestao: isStaff,
    showMeuTutor: isStaff,
    showMaterias: isStaff,
    // Preparação, Correção e Conta valem pra todo mundo.
    showPreparacao: true,
    showCorrecao: true,
    showConta: true,
  }
}
