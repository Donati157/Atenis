"use client"

// components/tutor-home.tsx
//
// A ENTRADA DO ATENIS — centrada na conversa.
//
// Decisão de produto (dez/2026): ao entrar, o aluno encontra a conversa com
// a IA. Não há plano de estudos para configurar, módulo para escolher nem
// formulário para preencher antes de começar. Ele escreve "tenho prova de
// química semana que vem" e o motor pedagógico identifica o objetivo,
// fecha o escopo e conduz.
//
// Esta tela antes mostrava "Seu plano de hoje" e cartões de Insights, com
// links para módulos que saíram da navegação principal. As rotas continuam
// existindo; só não são mais a porta de entrada.

import { Card } from "@/components/ui/card"
import { MessageSquare, FileText, Target } from "lucide-react"
import { getDisplayName } from "@/lib/display-name"

interface Props {
  userName?: string
  userEmail?: string | null
  userRole?: string | null
  /** Preenche a caixa de mensagem com o exemplo escolhido. */
  onPick?: (text: string) => void
}

/** Os três jeitos de começar — os mesmos exemplos da especificação. */
const STARTERS: Array<{ text: string; icon: typeof MessageSquare }> = [
  { text: "Tenho prova de química na semana que vem.", icon: MessageSquare },
  { text: "Me ajuda a estudar esse PDF.", icon: FileText },
  { text: "Preciso aprender figuras de linguagem para minha prova.", icon: Target },
]

export function TutorHome({ userName, userEmail, userRole, onPick }: Props) {
  const firstName = getDisplayName({ fullName: userName, email: userEmail, role: userRole })

  return (
    <div className="flex flex-col items-center justify-center text-center px-2 py-8 sm:py-14">
      <h2 className="text-2xl sm:text-3xl font-bold font-display text-balance">
        {firstName ? `Oi, ${firstName}.` : "Oi."} O que você precisa estudar?
      </h2>
      <p className="mt-2 text-sm sm:text-base text-muted-foreground max-w-md text-balance">
        Escreva do seu jeito ou anexe o material da prova. Eu descubro o que você já sabe e
        te preparo a partir daí.
      </p>

      <div className="mt-6 sm:mt-8 grid grid-cols-1 sm:grid-cols-3 gap-3 w-full max-w-2xl">
        {STARTERS.map(({ text, icon: Icon }) => (
          <Card
            key={text}
            role="button"
            tabIndex={0}
            onClick={() => onPick?.(text)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                onPick?.(text)
              }
            }}
            className="p-3 sm:p-4 cursor-pointer text-left hover:border-accent/50 hover:bg-secondary/50 transition-colors"
          >
            <Icon className="h-4 w-4 text-accent mb-2" aria-hidden="true" />
            <span className="text-sm text-foreground/90">{text}</span>
          </Card>
        ))}
      </div>
    </div>
  )
}
