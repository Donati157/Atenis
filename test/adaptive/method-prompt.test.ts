// test/adaptive/method-prompt.test.ts
//
// Travas de regressão nas regras do Método que foram violadas em teste real
// e nas que não podem voltar:
//   - idioma espelhando o aluno (antes era "sempre português brasileiro")
//   - material anexado não é pedido de novo ao aluno
//   - afirmação sobre a obra precisa ser fundamentada no material
//   - grade_level não é perguntado
//   - data da prova não é exigida
//   - simulado dentro do método, não como modo
//   - cronograma/dias fora do protagonismo

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { TEACHING_METHODS_PROMPT } from "../../lib/teaching-methods"

const ROOT = join(import.meta.dirname, "..", "..")
const chatRoute = readFileSync(join(ROOT, "app/api/chat/route.ts"), "utf8")
const methodsFile = readFileSync(join(ROOT, "lib/teaching-methods.ts"), "utf8")

describe("idioma — espelha o aluno", () => {
  it("não fixa mais português brasileiro como idioma da resposta", () => {
    // A regra antiga era: "Responda sempre em português brasileiro".
    expect(chatRoute).not.toMatch(/Responda sempre em portugu(ê|e)s brasileiro/i)
  })

  it("manda espelhar o idioma da mensagem atual do aluno", () => {
    expect(chatRoute).toMatch(/ESPELHE O ALUNO/i)
    expect(chatRoute).toMatch(/idioma predominante da mensagem/i)
  })

  it("cobre os três idiomas do critério de aceite", () => {
    expect(chatRoute).toMatch(/portugu(ê|e)s\*\*/i)
    expect(chatRoute).toMatch(/ingl(ê|e)s\*\*/i)
    expect(chatRoute).toMatch(/espanhol\*\*/i)
  })

  it("mensagem curta usa o contexto recente, não a palavra isolada", () => {
    expect(chatRoute).toMatch(/curta ou amb(í|i)gua/i)
    expect(chatRoute).toMatch(/mensagens recentes/i)
  })

  it("o idioma do MATERIAL não decide o idioma da resposta", () => {
    expect(chatRoute).toMatch(/idioma do MATERIAL n(ã|a)o decide/i)
    expect(chatRoute).toMatch(/PDF em ingl(ê|e)s[\s\S]*pergunta em portugu(ê|e)s/i)
  })

  it("acompanha troca de idioma no meio da conversa, sem pedir confirmação", () => {
    expect(chatRoute).toMatch(/trocar de idioma/i)
    expect(chatRoute).toMatch(/sem\s+pedir confirma(ç|c)(ã|a)o/i)
  })

  it("a resposta inteira segue o idioma, não só a primeira frase", () => {
    expect(chatRoute).toMatch(/n(ã|a)o s(ó|o) a primeira frase/i)
  })
})

describe("material anexado", () => {
  it("é fonte principal de escopo", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/fonte principal de escopo/i)
  })

  it("não pede material mais de uma vez nem trava esperando anexo", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/n(ã|a)o pe(ç|c)a material mais de uma vez/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/N(ã|a)o trave o m(é|e)todo[\s\S]*esperando anexo/i)
  })
})

describe("grade_level e data", () => {
  it("proíbe pedir a série — ela já vem do perfil", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/N(Ã|A)O pe(ç|c)a a s(é|e)rie do aluno/i)
  })

  it("não exige data da prova", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/N(Ã|A)O exija data/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/Data (é|e) opcional/i)
  })

  it("não re-pergunta o objetivo já declarado", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/N(Ã|A)O pergunte de novo/i)
  })
})

describe("escopo do objetivo", () => {
  it("proíbe generalizar pra disciplina", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/N(Ã|A)O GENERALIZE/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/n(ã|a)o "Matem(á|a)tica"/i)
  })

  it("dá o contra-exemplo concreto do teste real", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/equa(ç|c)(ã|a)o do 2(º|o) grau/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/trigonometria/i)
  })

  it("pré-requisito só com erro que o justifique", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/ERRO do aluno mostrar/i)
  })
})

describe("simulado é etapa do método, não modo", () => {
  it("a seção é verificação de prontidão", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/SIMULADO — VERIFICA(Ç|C)(Ã|A)O DE PRONTID(Ã|A)O/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/faz parte do m(é|e)todo/i)
  })

  it("falhar realimenta o ciclo em vez de reiniciar", () => {
    expect(TEACHING_METHODS_PROMPT).toMatch(/realimenta o ciclo/i)
    expect(TEACHING_METHODS_PROMPT).toMatch(/NUNCA responda s(ó|o) "voc(ê|e) tirou/i)
  })

  it("PROVA_MODE_PROMPT não existe mais", () => {
    // O nome ainda aparece nos COMENTÁRIOS que explicam por que foi
    // removido — isso é documentação, não uso. O que não pode voltar é o
    // export, o import e o push no systemParts.
    expect(methodsFile).not.toMatch(/export const PROVA_MODE_PROMPT/)
    expect(chatRoute).not.toMatch(/^import[^\n]*PROVA_MODE_PROMPT/m)
    expect(chatRoute).not.toMatch(/systemParts\.push\(PROVA_MODE_PROMPT/)
  })

  it("o modo 'prova' saiu do ChatMode", () => {
    expect(chatRoute).toMatch(/type ChatMode = "fast" \| "atenis"/)
    expect(chatRoute).not.toMatch(/mode === "prova"/)
  })
})

describe("a fase pedagógica é injetada no prompt", () => {
  it("a rota deriva a fase e injeta a instrução", () => {
    expect(chatRoute).toMatch(/derivePhase\(/)
    expect(chatRoute).toMatch(/phaseInstructionPrompt\(/)
  })

  it("a fase sai de evidência real, não de escolha do modelo", () => {
    expect(chatRoute).toMatch(/topic_mastery/)
    expect(chatRoute).toMatch(/readinessForObjective/)
  })
})
