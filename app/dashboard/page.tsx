import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { ChatDashboard } from "@/components/chat-dashboard"

export default async function DashboardPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/auth/login")
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle()

  // Sem profile: o trigger pode ter falhado silenciosamente ou alguém apagou.
  // Manda pro /auth/complete que cria via RPC e pede dados faltantes.
  // Isso garante que TODO usuário logado apareça na Gestão (exceto os marcados
  // como hidden_from_staff).
  if (!profile) {
    redirect("/auth/complete")
  }

  // Enforcement: professor precisa ter pelo menos uma série que leciona.
  //
  // O ALUNO sem série entra. A série é opcional no cadastro aberto e o tutor
  // calibra sem ela (pergunta uma vez e segue). Exigi-la aqui fazia loop
  // infinito: /auth/complete considera o aluno completo e manda pra cá, e
  // esta página mandava de volta — medido em dez/2026, a tela ficava presa
  // em "Levando você para o app…". A regra precisa ser a MESMA nas duas
  // pontas (ver components/complete-signup-client.tsx).
  const role = profile.role
  const teacherMissingGrades =
    role === "professor" &&
    (!Array.isArray(profile.teaching_grades) ||
      profile.teaching_grades.length === 0)
  if (teacherMissingGrades) {
    redirect("/auth/complete")
  }

  return <ChatDashboard user={user} profile={profile} />
}
