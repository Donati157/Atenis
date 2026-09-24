import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// POST /api/plan/advance-day
// Body: { plan_id: string, expected_day: number }
//
// Chama a RPC advance_study_plan_day (SECURITY DEFINER, atômica com
// SELECT FOR UPDATE + unique(plan_id, day_number)). O expected_day é
// validado no banco — cliente NÃO controla o incremento.
//
// Retorno: { ok: true, advanced: boolean, state: { current_day, status,
//                                                  total_days, plan_id } }
//   advanced=false quando a request é idempotente (dia já concluído
//   por outra request ou plan não mais ativo).
export async function POST(req: Request) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 })
  }

  const { plan_id, expected_day } = (body ?? {}) as {
    plan_id?: unknown
    expected_day?: unknown
  }
  if (typeof plan_id !== "string" || typeof expected_day !== "number") {
    return NextResponse.json(
      { error: "missing or invalid plan_id/expected_day" },
      { status: 400 },
    )
  }
  if (!Number.isInteger(expected_day) || expected_day < 1) {
    return NextResponse.json({ error: "expected_day must be integer >= 1" }, { status: 400 })
  }

  const { data, error } = await supabase.rpc("advance_study_plan_day", {
    p_plan_id: plan_id,
    p_expected_day: expected_day,
  })

  if (error) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: 400 },
    )
  }

  const row = Array.isArray(data) ? data[0] : data
  if (!row) {
    return NextResponse.json({ error: "no state returned" }, { status: 500 })
  }

  return NextResponse.json({
    ok: true,
    advanced: !!row.advanced,
    state: {
      plan_id: row.plan_id,
      current_day: row.current_day,
      status: row.status,
      total_days: row.total_days,
    },
  })
}
