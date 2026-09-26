"use client"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import Image from "next/image"
import type { User } from "@supabase/supabase-js"
import { Button } from "@/components/ui/button"
import { ChatInterface } from "@/components/chat-interface"
import { GCDCorrector } from "@/components/gcd/gcd-corrector"
import { APCorrector } from "@/components/ap/ap-corrector"
import { ENEMCorrector } from "@/components/enem/enem-corrector"
import { createClient } from "@/lib/supabase/client"
import { isSuperAdmin } from "@/lib/super-admin"
import {
  SUBJECTS,
  EXAM_PREPS,
  CORRECTORS,
  SUB_SUBJECTS,
  isUpperSecondary,
  type SubjectId,
  type ExamPrepId,
  type CorrectorId,
  type SubSubjectId,
} from "@/lib/subjects"
import {
  CreditCard,
  LogOut,
  Home,
  Menu,
  X,
  Plus,
  CheckSquare,
  Users,
  Shield,
  TrendingUp,
  Calendar,
  HelpCircle,
  Briefcase,
  BookOpen,
  Compass,
  MessageSquare,
  Trash2,
  Brain,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { sidebarNav } from "@/lib/navigation/sidebar"

// "atenis" é o Método Atenis — o produto. "fast" (resposta direta, sem
// persona) segue suportado no backend mas não aparece na UI.
//
// O modo "prova" FOI REMOVIDO junto com o seletor "Método | Prova". Ele
// apresentava simulado e método como escolhas concorrentes, o que é um erro
// de modelo mental: o simulado é a verificação de prontidão DENTRO do método.
export type ChatMode = "fast" | "atenis"

interface ChatDashboardProps {
  user: User
  profile: {
    id: string
    full_name: string | null
    grade_level: string | null
    role?: string | null
  } | null
}

const GRADE_LABELS: Record<string, string> = {
  "6th_grade": "6º ano",
  "7th_grade": "7º ano",
  "8th_grade": "8º ano",
  "9th_grade": "9º ano",
  "10th_grade": "10º ano",
  "11th_grade": "11º ano",
  "12th_grade": "12º ano",
}

const ROLE_LABELS: Record<string, string> = {
  student: "Estudante",
  professor: "Professor",
  admin: "Admin",
}

export function ChatDashboard({ user, profile }: ChatDashboardProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [subject, setSubject] = useState<SubjectId | null>(null)
  const [subSubject, setSubSubject] = useState<SubSubjectId | null>(null)
  const [examPrep, setExamPrep] = useState<ExamPrepId | null>(null)
  const [corrector, setCorrector] = useState<CorrectorId | null>(null)
  // chatKey é UUID novo a cada "Nova conversa" ou troca de matéria/prep/
  // corretor. UUID (em vez de int incremental) evita colisão com
  // localStorage de sessões anteriores que poderia ressuscitar mensagens
  // de uma chave reusada.
  const [chatKey, setChatKey] = useState<string>(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : String(Date.now()),
  )
  const newChatKey = () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : String(Date.now())
  const [threadId, setThreadId] = useState<string | null>(null)
  const [seedPrompt, setSeedPrompt] = useState<string | null>(null)
  // Sempre Método Atenis. Não há mais seletor de modo.
  const mode: ChatMode = "atenis"
  const [threads, setThreads] = useState<
    Array<{ id: string; title: string; subject: string | null; exam_prep: string | null; updated_at: string }>
  >([])
  const [dueTopics, setDueTopics] = useState<
    Array<{ id: string; subject: string; topic: string; mastery: number }>
  >([])

  // Carrega lista de threads do usuário pra mostrar na sidebar.
  const refreshThreads = useCallback(async () => {
    try {
      const res = await fetch("/api/threads")
      if (!res.ok) return
      const json = (await res.json()) as { threads: typeof threads }
      setThreads(json.threads ?? [])
    } catch {
      // silencioso
    }
  }, [])

  // Carrega tópicos vencidos pra revisão (memória acadêmica / spaced rep).
  const refreshDueTopics = useCallback(async () => {
    try {
      const res = await fetch("/api/mastery?due=1")
      if (!res.ok) return
      const json = (await res.json()) as { topics: typeof dueTopics }
      setDueTopics(json.topics ?? [])
    } catch {
      // silencioso
    }
  }, [])

  useEffect(() => {
    refreshThreads()
    refreshDueTopics()
  }, [refreshThreads, refreshDueTopics])

  const handleThreadCreated = useCallback(
    (id: string) => {
      setThreadId(id)
      refreshThreads()
    },
    [refreshThreads],
  )

  const openThread = useCallback((id: string) => {
    setThreadId(id)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }, [])

  // Clicar num tópico de revisão abre uma conversa nova já com o pedido
  // de revisão pronto pra enviar. seedPrompt é consumido pelo ChatInterface.
  const reviewTopic = useCallback((subject: string, topic: string) => {
    setThreadId(null)
    setSeedPrompt(`Me revisa ${topic} (${subject}) — quero relembrar antes de seguir.`)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }, [])

  const deleteThread = useCallback(
    async (id: string) => {
      // Update otimista: remove da lista imediatamente. Se o DELETE falhar,
      // recoloca tudo via refreshThreads. Sem window.confirm pra não ser
      // silenciosamente bloqueado em mobile/iPad.
      const previous = threads
      setThreads((cur) => cur.filter((t) => t.id !== id))
      if (threadId === id) {
        setThreadId(null)
        setChatKey(newChatKey())
      }
      try {
        const res = await fetch(`/api/threads/${id}`, { method: "DELETE" })
        if (!res.ok) {
          console.error(
            "deleteThread: backend retornou",
            res.status,
            await res.text().catch(() => ""),
          )
          setThreads(previous) // rollback
        }
      } catch (err) {
        console.error("deleteThread: fetch falhou", err)
        setThreads(previous) // rollback
      }
    },
    [threadId, threads],
  )
  const router = useRouter()
  const pathname = usePathname()

  const canShowNaturalSub =
    isUpperSecondary(profile?.grade_level) ||
    profile?.role === "admin" ||
    profile?.role === "professor"

  const goToTutorHome = () => {
    setSubject(null)
    setSubSubject(null)
    setExamPrep(null)
    setCorrector(null)
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
    if (pathname !== "/dashboard") router.push("/dashboard")
  }

  const handleLogout = async () => {
    const supabase = createClient()
    await supabase.auth.signOut()
    router.push("/")
    router.refresh()
  }

  const selectSubject = (id: SubjectId) => {
    setSubject((cur) => (cur === id ? null : id))
    setSubSubject(null)
    setExamPrep(null)
    setCorrector(null)
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }

  const selectSubSubject = (id: SubSubjectId) => {
    setSubSubject((cur) => (cur === id ? null : id))
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }

  const selectExam = (id: ExamPrepId) => {
    setExamPrep((cur) => (cur === id ? null : id))
    setSubject(null)
    setSubSubject(null)
    setCorrector(null)
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }

  const selectCorrector = (id: CorrectorId) => {
    setCorrector((cur) => (cur === id ? null : id))
    setSubject(null)
    setSubSubject(null)
    setExamPrep(null)
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }

  const newChat = () => {
    // Limpa o rascunho do contexto atual antes de remontar o chat — assim
    // "Nova conversa" começa com a caixa de texto vazia.
    if (typeof window !== "undefined") {
      try {
        const draftKey = `atenis.chatDraft.${[
          subject ?? "_",
          subSubject ?? "_",
          examPrep ?? "_",
        ].join(".")}`
        window.localStorage.removeItem(draftKey)
      } catch {
        // ignora
      }
    }
    setThreadId(null)
    setChatKey(newChatKey())
    setSidebarOpen(false)
  }

  const displayName = profile?.full_name || user.email || "Estudante"
  const gradeLabel = profile?.grade_level ? GRADE_LABELS[profile.grade_level] : null
  const roleLabel = profile?.role ? ROLE_LABELS[profile.role] : null
  // Visibilidade da sidebar vem de uma funcao pura testavel, nao de
  // booleanos espalhados pelo JSX (ver lib/navigation/sidebar.ts).
  const nav = sidebarNav(profile?.role)
  const isStaff = nav.isStaff
  const isAdminOrLeader = nav.isAdminOrLeader

  return (
    <div
      className="h-screen flex flex-col bg-background"
      onDragOver={(e) => {
        // Bloqueia o comportamento default do browser (abrir o arquivo em outra
        // aba) em qualquer canto do dashboard. O drop em si só é tratado pelo
        // chat-interface — fora dele o arquivo é descartado.
        if (e.dataTransfer.types.includes("Files")) e.preventDefault()
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault()
      }}
    >
      <header className="border-b border-border/50 h-14 flex items-center px-4 shrink-0 bg-background/80 backdrop-blur">
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              onClick={() => setSidebarOpen((o) => !o)}
              aria-label={sidebarOpen ? "Fechar menu" : "Abrir menu"}
            >
              {sidebarOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
            <button
              type="button"
              onClick={goToTutorHome}
              className="flex items-center gap-2 hover:opacity-90 transition-opacity"
              aria-label="Ir para a página inicial do tutor"
            >
              <Image
                src="/logo.jpeg"
                alt="Atenis"
                width={32}
                height={32}
                className="rounded-full ring-1 ring-border/50"
              />
              <span className="font-semibold hidden sm:inline font-display">
                Atenis
              </span>
            </button>
          </div>
          <div className="flex items-center gap-1 sm:gap-2">

            {/* Ação principal: texto em sm+, só ícone em mobile.
                Pro aluno é "Novo objetivo" — ele inicia algo que quer
                dominar, não um chat. Backend segue criando chat_thread. */}
            <Button variant="outline" size="sm" className="hidden sm:inline-flex" onClick={newChat}>
              <Plus className="h-4 w-4" />
              {nav.primaryActionLabel}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="sm:hidden"
              onClick={newChat}
              aria-label={nav.primaryActionLabel}
              title={nav.primaryActionLabel}
            >
              <Plus className="h-4 w-4" />
            </Button>

            <span className="text-sm text-muted-foreground hidden md:inline max-w-[200px] truncate">
              {displayName}
            </span>
            <Button
              variant="ghost"
              size="icon"
              onClick={goToTutorHome}
              aria-label="Página inicial do tutor"
            >
              <Home className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={handleLogout} aria-label="Sair">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {sidebarOpen && (
          <div
            className="fixed inset-0 bg-background/80 backdrop-blur-sm z-40 md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <aside
          className={cn(
            "fixed md:relative inset-y-0 left-0 top-14 md:top-0 z-50 md:z-0 w-64 bg-card/50 md:bg-transparent border-r border-border/50 transform transition-transform duration-200 ease-in-out",
            sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
          )}
        >
          <div className="flex flex-col h-full p-4 overflow-y-auto">
            <Button
              variant="outline"
              size="sm"
              className="sm:hidden mb-4 justify-start"
              onClick={newChat}
            >
              <Plus className="h-4 w-4" />
              {nav.primaryActionLabel}
            </Button>

            {nav.showGestao && (
              <div className="mb-6">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5">
                  <Shield className="h-3 w-3" />
                  Gestão
                </h3>
                <div className="space-y-1">
                  <Link
                    href="/dashboard/students"
                    className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                  >
                    <Users className="h-4 w-4" />
                    <span>Alunos</span>
                  </Link>
                  {isAdminOrLeader && (
                    <Link
                      href="/dashboard/teachers"
                      className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                    >
                      <Briefcase className="h-4 w-4" />
                      <span>Professores</span>
                    </Link>
                  )}
                  {(profile?.role === "admin" ||
                    (profile?.role === "leadership" &&
                      user.id === "aee6d329-a599-4506-88e3-90b3b7f19a72")) && (
                    <Link
                      href="/dashboard/leaders"
                      className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                    >
                      <Compass className="h-4 w-4" />
                      <span>Liderança</span>
                    </Link>
                  )}
                  {profile?.role === "admin" && isSuperAdmin(user.id) && (
                    <Link
                      href="/dashboard/admins"
                      className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                    >
                      <Shield className="h-4 w-4" />
                      <span>Admins</span>
                    </Link>
                  )}
                  {isStaff && (
                    <Link
                      href="/dashboard/material"
                      className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                    >
                      <BookOpen className="h-4 w-4" />
                      <span>Matéria</span>
                    </Link>
                  )}
                </div>
              </div>
            )}

            {/* "Meu tutor" (Sessão guiada / Trilha / Insights) agora é só
                pra staff. Pro aluno essa navegação contradizia o produto:
                a própria conversa JÁ executa o Método Atenis, "Trilha"
                reforça cronograma e "Insights" não é destino da V1 do aluno.
                As rotas continuam existindo — só saíram do menu do aluno. */}
            {nav.showMeuTutor && (
            <div className="mb-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1">
                Meu tutor
              </h3>
              <div className="space-y-1">
                <Link
                  href="/dashboard/estudar"
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-primary/10 text-foreground/90 border border-primary/25 bg-primary/5"
                >
                  <Compass className="h-4 w-4 text-primary" />
                  <span className="flex-1">Sessão guiada</span>
                  <span className="text-[10px] uppercase tracking-wide text-primary/80">
                    novo
                  </span>
                </Link>
                <Link
                  href="/dashboard/plan"
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                >
                  <Calendar className="h-4 w-4" />
                  <span>Trilha de estudos</span>
                </Link>
                <Link
                  href="/dashboard/insights"
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                >
                  <TrendingUp className="h-4 w-4" />
                  <span>Insights</span>
                </Link>
              </div>
            </div>
            )}

            {dueTopics.length > 0 && (
              <div className="mb-6">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-accent mb-2 px-1 flex items-center gap-1.5">
                  <Brain className="h-3 w-3" />
                  Revisar hoje
                </h3>
                <div className="space-y-1">
                  {dueTopics.slice(0, 5).map((t) => (
                    <button
                      key={t.id}
                      onClick={() => reviewTopic(t.subject, t.topic)}
                      className="w-full text-left px-3 py-2 rounded-lg transition-colors hover:bg-accent/10 group"
                      title={`Domínio atual: ${t.mastery}% — clique pra revisar`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm text-foreground/90 truncate capitalize">
                          {t.topic}
                        </span>
                        <span className="text-[10px] text-muted-foreground shrink-0">
                          {t.mastery}%
                        </span>
                      </div>
                      <div className="mt-1 h-1 w-full rounded-full bg-secondary/60 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-accent/70 transition-all"
                          style={{ width: `${t.mastery}%` }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mb-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5">
                <MessageSquare className="h-3 w-3" />
                {nav.threadsLabel}
              </h3>
              <div className="space-y-1 max-h-64 overflow-y-auto pr-1">
                {threads.length === 0 ? (
                  <p className="text-xs text-muted-foreground/70 px-3 py-2">
                    {nav.threadsEmptyLabel}
                  </p>
                ) : (
                  threads.map((t) => {
                    const isActive = threadId === t.id
                    return (
                      <div
                        key={t.id}
                        className={cn(
                          "group flex items-center gap-1 rounded-lg transition-colors",
                          isActive
                            ? "bg-accent/15 text-accent"
                            : "hover:bg-secondary/50 text-foreground/80",
                        )}
                      >
                        <button
                          onClick={() => openThread(t.id)}
                          className="flex-1 text-sm px-3 py-2 text-left truncate min-w-0"
                          title={t.title}
                        >
                          {t.title}
                        </button>
                        <button
                          onClick={() => deleteThread(t.id)}
                          className="px-2 py-1 text-muted-foreground/60 hover:text-destructive transition-colors"
                          aria-label="Apagar conversa"
                          title="Apagar conversa"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            </div>


            {/* "Matérias" saiu da navegação do ALUNO. O ponto de entrada
                dele é o OBJETIVO ("tenho uma prova sobre Plano Cartesiano"),
                não a taxonomia escolar — ele não precisa passar por
                Matemática → Plano Cartesiano pra começar. A matéria continua
                existindo como contexto interno (SUBJECTS, subject nos
                prompts, classificação no banco) e no menu de staff. */}
            {nav.showMaterias && (
            <div className="mb-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1">
                Matérias
              </h3>
              <div className="space-y-1">
                {SUBJECTS.map((s) => {
                  const isSelected = subject === s.id
                  const hasSubs = s.id === "natural_science" && canShowNaturalSub
                  return (
                    <div key={s.id}>
                      <button
                        onClick={() => selectSubject(s.id)}
                        className={cn(
                          "w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2",
                          isSelected
                            ? "bg-accent/15 text-accent"
                            : "hover:bg-secondary/50 text-foreground/80",
                        )}
                      >
                        <span>{s.emoji}</span>
                        <span>{s.label}</span>
                      </button>
                      {hasSubs && isSelected && (
                        <div className="mt-1 ml-3 pl-3 border-l-2 border-accent/30 space-y-0.5">
                          {SUB_SUBJECTS.natural_science.map((sub) => (
                            <button
                              key={sub.id}
                              onClick={() => selectSubSubject(sub.id)}
                              className={cn(
                                "w-full text-xs px-2.5 py-1.5 rounded-md transition-colors text-left flex items-center gap-2",
                                subSubject === sub.id
                                  ? "bg-accent/20 text-accent font-medium"
                                  : "hover:bg-secondary/40 text-foreground/70",
                              )}
                            >
                              <span>{sub.emoji}</span>
                              <span>{sub.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            )}

            <div className="mb-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1">
                Preparação
              </h3>
              <div className="space-y-1">
                {EXAM_PREPS.map((e) => (
                  <button
                    key={e.id}
                    onClick={() => selectExam(e.id)}
                    className={cn(
                      "w-full text-sm px-3 py-2 rounded-lg transition-colors text-left",
                      examPrep === e.id
                        ? "bg-accent/15 text-accent"
                        : "hover:bg-secondary/50 text-foreground/80",
                    )}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-6">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5">
                <CheckSquare className="h-3 w-3" />
                Correção
              </h3>
              <div className="space-y-1">
                {CORRECTORS.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => selectCorrector(c.id)}
                    className={cn(
                      "w-full text-sm px-3 py-2 rounded-lg transition-colors text-left",
                      corrector === c.id
                        ? "bg-accent/15 text-accent"
                        : "hover:bg-secondary/50 text-foreground/80",
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>

            {/* CONTA — plano, ajuda e sair. Entrada discreta: a sidebar não
                vira vitrine. O estado real da assinatura fica na página, que
                lê do banco. */}
            <div className="mt-auto border-t border-border/50 pt-4 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1">
                Conta
              </h3>
              <div className="space-y-1">
                <Link
                  href="/dashboard/plano"
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Plano</span>
                </Link>
                <Link
                  href="/ajuda"
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                >
                  <HelpCircle className="h-4 w-4" />
                  <span>Ajuda &amp; FAQ</span>
                </Link>
                <button
                  onClick={handleLogout}
                  className="w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2 hover:bg-secondary/50 text-foreground/80"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Sair</span>
                </button>
              </div>
              <div className="text-xs text-muted-foreground space-y-0.5">
                {roleLabel && (
                  <p className="font-medium text-foreground/80">
                    {roleLabel}
                    {gradeLabel ? ` · ${gradeLabel}` : ""}
                  </p>
                )}
                <p className="truncate">{user.email}</p>
              </div>
            </div>
          </div>
        </aside>

        <main className="flex-1 overflow-hidden">
          {corrector === "gcd" ? (
            <GCDCorrector />
          ) : corrector === "ap_mock" ? (
            <APCorrector />
          ) : corrector === "enem_redacao" ? (
            <ENEMCorrector />
          ) : (
            <ChatInterface
              key={chatKey}
              subject={subject}
              subSubject={subSubject}
              examPrep={examPrep}
              corrector={corrector}
              chatKey={chatKey}
              threadId={threadId}
              seedPrompt={seedPrompt}
              mode={mode}
              onThreadCreated={handleThreadCreated}
              userName={profile?.full_name || undefined}
              userEmail={user.email}
              userRole={profile?.role}
            />
          )}
        </main>
      </div>
    </div>
  )
}
