// GABARITO CEGO CIFRADO — o aluno consegue ler a linha de estado da própria
// conversa; o gabarito nunca pode aparecer em texto claro nela.
import { describe, it, expect, beforeAll } from "vitest"
import { sealAnswerKey, openAnswerKey } from "@/lib/adaptive/answer-key-store"

beforeAll(() => {
  process.env.ATENIS_ANSWER_KEY_SECRET = "segredo-de-teste"
})

const KEY = { items: [{ solution: "3x = 15, então x = 5", finalAnswer: "x = 5", notEnough: "", requirements: [] }] }

describe("answer-key-store", () => {
  it("ida e volta", () => {
    const s = sealAnswerKey(KEY)!
    expect(openAnswerKey(s)).toEqual(KEY)
  })
  it("o texto gravado não contém o gabarito", () => {
    const s = sealAnswerKey(KEY)!
    // "x = 5" tem espaço, que não existe em base64. ("3x" pode surgir por
    // acaso no texto cifrado: o teste falhava de vez em quando.)
    expect(s).not.toMatch(/x = 5|3x = 15/)
    expect(Buffer.from(s.split(".")[3], "base64url").toString("utf8")).not.toMatch(/x = 5/)
  })
  it("adulterado ou com outra chave → null (nunca lixo)", () => {
    const s = sealAnswerKey(KEY)!
    const parts = s.split(".")
    const body = Buffer.from(parts[3], "base64url")
    body[0] ^= 0xff
    expect(openAnswerKey([parts[0], parts[1], parts[2], body.toString("base64url")].join("."))).toBeNull()
    process.env.ATENIS_ANSWER_KEY_SECRET = "outro"
    expect(openAnswerKey(s)).toBeNull()
    process.env.ATENIS_ANSWER_KEY_SECRET = "segredo-de-teste"
  })
  it("vazio/ausente → null", () => {
    expect(sealAnswerKey(null)).toBeNull()
    expect(sealAnswerKey({ items: [] })).toBeNull()
    expect(openAnswerKey(null)).toBeNull()
    expect(openAnswerKey("lixo")).toBeNull()
  })
})
