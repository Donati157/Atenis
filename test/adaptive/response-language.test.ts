// test/adaptive/response-language.test.ts
//
// Regressão do idioma. Instruir "espelhe o aluno" no prompt NÃO bastou:
// testado em produção, pergunta em inglês voltava em português, porque todo
// o stack de prompt é escrito em PT. A decisão passou pro servidor.

import { describe, it, expect } from "vitest"
import {
  detectLanguage,
  resolveResponseLanguage,
  languageDirectivePrompt,
} from "../../lib/adaptive/response-language"

describe("detectLanguage", () => {
  it("português", () => {
    expect(detectLanguage("me ajuda a estudar plano cartesiano")).toBe("pt")
    expect(detectLanguage("Tenho uma prova sobre Plano Cartesiano")).toBe("pt")
    expect(detectLanguage("me explica esse capítulo por favor")).toBe("pt")
  })

  it("inglês", () => {
    expect(detectLanguage("Help me study for my Cartesian plane test.")).toBe("en")
    expect(detectLanguage("Can you explain the main theme?")).toBe("en")
    expect(detectLanguage("I want to understand this")).toBe("en")
  })

  it("espanhol", () => {
    expect(detectLanguage("Necesito estudiar para mi examen")).toBe("es")
    expect(detectLanguage("Ayúdame a estudiar para mi examen")).toBe("es")
  })

  it("texto curto/ambíguo devolve null em vez de chutar", () => {
    expect(detectLanguage("sim")).toBeNull()
    expect(detectLanguage("ok")).toBeNull()
    expect(detectLanguage("")).toBeNull()
    expect(detectLanguage("(3, 2)")).toBeNull()
  })
})

describe("resolveResponseLanguage — usa contexto quando a última é curta", () => {
  it('"continua" após português segue português', () => {
    expect(
      resolveResponseLanguage(["me ajuda a estudar plano cartesiano", "continua"]),
    ).toBe("pt")
  })

  it('"yes" após inglês segue inglês', () => {
    expect(
      resolveResponseLanguage(["Help me study for my test", "yes"]),
    ).toBe("en")
  })

  it("troca de idioma no meio é acompanhada", () => {
    expect(
      resolveResponseLanguage([
        "me ajuda a estudar plano cartesiano",
        "Can you explain that again in English please?",
      ]),
    ).toBe("en")
  })

  it("sem sinal nenhum devolve null (não força idioma)", () => {
    expect(resolveResponseLanguage(["ok", "sim"])).toBeNull()
    expect(resolveResponseLanguage([])).toBeNull()
  })
})

describe("languageDirectivePrompt", () => {
  it("nomeia o idioma e diz que vale pra resposta inteira", () => {
    const en = languageDirectivePrompt("en")
    expect(en).toMatch(/ENGLISH/)
    expect(en).toMatch(/Write the entire reply in English/)
    expect(en).toMatch(/N(ã|a)o s(ó|o) a primeira frase|resposta COMPLETA/i)
  })

  it("avisa que as instruções em PT não definem o idioma", () => {
    for (const l of ["pt", "en", "es"] as const) {
      const p = languageDirectivePrompt(l)
      expect(p).toMatch(/portugu(ê|e)s por conveni(ê|e)ncia[\s\S]*interna/i)
      expect(p).toMatch(/NUNCA[\s\S]*copiar frases-modelo/i)
    }
  })

  it("o idioma do material não decide", () => {
    expect(languageDirectivePrompt("pt")).toMatch(/idioma do MATERIAL/i)
  })

  it("espanhol e português têm a instrução final no próprio idioma", () => {
    expect(languageDirectivePrompt("es")).toMatch(/Escribe toda la respuesta en espa(ñ|n)ol/)
    expect(languageDirectivePrompt("pt")).toMatch(/Escreva a resposta inteira em portugu(ê|e)s/)
  })
})
