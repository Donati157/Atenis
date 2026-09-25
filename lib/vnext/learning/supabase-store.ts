// lib/vnext/learning/supabase-store.ts
//
// Implementação Supabase do LearningStore. SERVER-ONLY.
//
// Substitui o InMemoryLearningStore que era instanciado por request em
// app/api/vnext/session/route.ts:142 — com ele, o estado da sessão morria
// ao fim de cada request e o cliente precisava reenviar o estado inteiro
// como `priorState`.
//
// Duas consequências disso, ambas resolvidas aqui:
//   1. Refresh apagava a sessão inteira.
//   2. `priorState` chegava como z.record(z.string(), z.unknown()) e era
//      usado com cast (route.ts:69,158), sem passar por deserializeState.
//      Ou seja, mastery / attempts / answeredSuccessfully / verifyPassStreak
//      eram controlados pelo browser.
//
// Aqui o servidor é dono do estado. O que vem do banco é validado por
// deserializeState, que também aplica migração de schemaVersion.

import type { LearningStore } from "@/lib/vnext/learning/store"
import type { LearningTopicState } from "@/lib/vnext/learning/types"
import { deserializeState, serializeState } from "@/lib/vnext/learning/serialize"
import { getServiceClient } from "@/lib/supabase/service"

const TABLE = "learning_topic_state"

export class SupabaseLearningStore implements LearningStore {
  async load(studentId: string, topic: string): Promise<LearningTopicState | null> {
    const sb = getServiceClient()
    if (!sb) return null

    const { data, error } = await sb
      .from(TABLE)
      .select("state")
      .eq("student_id", studentId)
      .eq("topic", topic)
      .maybeSingle()

    if (error || !data?.state) return null

    try {
      // Valida e migra. Estado corrompido ou de versão incompatível não
      // pode derrubar a sessão: devolve null e o Runtime começa do zero.
      const result = deserializeState(data.state)
      return result.ok ? result.state : null
    } catch {
      return null
    }
  }

  async save(state: LearningTopicState): Promise<void> {
    const sb = getServiceClient()
    if (!sb) return

    await sb.from(TABLE).upsert(
      {
        student_id: state.studentId,
        topic: state.topic,
        schema_version: state.schemaVersion,
        state: serializeState(state),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "student_id,topic" },
    )
  }

  async delete(studentId: string, topic: string): Promise<void> {
    const sb = getServiceClient()
    if (!sb) return
    await sb.from(TABLE).delete().eq("student_id", studentId).eq("topic", topic)
  }

  async listByStudent(studentId: string): Promise<LearningTopicState[]> {
    const sb = getServiceClient()
    if (!sb) return []

    const { data } = await sb
      .from(TABLE)
      .select("state")
      .eq("student_id", studentId)
      .order("updated_at", { ascending: false })
      .limit(50)

    const out: LearningTopicState[] = []
    for (const row of data ?? []) {
      try {
        const result = deserializeState((row as { state: unknown }).state)
        if (result.ok) out.push(result.state)
      } catch {
        // linha corrompida é ignorada, não quebra a listagem
      }
    }
    return out
  }
}
