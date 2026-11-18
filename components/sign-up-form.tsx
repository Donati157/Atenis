"use client"

import { useState } from "react"
import {
  needsEmailConfirmation,
  safeAuthErrorMessage,
  validateEmail,
  validateFullName,
  validatePassword,
  validatePasswordMatch,
} from "@/lib/auth/signup-validation"
import Link from "next/link"
import { createClient } from "@/lib/supabase/client"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Loader2,
  GraduationCap,
  Briefcase,
  ArrowLeft,
  Compass,
  School,
  Globe2,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { TeachingPicker } from "@/components/teaching-picker"
import { Input } from "@/components/ui/input"
import {
  GRADE_LEVELS,
  SELECT_CLASS,
  cleanAssignments,
  countAssignments,
  type TeachingAssignments,
} from "@/lib/grades"
import { LEADERSHIP_EMAIL_DOMAIN } from "@/lib/roles"

type Role = "student" | "professor" | "leadership"
type School = "concept" | "other"
type Step = "school" | "role" | "form"

const SIGNUP_INTENT_KEY = "atenis.signupIntent"

export function SignUpForm() {
  const [step, setStep] = useState<Step>("school")
  const [school, setSchool] = useState<School>("concept")
  const [role, setRole] = useState<Role>("student")

  const [gradeLevel, setGradeLevel] = useState<string>("")
  const [teachingAssignments, setTeachingAssignments] = useState<TeachingAssignments>({})
  const [leadershipTitle, setLeadershipTitle] = useState<string>("")
  // Pra usuários de fora da Concept (caminho "Outro"): nome e telefone
  // são obrigatórios; concept usa o nome do Google.
  const [otherFullName, setOtherFullName] = useState<string>("")
  const [otherPhone, setOtherPhone] = useState<string>("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  // Cadastro por e-mail/senha. Existe porque o Google era o ÚNICO caminho de
  // entrada — e o provider Google está desligado no Supabase, então nenhum
  // aluno conseguia se cadastrar.
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [password2, setPassword2] = useState("")
  const [emailSent, setEmailSent] = useState<string | null>(null)

  const pickSchool = (s: School) => {
    setSchool(s)
    // Caminho "Outro": pula a tela de seleção de papel e vai direto
    // pro form (role fixo = student). Caminho Concept: continua pro
    // seletor de papel.
    if (s === "other") {
      setRole("student")
      setStep("form")
    } else {
      setStep("role")
    }
    setError(null)
  }

  const goBackToSchool = () => {
    setStep("school")
    setError(null)
  }

  const pickRole = (r: Role) => {
    setRole(r)
    setStep("form")
    setError(null)
  }

  const goBackToRole = () => {
    setStep("role")
    setError(null)
  }

  const totalAssignments = countAssignments(teachingAssignments)

  /**
   * Valida os campos do passo atual e guarda o intent.
   *
   * Compartilhado pelos DOIS caminhos de cadastro (Google e e-mail/senha):
   * duplicar isso seria garantir que um dos dois ficasse para trás na
   * próxima mudança de regra.
   *
   * Devolve o intent, ou null se a validação falhou (o erro já foi exibido).
   */
  const prepareSignup = (): Record<string, unknown> | null => {
    setError(null)

    // Validações por caminho:
    if (school === "other") {
      const nameErr = validateFullName(otherFullName)
      if (nameErr) {
        setError(nameErr)
        return null
      }
      if (!otherPhone.trim() || otherPhone.replace(/\D/g, "").length < 8) {
        setError("Diga seu telefone (com DDD).")
        return null
      }
    } else {
      if (role === "student" && !gradeLevel) {
        setError("Selecione sua série antes de continuar.")
        return null
      }
      if (role === "professor" && totalAssignments === 0) {
        setError("Selecione pelo menos uma matéria em alguma série.")
        return null
      }
      if (role === "leadership" && !leadershipTitle.trim()) {
        setError("Diga seu cargo de liderança (ex: Diretora, Coordenadora, Mentora).")
        return null
      }
    }

    const clean =
      role === "professor" ? cleanAssignments(teachingAssignments) : {}

    const intent =
      school === "other"
        ? {
            role: "student" as const,
            school: "other" as const,
            full_name: otherFullName.trim(),
            phone: otherPhone.trim(),
            grade_level: gradeLevel || null,
            teaching_grades: null,
            teaching_natural_sub: null,
            teaching_assignments: null,
            leadership_title: null,
          }
        : {
            role,
            school: "concept" as const,
            grade_level: role === "student" ? gradeLevel : null,
            teaching_grades: role === "professor" ? Object.keys(clean) : null,
            teaching_natural_sub: null,
            teaching_assignments: role === "professor" ? clean : null,
            leadership_title:
              role === "leadership" ? leadershipTitle.trim() : null,
          }

    try {
      window.localStorage.setItem(SIGNUP_INTENT_KEY, JSON.stringify(intent))
    } catch {
      // localStorage bloqueado — sem problema, /auth/complete cria profile padrão
    }

    return intent
  }

  const continueWithGoogle = async () => {
    const intent = prepareSignup()
    if (!intent) return

    setLoading(true)
    const supabase = createClient()
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/complete`,
        queryParams: { prompt: "select_account" },
      },
    })
    if (oauthError) {
      // Texto cru do provedor não vai pra tela — ver safeAuthErrorMessage.
      setError(safeAuthErrorMessage(oauthError.message))
      setLoading(false)
    }
  }

  /**
   * CADASTRO POR E-MAIL E SENHA.
   *
   * O `role` e a `grade_level` vão em `options.data`, que a trigger
   * `handle_new_user` lê. A trigger só aceita 'student' ou 'professor' e
   * descarta série fora da lista — então não há como pedir 'admin' aqui.
   * O intent no localStorage continua existindo para `/auth/complete`
   * aplicar o que a trigger não cobre (matérias do professor, cargo de
   * liderança), via `apply_signup_intent`.
   */
  const signUpWithEmail = async () => {
    const intent = prepareSignup()
    if (!intent) return

    const emailErr = validateEmail(email)
    if (emailErr) return setError(emailErr)
    const pwErr = validatePassword(password)
    if (pwErr) return setError(pwErr)
    const matchErr = validatePasswordMatch(password, password2)
    if (matchErr) return setError(matchErr)

    setLoading(true)
    const supabase = createClient()
    const fullName =
      school === "other" ? otherFullName.trim() : (intent.full_name as string) ?? ""
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/complete`,
        data: {
          full_name: fullName,
          role: intent.role as string,
          grade_level: (intent.grade_level as string | null) ?? null,
        },
      },
    })

    if (signUpError) {
      setError(safeAuthErrorMessage(signUpError.message))
      setLoading(false)
      return
    }

    // Com confirmação de e-mail ligada (o caso de produção), `session` vem
    // null e a conta só vale depois do clique no link. Tratar isso como
    // falha mandaria o aluno de volta ao formulário achando que não deu
    // certo — quando a conta já existe.
    if (needsEmailConfirmation(data.session)) {
      setEmailSent(email.trim())
      setLoading(false)
      return
    }
    window.location.href = "/auth/complete"
  }

  // Conta criada e esperando confirmação. Tem de ser uma tela própria: o
  // aluno precisa saber que a conta EXISTE e que falta um clique no e-mail,
  // senão ele tenta cadastrar de novo e acha que está quebrado.
  if (emailSent) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Confirme seu e-mail</CardTitle>
          <CardDescription>
            Mandei um link para <strong>{emailSent}</strong>. Clique nele para
            ativar sua conta e começar a estudar.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            Não chegou em alguns minutos? Olhe a caixa de spam. O link vale por
            algumas horas.
          </p>
          <Button type="button" variant="outline" onClick={() => setEmailSent(null)}>
            Usar outro e-mail
          </Button>
          <p className="text-sm text-muted-foreground text-center">
            Já confirmou?{" "}
            <Link href="/auth/login" className="text-accent underline-offset-4 hover:underline">
              Entrar
            </Link>
          </p>
        </CardContent>
      </Card>
    )
  }

  if (step === "school") {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Criar conta</CardTitle>
          <CardDescription>
            De qual escola você é?
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => pickSchool("concept")}
              className="group flex flex-col items-center gap-2 rounded-xl border border-input bg-card/50 hover:bg-accent/10 hover:border-accent/50 transition-colors p-5 text-center"
            >
              <div className="h-12 w-12 rounded-full bg-accent/15 text-accent flex items-center justify-center">
                <School className="h-6 w-6" />
              </div>
              <span className="font-semibold text-base">Escola Concept</span>
              <span className="text-xs text-muted-foreground">
                Sou aluno, professor ou liderança da Escola Concept São Paulo.
              </span>
            </button>
            <button
              type="button"
              onClick={() => pickSchool("other")}
              className="group flex flex-col items-center gap-2 rounded-xl border border-input bg-card/50 hover:bg-accent/10 hover:border-accent/50 transition-colors p-5 text-center"
            >
              <div className="h-12 w-12 rounded-full bg-muted text-muted-foreground flex items-center justify-center">
                <Globe2 className="h-6 w-6" />
              </div>
              <span className="font-semibold text-base">Outro</span>
              <span className="text-xs text-muted-foreground">
                Sou de outra escola ou estou explorando o Atenis por conta própria.
              </span>
            </button>
          </div>

          <p className="text-sm text-muted-foreground text-center mt-6">
            Já tem uma conta?{" "}
            <Link href="/auth/login" className="text-accent underline-offset-4 hover:underline">
              Entrar
            </Link>
          </p>
        </CardContent>
      </Card>
    )
  }

  if (step === "role") {
    // Caminho "Outro": no momento o Atenis atende só a Concept SP — mostra
    // mensagem amigável em vez do seletor de papel.
    if (school === "other") {
      return (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={goBackToSchool}
                aria-label="Voltar"
                className="-ml-2"
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
              <div>
                <CardTitle className="text-2xl">Em breve pra outras escolas</CardTitle>
                <CardDescription>
                  Estamos rodando o piloto do Atenis com a Escola Concept São
                  Paulo. Em breve abriremos pra outras escolas e alunos
                  individuais.
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-foreground/80 mb-4">
              Se você é da equipe da Concept ou foi convidado pra testar,
              clica em &ldquo;Voltar&rdquo; e seleciona{" "}
              <strong>Escola Concept</strong>. Se quer ser avisado quando o
              Atenis estiver disponível pra mais gente, escreve pra gente em{" "}
              <a
                href="mailto:contato@atenis.com.br"
                className="text-accent hover:underline"
              >
                contato@atenis.com.br
              </a>
              .
            </p>
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={goBackToSchool}
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar
            </Button>
          </CardContent>
        </Card>
      )
    }

    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={goBackToSchool}
              aria-label="Voltar"
              className="-ml-2"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <div>
              <CardTitle className="text-2xl">Criar conta</CardTitle>
              <CardDescription>
                Pra começar, me conta: qual seu papel na Concept?
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => pickRole("student")}
              className="group flex flex-col items-center gap-2 rounded-xl border border-input bg-card/50 hover:bg-accent/10 hover:border-accent/50 transition-colors p-5 text-center"
            >
              <div className="h-12 w-12 rounded-full bg-accent/15 text-accent flex items-center justify-center">
                <GraduationCap className="h-6 w-6" />
              </div>
              <span className="font-semibold text-base">Sou estudante</span>
              <span className="text-xs text-muted-foreground">
                Quero estudar, tirar dúvidas e me preparar para provas.
              </span>
            </button>
            <button
              type="button"
              onClick={() => pickRole("professor")}
              className="group flex flex-col items-center gap-2 rounded-xl border border-input bg-card/50 hover:bg-accent/10 hover:border-accent/50 transition-colors p-5 text-center"
            >
              <div className="h-12 w-12 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                <Briefcase className="h-6 w-6" />
              </div>
              <span className="font-semibold text-base">Sou professor</span>
              <span className="text-xs text-muted-foreground">
                Quero acompanhar alunos e usar o Atenis com minhas turmas.
              </span>
            </button>
            <button
              type="button"
              onClick={() => pickRole("leadership")}
              className="group flex flex-col items-center gap-2 rounded-xl border border-input bg-card/50 hover:bg-accent/10 hover:border-accent/50 transition-colors p-5 text-center"
            >
              <div className="h-12 w-12 rounded-full bg-amber-500/15 text-amber-500 flex items-center justify-center">
                <Compass className="h-6 w-6" />
              </div>
              <span className="font-semibold text-base">Sou liderança</span>
              <span className="text-xs text-muted-foreground">
                Coordeno, dirijo ou mentoro turmas. Requer email{" "}
                <code className="text-[10px]">{LEADERSHIP_EMAIL_DOMAIN}</code>.
              </span>
            </button>
          </div>

          <p className="text-sm text-muted-foreground text-center mt-6">
            Já tem uma conta?{" "}
            <Link href="/auth/login" className="text-accent underline-offset-4 hover:underline">
              Entrar
            </Link>
          </p>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={school === "other" ? goBackToSchool : goBackToRole}
            disabled={loading}
            aria-label="Voltar"
            className="-ml-2"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <CardTitle className="text-2xl">
              {school === "other"
                ? "Criar conta"
                : role === "student"
                  ? "Conta de Estudante"
                  : role === "professor"
                    ? "Conta de Professor"
                    : "Conta de Liderança"}
            </CardTitle>
            <CardDescription>
              {school === "other" &&
                "Preencha seus dados e escolha uma senha — ou entre com o Google."}
              {school === "concept" && role === "student" &&
                "Diga sua série e escolha uma senha — ou entre com o Google."}
              {school === "concept" && role === "professor" &&
                "Diga quais séries você leciona e escolha uma senha — ou entre com o Google."}
              {school === "concept" && role === "leadership" &&
                `Diga seu cargo e use seu e-mail ${LEADERSHIP_EMAIL_DOMAIN}.`}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {school === "other" && (
            <>
              <div className="flex flex-col gap-2">
                <Label htmlFor="other_name">Nome completo</Label>
                <Input
                  id="other_name"
                  placeholder="Seu nome completo"
                  value={otherFullName}
                  onChange={(e) => setOtherFullName(e.target.value)}
                  disabled={loading}
                  required
                  maxLength={120}
                  autoComplete="name"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="other_phone">Telefone</Label>
                <Input
                  id="other_phone"
                  type="tel"
                  placeholder="(11) 91234-5678"
                  value={otherPhone}
                  onChange={(e) => setOtherPhone(e.target.value)}
                  disabled={loading}
                  required
                  maxLength={20}
                  autoComplete="tel"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="other_grade">
                  Sua série{" "}
                  <span className="text-xs text-muted-foreground font-normal">
                    (opcional)
                  </span>
                </Label>
                <select
                  id="other_grade"
                  value={gradeLevel}
                  onChange={(e) => setGradeLevel(e.target.value)}
                  disabled={loading}
                  className={cn(SELECT_CLASS, !gradeLevel && "text-muted-foreground")}
                >
                  <option value="">— Selecione (opcional) —</option>
                  {GRADE_LEVELS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          {school === "concept" && role === "student" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="grade">Sua série</Label>
              <select
                id="grade"
                value={gradeLevel}
                onChange={(e) => setGradeLevel(e.target.value)}
                disabled={loading}
                className={cn(SELECT_CLASS, !gradeLevel && "text-muted-foreground")}
                required
              >
                <option value="" disabled>
                  — Selecione sua série —
                </option>
                {GRADE_LEVELS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {school === "concept" && role === "professor" && (
            <TeachingPicker
              assignments={teachingAssignments}
              onChange={setTeachingAssignments}
              disabled={loading}
            />
          )}

          {school === "concept" && role === "leadership" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="leadership_title">Seu cargo de liderança</Label>
              <Input
                id="leadership_title"
                placeholder="Ex: Diretora, Coordenadora pedagógica, Mentora do 11º"
                value={leadershipTitle}
                onChange={(e) => setLeadershipTitle(e.target.value)}
                disabled={loading}
                required
                maxLength={80}
              />
              <p className="text-xs text-muted-foreground">
                Aceito qualquer texto que descreva sua função na escola. Use
                seu e-mail da Concept ({LEADERSHIP_EMAIL_DOMAIN}) — é ele que
                autoriza o papel de liderança.
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Label htmlFor="email">E-mail</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="voce@exemplo.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={loading}
              maxLength={254}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">Senha</Label>
              <Input
                id="password"
                type="password"
                autoComplete="new-password"
                placeholder="mínimo 8 caracteres"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={loading}
                maxLength={72}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password2">Repita a senha</Label>
              <Input
                id="password2"
                type="password"
                autoComplete="new-password"
                value={password2}
                onChange={(e) => setPassword2(e.target.value)}
                disabled={loading}
                maxLength={72}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Pelo menos 8 caracteres, com uma letra e um número.
          </p>

          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}

          <Button
            type="button"
            onClick={signUpWithEmail}
            disabled={loading}
            className="w-full h-12"
          >
            {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : "Criar conta"}
          </Button>

          <div className="relative py-1">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t border-input" />
            </div>
            <div className="relative flex justify-center">
              <span className="bg-card px-2 text-xs text-muted-foreground">ou</span>
            </div>
          </div>

          <button
            type="button"
            onClick={continueWithGoogle}
            disabled={loading}
            aria-label="Continuar com sua conta Google"
            className="w-full h-12 rounded-md bg-white hover:bg-zinc-100 active:bg-zinc-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-zinc-900 inline-flex items-center justify-center gap-3 px-4 font-medium shadow-sm border border-zinc-200"
          >
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <svg className="h-5 w-5" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"/>
                <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"/>
                <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"/>
                <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"/>
              </svg>
            )}
            <span className="text-sm sm:text-base">
              {loading ? "Aguarde..." : "Continuar com Google"}
            </span>
          </button>

          {school === "concept" && (
            <p className="text-xs text-muted-foreground text-center">
              Recomendado: use seu e-mail Google da escola (ex:{" "}
              <code>@conceptedu.com.br</code>).
            </p>
          )}

          <p className="text-sm text-muted-foreground text-center mt-2">
            Já tem uma conta?{" "}
            <Link href="/auth/login" className="text-accent underline-offset-4 hover:underline">
              Entrar
            </Link>
          </p>
        </div>
      </CardContent>
    </Card>
  )
}
