import { generateObject } from "ai"
import { openai } from "@ai-sdk/openai"
import { z } from "zod"
import { createClient } from "@/lib/supabase/server"
import { deriveWeakAreas, type MasteryRow } from "@/lib/adaptive/recommendation"

export const maxDuration = 30

const planSchema = z.object({
  title: z.string(),
  goal: z.string(),
  days: z.array(
    z.object({
      day: z.number(),
      subject: z.string(),
      topic: z.string(),
      tasks: z.array(z.string()),
      estimatedMinutes: z.number(),
    }),
  ),
})

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return Response.json({ error: "unauthorized" }, { status: 401 })

    const { goal, days, gradeLevel, weakAreas } = await req.json()

    if (!goal || typeof goal !== "string") {
      return Response.json({ error: "goal required" }, { status: 400 })
    }

    // Pontos fracos vindos do MODELO do aluno, não do que ele digitou.
    // Antes `weakAreas` era só um campo de texto livre (plan-builder.tsx:43),
    // então o plano não refletia o que o aluno de fato errou. Agora a
    // evidência acumulada em topic_mastery entra na geração — é o ponto em
    // que a adaptação vira uma ação real do produto.
    const { data: masteryData } = await supabase
      .from("topic_mastery")
      .select("subject, topic, box, times_seen, times_correct, last_seen, next_review")
      .eq("user_id", user.id)
      .limit(200)

    const derived = deriveWeakAreas((masteryData ?? []) as MasteryRow[])
    const declared: string[] = Array.isArray(weakAreas)
      ? weakAreas.filter((w: unknown): w is string => typeof w === "string" && w.trim().length > 0)
      : []

    // Evidência primeiro, depois o que o aluno declarou. Sem duplicar.
    const effectiveWeakAreas = [...derived, ...declared.filter((d) => !derived.includes(d))]

    const { object } = await generateObject({
      model: openai("gpt-4o-mini"),
      schema: planSchema,
      messages: [
        {
          role: "system",
          content: `Você é um tutor brasileiro que monta planos de estudo personalizados.

Gere um plano de ${days || 7} dias com base no objetivo do aluno. Cada dia deve ter:
- subject: matéria (Português, Matemática, História, etc.)
- topic: tópico específico a estudar
- tasks: lista de 2-4 tarefas concretas do dia (ex: "Ler capítulo X", "Resolver 10 questões do ENEM sobre Y", "Fazer resumo em 1 página")
- estimatedMinutes: tempo estimado

Considere:
- Progressão gradual (do fácil ao difícil)
- Mix de matérias (não concentrar 1 matéria só)
- Revisão dos pontos fracos identificados (se houver)
- Tarefas ATIVAS (fazer exercícios, resumir), não só ler

Title e goal devem refletir o que o aluno pediu. Tudo em português brasileiro.`,
        },
        {
          role: "user",
          content: `Monte um plano de estudos:
Objetivo: ${goal}
Série do aluno: ${gradeLevel || "não informada"}
Quantidade de dias: ${days || 7}
${
            effectiveWeakAreas.length > 0
              ? `Pontos fracos detectados pelo sistema a partir do desempenho real do aluno (priorize estes): ${effectiveWeakAreas.join(", ")}`
              : "Sem pontos fracos conhecidos ainda."
          }`,
        },
      ],
    })

    // Devolve o que guiou a geração, pra UI poder mostrar ao aluno por que
    // o plano ficou assim.
    return Response.json({ plan: object, weakAreasUsed: effectiveWeakAreas })
  } catch (error) {
    console.error("[study-plan/generate] error:", error)
    return Response.json({ error: "Falha ao gerar o plano" }, { status: 500 })
  }
}
