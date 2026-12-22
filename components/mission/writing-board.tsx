"use client"

// LOUSA INTERATIVA — regra 30.4 da skill oficial v1.8, nativa do Atenis Web.
//
// Canvas com captura de mouse, caneta e toque (Pointer Events), sem rolar a
// página durante o traço (`touch-action: none` + preventDefault), com
// Desfazer (último traço), Limpar (todos) e Enviar (desativado até haver
// pelo menos um traço). Ao enviar, entrega os PONTOS REAIS (normalizados em
// 0..1) e o PNG do desenho — o servidor avalia a imagem; os pontos vão no
// payload para auditoria e para avaliação futura por traço.

import { useCallback, useEffect, useRef, useState } from "react"
import { Eraser, Send, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"

export type Point = [number, number]
export interface DrawingPayload {
  png: string
  strokes: Point[][]
  width: number
  height: number
}

export function WritingBoard({
  disabled,
  onSubmit,
  sendLabel = "Enviar resposta",
}: {
  disabled?: boolean
  onSubmit: (d: DrawingPayload) => void
  sendLabel?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [strokes, setStrokes] = useState<Point[][]>([])
  const drawing = useRef<Point[] | null>(null)

  const redraw = useCallback((all: Point[][]) => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext("2d")
    if (!ctx) return
    ctx.fillStyle = "#ffffff"
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.strokeStyle = "#111827"
    ctx.lineWidth = Math.max(3, c.width / 160)
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    for (const s of all) {
      if (s.length === 0) continue
      ctx.beginPath()
      ctx.moveTo(s[0][0] * c.width, s[0][1] * c.height)
      if (s.length === 1) ctx.lineTo(s[0][0] * c.width + 0.1, s[0][1] * c.height + 0.1)
      for (const [x, y] of s.slice(1)) ctx.lineTo(x * c.width, y * c.height)
      ctx.stroke()
    }
  }, [])

  // Resolução real do canvas acompanha o tamanho exibido (nítido no celular).
  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const fit = () => {
      const r = c.getBoundingClientRect()
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      c.width = Math.max(1, Math.round(r.width * dpr))
      c.height = Math.max(1, Math.round(r.height * dpr))
      redraw(strokes)
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(c)
    return () => ro.disconnect()
  }, [redraw, strokes])

  const pointOf = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    return [Number(x.toFixed(4)), Number(y.toFixed(4))]
  }

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = [pointOf(e)]
    redraw([...strokes, drawing.current])
  }
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return
    e.preventDefault()
    drawing.current.push(pointOf(e))
    redraw([...strokes, drawing.current])
  }
  const onUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return
    e.preventDefault()
    const s = drawing.current
    drawing.current = null
    setStrokes((cur) => [...cur, s])
  }

  const send = () => {
    const c = canvasRef.current
    if (!c || strokes.length === 0 || disabled) return
    redraw(strokes)
    onSubmit({ png: c.toDataURL("image/png"), strokes, width: c.width, height: c.height })
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        data-testid="mission-board"
        aria-label="Lousa para desenhar a resposta"
        className="block h-56 w-full rounded-xl border border-border bg-white sm:h-64"
        style={{ touchAction: "none" }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={onUp}
      />
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          disabled={disabled || strokes.length === 0}
          onClick={() => setStrokes((cur) => cur.slice(0, -1))}
        >
          <Undo2 className="mr-2 h-4 w-4" /> Desfazer
        </Button>
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          disabled={disabled || strokes.length === 0}
          onClick={() => setStrokes([])}
        >
          <Eraser className="mr-2 h-4 w-4" /> Limpar
        </Button>
      </div>
      <Button type="button" className="w-full" disabled={disabled || strokes.length === 0} onClick={send}>
        <Send className="mr-2 h-4 w-4" /> {sendLabel}
      </Button>
    </div>
  )
}
