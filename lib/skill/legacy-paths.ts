// lib/skill/legacy-paths.ts
//
// CAMINHOS PEDAGÓGICOS FORA DA CONSTITUIÇÃO (auditoria da skill v1.8).
//
// A "Sessão Guiada" (/dashboard/estudar → /api/vnext/session) é um motor
// separado (Runtime vNext, prompts próprios em lib/vnext). Saiu da navegação
// em dez/2026, mas continuava acessível por URL e pelo link "actionable" de
// /api/adaptive/next-step — ou seja, um aluno logado conseguia estudar num
// caminho que não aplica a constituição (sem missão, sem verificação antes
// de publicar, sem a recusa de pedidos para desligar regras).
//
// Fica DESLIGADA por padrão. Religar exige `ATENIS_VNEXT_SESSION_ENABLED=true`
// — e só deveria acontecer depois de o Runtime vNext passar pela mesma
// matriz de conformidade (docs/SKILL_CONFORMANCE_V1_8.md).

export function vnextSessionEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ATENIS_VNEXT_SESSION_ENABLED === "true"
}
