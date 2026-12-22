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
  EXAM_PREPS,
  CORRECTORS,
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
  HelpCircle,
  Briefcase,
  BookOpen,
  Compass,
  MessageSquare,
  Trash2,
  Target,
  GraduationCap,
  ChevronDown,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { roleLabel as roleLabelFor, sidebarNav } from "@/lib/navigation/sidebar"

// "atenis" é o Método Atenis — o produto. "fast" (resposta direta, sem
// persona) NÃO desliga mais o método: desde a constituição (skill v1.8) o
// servidor ignora o pedido e aplica as regras em toda interação pedagógica.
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
  // Cada conversa vem com o OBJETIVO de estudo associado (ver /api/threads).
  const [threads, setThreads] = useState<
    Array<{
      id: string
      title: string
      subject: string | null
      exam_prep: string | null
      updated_at: string
      objective?: string | null
    }>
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

  useEffect(() => {
    refreshThreads()
  }, [refreshThreads])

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

  const displayName = profile?.full_name || user.email || ""
  // Papel e e-mail REAIS da conta autenticada — nada fixo no código.
  const roleLabel = roleLabelFor(profile?.role, isSuperAdmin(user.id))
  const [gestaoOpen, setGestaoOpen] = useState(false)
  useEffect(() => {
    if (!gestaoOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setGestaoOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [gestaoOpen])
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
      <header className="relative z-30 border-b border-border/50 h-14 flex items-center px-4 shrink-0 bg-background/80 backdrop-blur">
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
            {/* GESTÃO — fora da sidebar de estudo, só para staff. As páginas
                de gestão não linkam entre si; sem este menu um admin ficaria
                sem caminho para Professores, Liderança e Admins. As guardas
                de papel são as mesmas de antes, e cada página continua
                protegida no servidor. */}
            {nav.showGestaoMenu && (
              <div className="relative">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setGestaoOpen((o) => !o)}
                  aria-expanded={gestaoOpen}
                  aria-haspopup="menu"
                  className="gap-1"
                >
                  <Shield className="h-4 w-4" />
                  <span className="hidden sm:inline">Gestão</span>
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </Button>
                {gestaoOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      aria-hidden="true"
                      onClick={() => setGestaoOpen(false)}
                    />
                    <div
                      role="menu"
                      className="absolute right-0 mt-2 w-52 z-50 rounded-lg border border-border/60 bg-card shadow-lg p-1"
                    >
                      <Link
                        role="menuitem"
                        href="/dashboard/students"
                        onClick={() => setGestaoOpen(false)}
                        className="text-sm px-3 py-2 rounded-md flex items-center gap-2 hover:bg-secondary/50 text-foreground/85"
                      >
                        <Users className="h-4 w-4" />
                        <span>Alunos</span>
                      </Link>
                      {isAdminOrLeader && (
                        <Link
                          role="menuitem"
                          href="/dashboard/teachers"
                          onClick={() => setGestaoOpen(false)}
                          className="text-sm px-3 py-2 rounded-md flex items-center gap-2 hover:bg-secondary/50 text-foreground/85"
                        >
                          <Briefcase className="h-4 w-4" />
                          <span>Professores</span>
                        </Link>
                      )}
                      {(profile?.role === "admin" ||
                        (profile?.role === "leadership" &&
                          user.id === "aee6d329-a599-4506-88e3-90b3b7f19a72")) && (
                        <Link
                          role="menuitem"
                          href="/dashboard/leaders"
                          onClick={() => setGestaoOpen(false)}
                          className="text-sm px-3 py-2 rounded-md flex items-center gap-2 hover:bg-secondary/50 text-foreground/85"
                        >
                          <Compass className="h-4 w-4" />
                          <span>Liderança</span>
                        </Link>
                      )}
                      {profile?.role === "admin" && isSuperAdmin(user.id) && (
                        <Link
                          role="menuitem"
                          href="/dashboard/admins"
                          onClick={() => setGestaoOpen(false)}
                          className="text-sm px-3 py-2 rounded-md flex items-center gap-2 hover:bg-secondary/50 text-foreground/85"
                        >
                          <Shield className="h-4 w-4" />
                          <span>Admins</span>
                        </Link>
                      )}
                      {isStaff && (
                        <Link
                          role="menuitem"
                          href="/dashboard/material"
                          onClick={() => setGestaoOpen(false)}
                          className="text-sm px-3 py-2 rounded-md flex items-center gap-2 hover:bg-secondary/50 text-foreground/85"
                        >
                          <BookOpen className="h-4 w-4" />
                          <span>Matéria</span>
                        </Link>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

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
            "fixed md:relative inset-y-0 left-0 top-14 md:top-0 z-50 md:z-0 w-72 md:w-64 bg-card md:bg-transparent border-r border-border/50 transform transition-transform duration-200 ease-in-out",
            sidebarOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
          )}
          aria-label="Navegação principal"
        >
          {/* A sidebar é UMA só, igual para todos os papéis, com exatamente
              quatro seções nesta ordem: Conversas · Preparação · Correção ·
              Conta (lib/navigation/sidebar.ts). A conversa é o centro. */}
          <div className="flex flex-col h-full p-4 overflow-y-auto">
            {/* ── CONVERSAS ─────────────────────────────────────────── */}
            <section className="mb-6" aria-labelledby="sb-conversas">
              <h3
                id="sb-conversas"
                className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5"
              >
                <MessageSquare className="h-3 w-3" />
                {nav.threadsLabel}
              </h3>
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-start mb-2"
                onClick={newChat}
              >
                <Plus className="h-4 w-4" />
                {nav.primaryActionLabel}
              </Button>
              <div className="space-y-1 max-h-[40vh] overflow-y-auto pr-1">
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
                          "group flex items-start gap-1 rounded-lg transition-colors",
                          isActive
                            ? "bg-accent/15 text-accent"
                            : "hover:bg-secondary/50 text-foreground/80",
                        )}
                      >
                        <button
                          onClick={() => openThread(t.id)}
                          className="flex-1 text-left px-3 py-2 min-w-0"
                          title={t.objective ? `${t.title} — ${t.objective}` : t.title}
                          aria-current={isActive ? "true" : undefined}
                        >
                          <span className="block text-sm truncate">{t.title}</span>
                          {t.objective && (
                            <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground truncate">
                              <Target className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{t.objective}</span>
                            </span>
                          )}
                        </button>
                        <button
                          onClick={() => deleteThread(t.id)}
                          className="px-2 py-2 text-muted-foreground/60 hover:text-destructive transition-colors"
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
            </section>

            {/* ── PREPARAÇÃO ────────────────────────────────────────── */}
            <section className="mb-6" aria-labelledby="sb-preparacao">
              <h3
                id="sb-preparacao"
                className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5"
              >
                <GraduationCap className="h-3 w-3" />
                Preparação
              </h3>
              <div className="space-y-1">
                {EXAM_PREPS.map((e) => (
                  <button
                    key={e.id}
                    onClick={() => selectExam(e.id)}
                    aria-pressed={examPrep === e.id}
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
            </section>

            {/* ── CORREÇÃO ──────────────────────────────────────────── */}
            <section className="mb-6" aria-labelledby="sb-correcao">
              <h3
                id="sb-correcao"
                className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2 px-1 flex items-center gap-1.5"
              >
                <CheckSquare className="h-3 w-3" />
                Correção
              </h3>
              <div className="space-y-1">
                {CORRECTORS.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => selectCorrector(c.id)}
                    aria-pressed={corrector === c.id}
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
            </section>

            {/* ── CONTA ─────────────────────────────────────────────── */}
            <section
              className="mt-auto border-t border-border/50 pt-4 space-y-3"
              aria-labelledby="sb-conta"
            >
              <h3
                id="sb-conta"
                className="text-xs font-semibold uppercase tracking-wider text-muted-foreground px-1"
              >
                Conta
              </h3>
              <div className="space-y-1">
                <Link
                  href="/dashboard/plano"
                  className={cn(
                    "w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2",
                    pathname === "/dashboard/plano"
                      ? "bg-accent/15 text-accent"
                      : "hover:bg-secondary/50 text-foreground/80",
                  )}
                >
                  <CreditCard className="h-4 w-4" />
                  <span>Plano</span>
                </Link>
                <Link
                  href="/ajuda"
                  className={cn(
                    "w-full text-sm px-3 py-2 rounded-lg transition-colors text-left flex items-center gap-2",
                    pathname === "/ajuda"
                      ? "bg-accent/15 text-accent"
                      : "hover:bg-secondary/50 text-foreground/80",
                  )}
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
              {/* Identidade: papel e e-mail reais da conta autenticada. */}
              <div className="px-1 text-xs space-y-0.5" data-testid="sidebar-identity">
                {roleLabel && (
                  <p className="font-medium text-foreground/85" data-testid="sidebar-role">
                    {roleLabel}
                  </p>
                )}
                {user.email && (
                  <p className="truncate text-muted-foreground" data-testid="sidebar-email" title={user.email}>
                    {user.email}
                  </p>
                )}
              </div>
            </section>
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
              onTurnFinished={refreshThreads}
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
