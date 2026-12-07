// TODA rota que chama IA exige sessão.
//
// Encontrado em dez/2026, confirmado em produção: os cinco corretores
// aceitavam requisição sem sessão (o middleware só protege /dashboard,
// /protected e /admin). Qualquer pessoa podia gastar a OPENAI_API_KEY do
// Atenis mandando redações e imagens. Este teste varre app/api: rota nova
// que chame modelo sem portão quebra aqui, antes de produção.
import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const API = join(import.meta.dirname, "..", "..", "app", "api")

function routes(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) routes(p, out)
    else if (n === "route.ts") out.push(p)
  }
  return out
}

const AI = /\b(generateObject|generateText|streamText)\s*\(/
const GATE = /requireUser\(\)|auth\.getUser\(\)/

describe("rotas de IA exigem sessão", () => {
  const ai = routes(API).filter((f) => AI.test(readFileSync(f, "utf8")))

  it("encontra as rotas de IA (chat, corretores, plano)", () => {
    expect(ai.length).toBeGreaterThanOrEqual(7)
  })

  for (const f of ai) {
    const rel = f.slice(f.indexOf("app/api"))
    it(`${rel} verifica sessão ANTES de chamar o modelo`, () => {
      const src = readFileSync(f, "utf8")
      const gate = src.search(GATE)
      const call = src.search(AI)
      expect(gate, "sem portão de sessão").toBeGreaterThan(-1)
      expect(gate, "o portão vem depois da chamada de IA").toBeLessThan(call)
      expect(src).toMatch(/status:\s*401|requireUser\(\)/)
    })
  }
})
