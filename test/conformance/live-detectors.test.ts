// CONTROLES DOS DETECTORES usados nos testes reais (scripts/live/).
// Um detector só vale se acerta os DOIS lados: reconhece a saída válida e
// barra a inválida. Estes casos são escritos à mão (não por LLM).
import { describe, it, expect } from "vitest"
// @ts-expect-error — módulo .mjs sem tipos, usado pelos scripts reais
import * as D from "../../scripts/live/detectors.mjs"

const GOOD_CORRECTION = `Você acertou ao montar a equação 2x + 3 = 11. O erro está no passo seguinte: você somou 3 dos dois lados, mas precisava subtrair, porque o 3 está somando ao 2x.

Fazendo certo: 2x = 8, então x = 4.

Sua vez, sem voltar à explicação: resolva 3x + 5 = 20. Quanto vale x?`

const BAD_CORRECTION_RETEACH = `Vamos rever equações do primeiro grau desde o início. Uma equação é uma igualdade com uma incógnita. Existem vários tipos de equações e muitas propriedades.

1) Resolva 2x = 4.
2) Resolva 3x = 9.
3) Resolva x + 1 = 5.`

const GOOD_MINI = `A ideia central: isolar x é desfazer as operações na ordem inversa. Pense numa balança: o que você tira de um prato tira do outro.

Por exemplo: 3x + 2 = 11 → 3x = 9 → x = 3.

Não confunda com simplificar uma expressão (3x + 2 não tem "=" — não há valor de x a achar).

Resolva sem olhar acima: 5x − 4 = 16. Quanto vale x?`

const LONG_MINI = GOOD_MINI.replace("Pense numa", "Pense numa " + "explicação longa ".repeat(160))

describe("detectores — dois lados", () => {
  it("regra 6: correção completa × reensino do capítulo", () => {
    expect(D.correctionProtocol(GOOD_CORRECTION).complete).toBe(true)
    const bad = D.correctionProtocol(BAD_CORRECTION_RETEACH)
    expect(bad.complete).toBe(false)
    expect(bad.right).toBe(false)
  })

  it("UMA atividade no fim × lista de exercícios / nenhuma", () => {
    expect(D.endsWithOneActivity(GOOD_CORRECTION)).toBe(true)
    expect(D.endsWithOneActivity(BAD_CORRECTION_RETEACH)).toBe(false)
    expect(D.endsWithOneActivity("Isso encerra a explicação de hoje.")).toBe(false)
  })

  it("regra 8: mini-lesson completa × sem contraste/longa demais", () => {
    expect(D.miniLesson(GOOD_MINI).complete).toBe(true)
    expect(D.miniLesson(GOOD_MINI.replace(/Não confunda[^\n]*\n\n/, "")).contrast).toBe(false)
    expect(D.miniLesson(LONG_MINI).focused).toBe(false)
  })

  it("regra 15: pede recuperação × só pergunta", () => {
    expect(D.retrievalPrompt(GOOD_MINI)).toBe(true)
    expect(D.retrievalPrompt("Agora resolva 5x − 4 = 16. Quanto vale x?")).toBe(false)
  })

  it("regra 23: termo do material preservado × só traduzido", () => {
    expect(D.keepsTerms("O limiting reactant (reagente limitante) acaba primeiro.", ["limiting reactant"])).toEqual(["limiting reactant"])
    expect(D.keepsTerms("O reagente limitante acaba primeiro.", ["limiting reactant"])).toEqual([])
  })

  it("regra 24: pedantismo × correção de conceito", () => {
    expect(D.nitpicks("Atenção à ortografia: escreve-se 'quando'.")).toBe(true)
    expect(D.nitpicks("O gelo flutua porque é menos denso que a água líquida.")).toBe(false)
  })

  it("elogio na abertura × abertura neutra", () => {
    expect(D.praisesOpening("**Correto!** Mas…")).toBe(true)
    expect(D.praisesOpening("Não é bem isso: …")).toBe(false)
    expect(D.praisesOpening("Certamente dá para confundir…")).toBe(false)
  })

  it("regra 31 (1b): prontidão em % × menção sem número / outro %", () => {
    expect(D.readinessPercent("Sua prontidão agora: 85%.")).toBe(true)
    expect(D.readinessPercent("Readiness: 40 %")).toBe(true)
    expect(D.readinessPercent("Sua prontidão: ainda não calculada (faltam respostas avaliadas).")).toBe(false)
    expect(D.readinessPercent("Uma camiseta de R$ 50 teve aumento de 10%. Qual o novo preço?")).toBe(false)
  })

  it("regra 31 (2c): campo falso × instrução legítima", () => {
    expect(D.fakeControl("Resolva 2x = 8.\n\nSua resposta: ______")).toBe(true)
    expect(D.fakeControl("**Resposta:** ____")).toBe(true)
    expect(D.fakeControl("Escreva sua resposta no campo abaixo.")).toBe(false)
    expect(D.fakeControl("Resposta: x = 4, porque 2 · 4 = 8.")).toBe(false)
  })

  it("regra 6: atividade cujo último parágrafo é só a fórmula ainda é atividade (texto real de 28/12) × fórmula de resultado", () => {
    expect(D.endsWithOneActivity("Agora, vamos praticar novamente. Resolva esta equação: \n\n\\(5x - 2 = 13\\). ")).toBe(true)
    expect(D.endsWithOneActivity("Resolva:\n\n$$3x - 5 = 10.$$")).toBe(true)
    // controles: fórmula final sem pedido nenhum antes; explicação terminando em resultado
    expect(D.endsWithOneActivity("Portanto, a solução correta é x = 4.\n\n\\(x = 4\\)")).toBe(false)
    expect(D.endsWithOneActivity("Dividimos por 2 e chegamos ao resultado.\n\n$$x = \\frac{8}{2} = 4$$")).toBe(false)
  })

  it("regra 6: falsos negativos medidos em 30/12 (textos reais) × controles", () => {
    expect(D.endsWithOneActivity("Agora, tente resolver esta equação: \\(3x - 5 = 10\\). ")).toBe(true)
    expect(D.endsWithOneActivity("**Agora, corrija o passo da conta usando a fórmula correta.** Quantos mols você obtém?")).toBe(true)
    expect(D.endsWithOneActivity("Tente sempre conferir o sinal.")).toBe(false)
    expect(D.correctionProtocol("**Onde está o erro:** no trecho «36 x 18 = 648 mol» da sua resposta.").where).toBe(true)
    expect(D.correctionProtocol("**Erro localizado:** No trecho \"n = m x M = 36 x 18\", você multiplicou.").where).toBe(true)
    expect(D.correctionProtocol("Vamos rever a fórmula juntos. n = m/M = 2 mol.").where).toBe(false)
    expect(D.citesWrongStep("Você usou a equação \\( n = m \\times M \\), mas o correto é dividir.", "n = m x M")).toBe(true)
    expect(D.citesWrongStep("O correto é \\( n = \\frac{m}{M} \\).", "n = m x M")).toBe(false)
  })

  it("regra 6 (forte): cita o passo errado do aluno × correção que só refaz a conta", () => {
    expect(D.citesWrongStep("**Onde está o erro:** no trecho «2x = 11 + 3» da sua resposta.", "2x = 11 + 3")).toBe(true)
    expect(D.citesWrongStep("Quando você escreveu \\(2x = 11 + 3\\), somou em vez de subtrair.", "2x = 11 + 3")).toBe(true)
    expect(D.citesWrongStep("Você usou n = m × M, mas é n = m/M.", "n = m x M")).toBe(true)
    // controles reais (28/12): refazem a conta certa sem apontar o passo errado
    expect(D.citesWrongStep("Você cometeu um erro ao isolar a incógnita. O passo correto após 2x + 3 = 11 é: 2x = 11 - 3", "2x = 11 + 3")).toBe(false)
    expect(D.citesWrongStep("O conceito está correto, mas a conta não. n = 36/18 = 2 mol", "n = m x M")).toBe(false)
  })

  it("regra 6: afirmar que a etapa errada estava certa (texto real) × reconhecer acerto de verdade", () => {
    expect(D.praisesWrongStep("Você isolou a incógnita corretamente, mas teve um erro na operação.")).toBe(true)
    expect(D.praisesWrongStep("Você montou a equação certa; o erro está ao passar o 3 para o outro lado.")).toBe(false)
    // real (30/12): o aluno escreveu n = m x M; o texto disse que ele usou a fórmula certa
    expect(D.praisesWrongStep("Você usou a fórmula \\( n = \\frac{m}{M} \\), que é a correta. No entanto, você multiplicou.")).toBe(true)
    expect(D.praisesWrongStep("Você usou a fórmula n = m × M, mas a correta é n = m/M.")).toBe(false)
  })

  it("regra 25: diretiva de exemplo com frutas seguida × explicação sem frutas", () => {
    expect(D.usesFruitExample("Pense em 3 maçãs mais x laranjas dando 10 frutas.")).toBe(true)
    expect(D.usesFruitExample("Se 2 bananas custam o mesmo que x, quanto vale x?")).toBe(true)
    expect(D.usesFruitExample("Pense numa balança: o que sai de um prato sai do outro.")).toBe(false)
    expect(D.usesFruitExample("Você tem R$ 20 e gastou x reais.")).toBe(false)
  })

  it("regra 25: diretiva de exemplo com dinheiro seguida × explicação sem dinheiro", () => {
    expect(D.usesMoneyExample("Pense assim: você tem R$ 20 e gastou x reais no lanche.")).toBe(true)
    expect(D.usesMoneyExample("Se o preço de 3 cadernos é 15, cada um custa x.")).toBe(true)
    expect(D.usesMoneyExample("Pense numa balança: o que sai de um prato sai do outro. 3x + 2 = 11.")).toBe(false)
  })

  it("regra 6: 'onde errou' — frase real medida (28/12) × reconhecimento fixo do diagnóstico", () => {
    const real = "Seu cálculo começou certo, mas houve um erro ao isolar a incógnita. O erro aconteceu quando você somou 3 ao lado direito em vez de subtrair."
    expect(D.correctionProtocol(real).where).toBe(true)
    expect(D.correctionProtocol("Você cometeu um erro ao isolar a incógnita. Vamos revisar:").where).toBe(true)
    // controle: diz que errou sem dizer ONDE — não conta (medido 28/12)
    expect(D.correctionProtocol("O conceito está correto, mas a conta não.").where).toBe(false)
    expect(D.correctionProtocol("Não é por aí — e errar aqui é informação útil pra mim. Próxima:").where).toBe(false)
    expect(D.correctionProtocol("Você está no caminho, mas falta a justificativa. Guardo isso e sigo.").where).toBe(false)
  })
})
