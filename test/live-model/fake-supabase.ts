// BANCO EM MEMÓRIA para a validação com MODELO REAL sem tocar em nenhum
// Supabase (decisão de Donati, 28/12/2026: só existe o projeto de produção, e
// nenhum teste cria contas nele). Implementa o subconjunto do query builder
// do supabase-js que o /api/chat, a evidência, o estado da conversa e a
// rota da missão usam — com as MESMAS restrições de unicidade das migrations
// que importam para a regra 29/31:
//   - learning_events: (user_id, metadata->>evidence_key) único → 23505
//     (índice learning_events_evidence_key_uniq, migration 032);
//   - topic_mastery: (user_id, subject, topic);
//   - chat_messages / chat_threads / profiles: id.
// RLS NÃO é simulado aqui: isolamento entre contas foi provado no Postgres
// real (PGlite com as migrations e validação real de 25/12). Este banco só
// existe para a rota rodar ponta a ponta com o modelo de verdade.

type Row = Record<string, unknown>
type Filter = (r: Row) => boolean

const UNIQUE: Record<string, string[][]> = {
  chat_messages: [["id"]],
  chat_threads: [["id"]],
  profiles: [["id"]],
  topic_mastery: [["user_id", "subject", "topic"]],
}

let clock = Date.parse("2026-12-28T12:00:00.000Z")
const now = () => new Date((clock += 1000)).toISOString()

function get(r: Row, col: string): unknown {
  const m = /^(\w+)->>(\w+)$/.exec(col)
  if (m) {
    const o = r[m[1]] as Record<string, unknown> | null | undefined
    const v = o?.[m[2]]
    return v == null ? null : String(v)
  }
  return r[col]
}

function project(r: Row, cols: string): Row {
  const c = cols.trim()
  if (!c || c === "*") return { ...r }
  const out: Row = {}
  for (const k of c.split(",").map((s) => s.trim()).filter(Boolean)) out[k] = r[k] ?? null
  return out
}

export class FakeDb {
  tables: Record<string, Row[]> = {}
  constructor(seed: Record<string, Row[]> = {}) {
    for (const [k, v] of Object.entries(seed)) this.tables[k] = v.map((r) => ({ ...r }))
  }
  t(name: string): Row[] {
    return (this.tables[name] ??= [])
  }

  private conflict(name: string, row: Row, keys: string[], except?: Row): Row | undefined {
    return this.t(name).find((r) => r !== except && keys.every((k) => get(r, k) === get(row, k)))
  }

  private violates(name: string, row: Row, except?: Row): boolean {
    for (const keys of UNIQUE[name] ?? []) if (this.conflict(name, row, keys, except)) return true
    if (name === "learning_events" && row.kind === "exercise_answer") {
      const key = get(row, "metadata->>evidence_key")
      if (key != null) {
        const dup = this.t(name).find(
          (r) => r !== except && r.user_id === row.user_id && get(r, "metadata->>evidence_key") === key,
        )
        if (dup) return true
      }
    }
    return false
  }

  insertRow(name: string, input: Row): { row?: Row; error?: { code: string; message: string } } {
    const row: Row = { created_at: now(), ...input }
    row.id ??= crypto.randomUUID()
    if (name === "chat_threads") row.updated_at ??= row.created_at
    if (this.violates(name, row)) return { error: { code: "23505", message: `duplicate key value (${name})` } }
    this.t(name).push(row)
    return { row }
  }

  upsertRow(name: string, input: Row, onConflict: string[], ignoreDuplicates: boolean) {
    const existing = this.conflict(name, input, onConflict)
    if (existing) {
      if (ignoreDuplicates) return { row: undefined }
      Object.assign(existing, input)
      return { row: existing }
    }
    return this.insertRow(name, input)
  }

  client(userId: string | null) {
    return {
      auth: {
        getUser: async () =>
          userId
            ? { data: { user: { id: userId, email: `${userId}@harness.invalid` } }, error: null }
            : { data: { user: null }, error: { message: "no session" } },
      },
      from: (name: string) => new Query(this, name),
      rpc: async () => ({ data: null, error: { message: "rpc não simulado" } }),
    }
  }
}

class Query implements PromiseLike<{ data: unknown; error: unknown; count?: number }> {
  private filters: Filter[] = []
  private orders: Array<{ col: string; asc: boolean }> = []
  private lim: number | null = null
  private cols = "*"
  private op: "select" | "insert" | "upsert" | "update" | "delete" = "select"
  private payload: Row[] = []
  private patch: Row = {}
  private onConflict: string[] = ["id"]
  private ignoreDup = false
  private returning = false
  private mode: "many" | "single" | "maybe" = "many"

  constructor(
    private db: FakeDb,
    private name: string,
  ) {}

  select(cols = "*") {
    if (this.op === "select") this.cols = cols
    else this.returning = true
    return this
  }
  insert(rows: Row | Row[]) {
    this.op = "insert"
    this.payload = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(rows: Row | Row[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = "upsert"
    this.payload = Array.isArray(rows) ? rows : [rows]
    if (opts.onConflict) this.onConflict = opts.onConflict.split(",").map((s) => s.trim())
    this.ignoreDup = !!opts.ignoreDuplicates
    return this
  }
  update(patch: Row) {
    this.op = "update"
    this.patch = patch
    return this
  }
  delete() {
    this.op = "delete"
    return this
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => get(r, col) === v)
    return this
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => get(r, col) !== v)
    return this
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(get(r, col)))
    return this
  }
  lte(col: string, v: string) {
    this.filters.push((r) => get(r, col) != null && String(get(r, col)) <= v)
    return this
  }
  gte(col: string, v: string) {
    this.filters.push((r) => get(r, col) != null && String(get(r, col)) >= v)
    return this
  }
  is(col: string, v: unknown) {
    this.filters.push((r) => (get(r, col) ?? null) === v)
    return this
  }
  filter(col: string, op: string, v: unknown) {
    if (op !== "eq") throw new Error(`filtro ${op} não simulado`)
    return this.eq(col, v)
  }
  match(obj: Row) {
    for (const [k, v] of Object.entries(obj)) this.eq(k, v)
    return this
  }
  order(col: string, opts: { ascending?: boolean } = {}) {
    this.orders.push({ col, asc: opts.ascending !== false })
    return this
  }
  limit(n: number) {
    this.lim = n
    return this
  }
  maybeSingle() {
    this.mode = "maybe"
    return this
  }
  single() {
    this.mode = "single"
    return this
  }

  private run(): { data: unknown; error: unknown } {
    const table = this.db.t(this.name)
    const match = (r: Row) => this.filters.every((f) => f(r))
    let rows: Row[] = []
    if (this.op === "insert" || this.op === "upsert") {
      for (const p of this.payload) {
        const res =
          this.op === "insert"
            ? this.db.insertRow(this.name, p)
            : this.db.upsertRow(this.name, p, this.onConflict, this.ignoreDup)
        if (res.error) return { data: null, error: res.error }
        if (res.row) rows.push(res.row)
      }
      if (!this.returning) return { data: null, error: null }
    } else if (this.op === "update") {
      rows = table.filter(match)
      for (const r of rows) Object.assign(r, this.patch)
      if (!this.returning) return { data: null, error: null }
    } else if (this.op === "delete") {
      rows = table.filter(match)
      this.db.tables[this.name] = table.filter((r) => !match(r))
      if (!this.returning) return { data: null, error: null }
    } else {
      rows = table.filter(match)
    }
    for (const o of [...this.orders].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = get(a, o.col) as string | number | null
        const y = get(b, o.col) as string | number | null
        if (x === y) return 0
        if (x == null) return 1
        if (y == null) return -1
        return (x < y ? -1 : 1) * (o.asc ? 1 : -1)
      })
    }
    if (this.lim != null) rows = rows.slice(0, this.lim)
    const out = rows.map((r) => project(r, this.cols))
    if (this.mode === "many") return { data: out, error: null }
    if (out.length > 1) return { data: null, error: { code: "PGRST116", message: "mais de uma linha" } }
    if (out.length === 0)
      return this.mode === "maybe" ? { data: null, error: null } : { data: null, error: { code: "PGRST116", message: "nenhuma linha" } }
    return { data: out[0], error: null }
  }

  then<A = { data: unknown; error: unknown }, B = never>(
    ok?: ((v: { data: unknown; error: unknown }) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(ok, fail)
  }
}
