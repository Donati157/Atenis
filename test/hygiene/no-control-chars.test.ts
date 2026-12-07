// Nenhum caractere de controle invisível no código-fonte.
//
// Encontrado em dez/2026: uma edição automatizada transformou o `\b` de uma
// regex num caractere BACKSPACE real (0x08). A regex continuava compilando e
// passando no typecheck — só nunca casava como deveria. É invisível em
// revisão de código; só uma varredura pega.
import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dirname, "..", "..")

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(p)
  }
  return out
}

describe("higiene do código-fonte", () => {
  const files = ["lib", "app", "components", "test"].flatMap((d) => walk(join(ROOT, d)))

  it("varre um número razoável de arquivos", () => {
    expect(files.length).toBeGreaterThan(50)
  })

  it("nenhum arquivo contém caractere de controle (exceto tab e quebra de linha)", () => {
    const bad: string[] = []
    for (const f of files) {
      const src = readFileSync(f, "utf8")
      // eslint-disable-next-line no-control-regex
      const m = src.match(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/)
      if (m) bad.push(`${f.replace(ROOT + "/", "")} (U+${m[0].charCodeAt(0).toString(16).padStart(4, "0")})`)
    }
    expect(bad).toEqual([])
  })
})
