// A guarda contra DEFINIÇÃO dentro da própria pergunta diagnóstica.
//
// O schema fecha a porta óbvia (não há campo `explanation`), mas a pergunta
// é texto livre e o modelo escrevia a definição dentro dela — medido no caso
// real. Este teste trava os dois lados: o que tem de ser pego e o que NÃO
// pode ser pego, porque um falso positivo joga uma pergunta boa no lixo.
import { describe, it, expect } from "vitest"
import { containsDefinition } from "@/lib/adaptive/diagnostic"

describe("containsDefinition — pega definição entregue de graça", () => {
  const vazamentos = [
    "Como a hipérbole, que é um exagero intencional, pode afetar a interpretação de um texto?",
    "A personificação é a atribuição de ações humanas a seres inanimados. Identifique-a no trecho.",
    "**Definição:** Metáfora é comparação implícita. Agora identifique:",
    "Metonímia significa uma substituição de termos. Onde ela aparece?",
    "A metáfora consiste em comparar sem conectivo, ou seja, de forma implícita. Qual aparece aqui?",
  ]
  for (const q of vazamentos) {
    it(`pega: ${q.slice(0, 48)}…`, () => {
      expect(containsDefinition(q)).toBe(true)
    })
  }
})

describe("containsDefinition — não estraga pergunta legítima", () => {
  // "é utilizada" / "é usada" são particípio: pergunta, não definição.
  const legitimas = [
    "Como a personificação é utilizada para dar vida a elementos da natureza?",
    "No trecho 'A tarde inteira o vento reclamou da janela', que figura de linguagem é usada e por quê?",
    "Que figura de linguagem aparece em 'Chorei um oceano' e como você justifica?",
    "O que é uma figura de linguagem, na sua visão?",
    "Qual figura de linguagem está presente e como ela afeta a leitura do texto?",
    "Identifique a figura de linguagem no trecho destacado e explique o mecanismo.",
  ]
  for (const q of legitimas) {
    it(`deixa passar: ${q.slice(0, 48)}…`, () => {
      expect(containsDefinition(q)).toBe(false)
    })
  }
})
