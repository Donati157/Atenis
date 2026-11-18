// ISOLAMENTO do estado pedagógico entre alunos.
//
// `loadThreadState` / `loadMaterialAnalysis` usam SERVICE CLIENT (RLS não se
// aplica) e recebem `threadId` vindo do BODY da request. Sem escopo por
// usuário, o aluno A mandava o threadId do aluno B e:
//   • LIA o estado de B (objetivo + pergunta pendente) — medido, vazou;
//   • SOBRESCREVIA a linha de B, porque o `rowId` lido era o de B.
// E duas requisições concorrentes na mesma thread criavam DUAS linhas de
// estado, deixando a leitura dependente da ordenação.
//
// Estes testes travam as três propriedades no código-fonte, porque o que as
// garante não é a saída de uma função pura — é a cláusula da query e o id da
// linha.
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { stateRowId } from "@/lib/adaptive/thread-state"

const ROOT = join(import.meta.dirname, "..", "..")
const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

describe("leituras com service client são escopadas por usuário", () => {
  for (const [file, fn] of [
    ["lib/adaptive/thread-state.ts", "loadThreadState"],
    ["lib/adaptive/material.ts", "loadMaterialAnalysis"],
  ] as const) {
    it(`${fn} filtra por user_id`, () => {
      const src = read(file)
      const i = src.indexOf(`export async function ${fn}`)
      expect(i).toBeGreaterThan(-1)
      const corpo = src.slice(i, src.indexOf("\n}", i))
      expect(corpo).toMatch(/\.eq\("thread_id", threadId\)/)
      expect(corpo, `${fn} precisa filtrar por user_id`).toMatch(/\.eq\("user_id", userId\)/)
    })
  }
})

describe("a rota recusa thread de outro usuário", () => {
  const route = read("app/api/chat/route.ts")

  it("consulta o dono da thread", () => {
    expect(route).toMatch(/threadOwner\(threadId\)/)
  })

  it("responde 403 quando o dono é outro", () => {
    expect(route).toMatch(/ownerId !== userId/)
    expect(route).toMatch(/forbidden_thread/)
    const i = route.indexOf("forbidden_thread")
    expect(route.slice(i - 200, i + 200)).toMatch(/status: 403/)
  })

  it("a recusa vem ANTES de qualquer escrita de estado", () => {
    const gate = route.indexOf("forbidden_thread")
    const write = route.indexOf("persistThreadState")
    expect(gate).toBeGreaterThan(-1)
    expect(write).toBeGreaterThan(gate)
  })
})

describe("escrita de estado é idempotente sob concorrência", () => {
  it("o id da linha é derivado de thread + usuário", () => {
    const a = stateRowId("11111111-1111-1111-1111-111111111111", "u1")
    const b = stateRowId("11111111-1111-1111-1111-111111111111", "u1")
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })

  it("threads diferentes e usuários diferentes dão ids diferentes", () => {
    const t1 = stateRowId("11111111-1111-1111-1111-111111111111", "u1")
    const t2 = stateRowId("22222222-2222-2222-2222-222222222222", "u1")
    const u2 = stateRowId("11111111-1111-1111-1111-111111111111", "u2")
    expect(new Set([t1, t2, u2]).size).toBe(3)
  })

  it("grava por upsert, não insert — insert duplicava sob corrida", () => {
    const src = read("lib/adaptive/thread-state.ts")
    const i = src.indexOf("export async function saveThreadState")
    const corpo = src.slice(i, src.indexOf("\n}", i))
    expect(corpo).toMatch(/\.upsert\(/)
    expect(corpo).toMatch(/onConflict: "id"/)
    expect(corpo).not.toMatch(/\.insert\(/)
  })
})
