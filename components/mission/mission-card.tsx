"use client"

// CARTÃO DA MISSÃO — regra 30 da skill oficial v1.8, nativa do Atenis Web.
//
// Mostra a missão ATIVA do servidor (lida de /api/threads/[id]/mission,
// nunca do texto do modelo): cabeçalho "Missão N — título", cartão com a
// pergunta, o item em destaque e a instrução; campo de resposta real
// (Enter envia) e botão de largura total, desativado enquanto a resposta
// estiver vazia. Na missão de escrita, a lousa substitui o campo.
//
// O envio leva o ID da missão exibida: o servidor só avalia se ele for o da
// missão pendente agora (regra 31, passagem 2). Pontuação e prontidão não
// viajam no payload — são do servidor.

import { useEffect, useState } from "react"
import { Send } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { WritingBoard, type DrawingPayload } from "@/components/mission/writing-board"
import type { Mission } from "@/lib/skill/mission"

export function MissionCard({
  mission,
  disabled,
  onSubmitText,
  onSubmitDrawing,
}: {
  mission: Mission
  disabled?: boolean
  onSubmitText: (answer: string, missionId: string) => void
  onSubmitDrawing: (drawing: DrawingPayload, missionId: string) => void
}) {
  const [answer, setAnswer] = useState("")
  // Missão nova ⇒ campo limpo (nunca resíduo da anterior).
  useEffect(() => setAnswer(""), [mission.id])
  const ready = answer.trim().length > 0 && !disabled

  const submit = () => {
    if (!ready) return
    onSubmitText(answer.trim(), mission.id)
    setAnswer("")
  }

  const inputId = `mission-answer-${mission.id}`
  return (
    <section
      data-testid="mission-card"
      data-mission-id={mission.id}
      className="mx-auto max-w-3xl animate-fade-in space-y-3 rounded-2xl border border-border bg-background p-4 shadow-sm"
    >
      <h3 className="text-sm font-semibold text-muted-foreground">{mission.title}</h3>

      <div className="space-y-3 rounded-xl border border-border/70 bg-secondary/40 p-4 text-center">
        <p className="text-base font-medium">{mission.question}</p>
        {mission.item && (
          <p
            data-testid="mission-item"
            className={
              mission.item.length <= 24
                ? "py-2 font-display text-4xl font-bold sm:text-5xl"
                : "py-1 text-lg italic leading-relaxed"
            }
          >
            {mission.item}
          </p>
        )}
        <p className="text-sm text-muted-foreground">{mission.instruction}</p>
      </div>

      {mission.kind === "escrita" ? (
        <WritingBoard disabled={disabled} onSubmit={(d) => onSubmitDrawing(d, mission.id)} />
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <Label htmlFor={inputId}>{mission.inputLabel}</Label>
          <Input
            id={inputId}
            data-testid="mission-input"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={mission.placeholder}
            autoComplete="off"
            disabled={disabled}
            className="text-base"
          />
          <Button type="submit" data-testid="mission-send" className="w-full" disabled={!ready}>
            <Send className="mr-2 h-4 w-4" /> Enviar resposta
          </Button>
        </form>
      )}
    </section>
  )
}
