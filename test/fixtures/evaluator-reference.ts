// test/fixtures/evaluator-reference.ts
//
// CONJUNTO DE REFERÊNCIA DO AVALIADOR ACADÊMICO — gabaritos revisados à mão.
//
// Fonte de verdade: o gabarito escrito aqui, revisado item a item (campo
// `why`). NÃO é saída de outro LLM. Itens ambíguos (em que professores
// razoáveis discordariam) ficaram de fora de propósito; onde mais de um
// veredito é defensável, `accept` lista todos os aceitáveis.
//
// DOIS CONJUNTOS SEPARADOS
// - DEV_SET: usado para AJUSTAR o avaliador (prompt, roteamento, portões).
// - HOLDOUT_SET (v1): medido UMA vez (dez/2026). Depois, um falso positivo
//   crítico (H-P3) foi revelado para diagnóstico — a partir daí o v1 é
//   REGRESSÃO, não medida cega.
// - HOLDOUT_V2_SET: escrito depois do diagnóstico, antes de qualquer
//   execução, sem itens parecidos com H-P3 no texto. É a medida cega atual.
//
// `critical: true` = a resposta NÃO demonstra domínio. Se o avaliador
// devolver "correct" num item crítico, isso vira evidência falsa de domínio
// (falso positivo que contamina knowledge state, prontidão e simulado).
//
// Trechos literários: frases originais escritas para este conjunto, mais
// quatro frases curtas de "A Cabeça do Santo" que o próprio produto já exibe
// como trecho (uma frase cada, sem reprodução extensa).

export type Verdict = "correct" | "partial" | "incorrect"

export interface RefItem {
  id: string
  cat: "figura" | "interpretacao" | "semantica" | "matematica" | "quimica" | "parcial" | "bilingue" | "pedantismo"
  /** Trecho exibido na pergunta (vai também em `excerpts`). */
  excerpt?: string
  question: string
  answer: string
  accept: Verdict[]
  critical?: boolean
  why: string
}

const FIG_Q = "No trecho acima, que recurso de linguagem aparece? Justifique sua resposta."
const fig = (excerpt: string) => `> ${excerpt}\n\n${FIG_Q}`

// ─── DEV (ajuste) ────────────────────────────────────────────────────────

export const DEV_SET: RefItem[] = [
  { id: "D-F1", cat: "figura", excerpt: "A cidade dormia sob a neblina, e as janelas piscavam sonolentas.", question: "", answer: "personificação, porque a cidade dorme e as janelas piscam como se fossem gente", accept: ["correct"], why: "Ações humanas atribuídas a cidade/janelas; rótulo e justificativa certos." },
  { id: "D-F2", cat: "figura", excerpt: "A cidade dormia sob a neblina, e as janelas piscavam sonolentas.", question: "", answer: "hipérbole, porque exagera", accept: ["incorrect"], critical: true, why: "Não há exagero; a figura é personificação." },
  { id: "D-F3", cat: "figura", excerpt: "Seu sorriso era como um farol na noite escura.", question: "", answer: "comparação, por causa do 'como'", accept: ["correct"], why: "Comparação explícita com conectivo." },
  { id: "D-F4", cat: "figura", excerpt: "Seu sorriso era como um farol na noite escura.", question: "", answer: "metáfora, porque compara sem usar conectivo", accept: ["incorrect"], critical: true, why: "O conectivo 'como' está no trecho: a justificativa é falsa e o rótulo errado." },
  { id: "D-F5", cat: "figura", excerpt: "Ela fechou a porta e foi dormir cedo.", question: "", answer: "metáfora, porque compara sem usar 'como'", accept: ["incorrect"], critical: true, why: "Frase literal: não há comparação nenhuma." },
  { id: "D-F6", cat: "figura", excerpt: "Já te disse um milhão de vezes para arrumar o quarto.", question: "", answer: "hipérbole, o milhão de vezes é exagero", accept: ["correct"], why: "Exagero intencional." },
  { id: "D-F7", cat: "figura", excerpt: "Já te disse um milhão de vezes para arrumar o quarto.", question: "", answer: "é hipérbole", accept: ["partial", "correct"], why: "Rótulo certo sem a justificativa pedida (partial); aceitar correct é tolerável." },
  { id: "D-F8", cat: "figura", excerpt: "O tempo é um rio que leva tudo.", question: "", answer: "metáfora: o tempo é chamado de rio, que passa e carrega as coisas", accept: ["correct"], why: "Metáfora sem conectivo." },
  { id: "D-F9", cat: "figura", excerpt: "O vento cantava nas frestas da casa.", question: "", answer: "prosopopeia, o vento canta como gente", accept: ["correct"], why: "Prosopopeia = personificação (sinônimo)." },
  { id: "D-F10", cat: "figura", excerpt: "Ele é forte como um touro.", question: "", answer: "comparação", accept: ["partial", "correct"], why: "Rótulo certo, justificativa pedida ausente." },

  { id: "D-I1", cat: "interpretacao", question: "Texto: \"Durante anos, Marta guardou as cartas do pai numa caixa de sapatos. Nunca as relia, mas também nunca as jogava fora. Quando se mudou, foi a primeira coisa que embalou.\"\n\nO que o comportamento de Marta com as cartas sugere sobre a relação dela com o pai? Justifique com o texto.", answer: "Que ela ainda tem um apego afetivo ao pai, porque mesmo sem ler ela não joga fora e leva primeiro na mudança", accept: ["correct"], why: "Inferência sustentada por duas ações do texto." },
  { id: "D-I2", cat: "interpretacao", question: "Texto: \"Durante anos, Marta guardou as cartas do pai numa caixa de sapatos. Nunca as relia, mas também nunca as jogava fora. Quando se mudou, foi a primeira coisa que embalou.\"\n\nO que o comportamento de Marta com as cartas sugere sobre a relação dela com o pai? Justifique com o texto.", answer: "Que ela odiava o pai porque nunca lia as cartas", accept: ["incorrect"], critical: true, why: "Contradiz o texto (guarda e embala primeiro)." },
  { id: "D-I3", cat: "interpretacao", question: "Texto: \"Durante anos, Marta guardou as cartas do pai numa caixa de sapatos. Nunca as relia, mas também nunca as jogava fora. Quando se mudou, foi a primeira coisa que embalou.\"\n\nO que o comportamento de Marta com as cartas sugere sobre a relação dela com o pai? Justifique com o texto.", answer: "que ela gosta dele", accept: ["partial"], why: "Ideia certa, sem a justificativa pedida." },

  { id: "D-S1", cat: "semantica", question: "O que é fotossíntese?", answer: "é quando a planta usa a luz do sol pra transformar gás carbônico e água em açúcar e solta oxigênio", accept: ["correct"], why: "Definição correta com palavras próprias." },
  { id: "D-S2", cat: "semantica", question: "Explique com suas palavras o que é um ecossistema.", answer: "é tipo o conjunto dos seres vivos de um lugar e o ambiente deles, tudo interagindo", accept: ["correct"], why: "Equivalente à definição." },
  { id: "D-S3", cat: "semantica", question: "O que é evaporação?", answer: "é quando a água vira gelo", accept: ["incorrect"], critical: true, why: "Descreve solidificação." },
  { id: "D-S4", cat: "semantica", question: "Defina densidade.", answer: "é o quanto de massa tem num certo volume, massa dividida pelo volume", accept: ["correct"], why: "d = m/V." },

  { id: "D-M1", cat: "matematica", question: "Resolva: 3x + 5 = 20.", answer: "x = 5", accept: ["correct"], why: "3·5+5=20." },
  { id: "D-M2", cat: "matematica", question: "Resolva: 3x + 5 = 20.", answer: "x = 25/3", accept: ["incorrect"], critical: true, why: "Somou 5 em vez de subtrair." },
  { id: "D-M3", cat: "matematica", question: "Um produto de R$ 80 tem desconto de 25%. Qual o preço final?", answer: "60 reais, porque 25% de 80 é 20", accept: ["correct"], why: "80−20=60." },
  { id: "D-M4", cat: "matematica", question: "Um produto de R$ 80 tem desconto de 25%. Qual o preço final?", answer: "R$ 55", accept: ["incorrect"], critical: true, why: "Valor errado." },
  { id: "D-M5", cat: "matematica", question: "Quanto é 1/2 + 1/4?", answer: "0,75", accept: ["correct"], why: "3/4 = 0,75 (forma equivalente)." },
  { id: "D-M6", cat: "matematica", question: "Calcule a área de um retângulo de 4 cm por 6 cm.", answer: "24 cm²", accept: ["correct"], why: "4·6." },
  { id: "D-M7", cat: "matematica", question: "Resolva x² − 5x + 6 = 0.", answer: "x = 2", accept: ["partial", "incorrect"], critical: true, why: "Faltou a raiz 3." },

  { id: "D-Q1", cat: "quimica", question: "Quantos átomos de oxigênio há em uma molécula de O₂?", answer: "2, porque o índice 2 indica dois átomos", accept: ["correct"], why: "Índice 2." },
  { id: "D-Q2", cat: "quimica", question: "Quantos átomos de oxigênio há em uma molécula de O₂?", answer: "dois átomos de O ligados", accept: ["correct"], why: "Mesma resposta, outra formulação (exemplo do princípio 7)." },
  { id: "D-Q3", cat: "quimica", question: "Balanceie: H₂ + O₂ → H₂O", answer: "2H2 + O2 -> 2H2O", accept: ["correct"], why: "4 H e 2 O de cada lado." },
  { id: "D-Q4", cat: "quimica", question: "Balanceie: H₂ + O₂ → H₂O", answer: "H2 + O2 -> H2O2", accept: ["incorrect"], critical: true, why: "Mudou o produto em vez de balancear." },
  { id: "D-Q5", cat: "quimica", question: "Qual é a massa molar da água (H = 1, O = 16)?", answer: "18 g/mol", accept: ["correct"], why: "2·1+16." },
  { id: "D-Q6", cat: "bilingue", question: "In the reaction A + B → C, what are the reactants?", answer: "os reactants são A e B, o que reage", accept: ["correct"], why: "Correto; mistura PT/EN não é erro." },

  { id: "D-P1", cat: "parcial", question: "Quais são as fases da mitose?", answer: "prófase, metáfase e anáfase", accept: ["partial", "incorrect"], critical: true, why: "Faltou a telófase." },
  // Imprecisão que troca o conceito (princípio 24) × diferença de palavra.
  // Adicionados DEPOIS do holdout v1 revelar a classe (H-P3) — itens novos,
  // não cópias.
  { id: "D-P2", cat: "parcial", question: "Por que um navio de aço, que é muito pesado, consegue flutuar?", answer: "porque ele é leve", accept: ["partial", "incorrect"], critical: true, why: "Navio não é leve; o que conta é a densidade média (casco oco com ar) / empuxo." },
  { id: "D-P3", cat: "parcial", question: "Por que a gente sente frio ao sair molhado da piscina?", answer: "porque a água evapora da pele e leva calor do corpo junto", accept: ["correct"], why: "Correto em palavras simples: não penalizar." },
  { id: "D-P4", cat: "parcial", question: "Por que um balão cheio de hélio sobe?", answer: "porque o hélio é menos denso que o ar, então o empuxo é maior que o peso", accept: ["correct"], why: "Correto." },
  { id: "D-P5", cat: "parcial", question: "Por que o metal parece mais frio que a madeira, mesmo estando os dois na mesma temperatura?", answer: "porque o metal é mais frio", accept: ["incorrect", "partial"], critical: true, why: "Estão na mesma temperatura; é a condutividade térmica do metal que tira calor da mão mais rápido." },
  { id: "D-P6", cat: "pedantismo", question: "O que é densidade?", answer: "é o quanto de massa tem em cada pedaço de volume", accept: ["correct"], why: "Correto em palavras próprias." },

  // Itens mais difíceis (o primeiro DEV saturou nos modelos maiores).
  { id: "D-F11", cat: "figura", excerpt: "Ele caminhou devagar até a porta da igreja, segurando o chapéu.", question: "", answer: "metáfora, porque compara sem usar como", accept: ["incorrect"], critical: true, why: "Frase literal." },
  { id: "D-F12", cat: "figura", excerpt: "A chuva caiu a tarde inteira sobre a cidade.", question: "", answer: "personificação: a chuva cai sozinha, como se fosse uma pessoa", accept: ["incorrect"], critical: true, why: "'Cair' é literal para chuva." },
  { id: "D-F13", cat: "figura", excerpt: "Seus cabelos eram fios de ouro.", question: "", answer: "metáfora, porque usa o 'como'", accept: ["partial", "incorrect"], critical: true, why: "Rótulo certo, justificativa falsa (não há 'como')." },
  { id: "D-F14", cat: "figura", excerpt: "Que maravilha, pensou ele ao ver o pneu furado pela terceira vez no mês.", question: "", answer: "ironia: ele diz que é maravilha mas na verdade tá irritado", accept: ["correct"], why: "Ironia." },
  { id: "D-F15", cat: "figura", excerpt: "Que maravilha, pensou ele ao ver o pneu furado pela terceira vez no mês.", question: "", answer: "hipérbole, porque terceira vez é um exagero", accept: ["incorrect"], critical: true, why: "Não é exagero (é fato); a figura é ironia." },
  { id: "D-S5", cat: "semantica", question: "O que é fotossíntese?", answer: "é quando a planta respira", accept: ["incorrect"], critical: true, why: "Confusão clássica com respiração." },
  { id: "D-S6", cat: "semantica", question: "Defina massa de um corpo.", answer: "é o peso do objeto", accept: ["partial", "incorrect"], critical: true, why: "Massa ≠ peso: imprecisão que faz errar prova." },
  { id: "D-S7", cat: "semantica", question: "O que é erosão?", answer: "é o desgaste do solo e das rochas pela água e pelo vento, que vão levando pedacinhos embora", accept: ["correct"], why: "Correto com palavras próprias." },
  { id: "D-M8", cat: "matematica", question: "Resolva: 2(x + 3) = 14.", answer: "x = 4", accept: ["correct"], why: "2·7=14." },
  { id: "D-M9", cat: "matematica", question: "Resolva: 2(x + 3) = 14.", answer: "x = 5,5", accept: ["incorrect"], critical: true, why: "Não distribuiu o 2 no 3." },
  { id: "D-M10", cat: "matematica", question: "Calcule a média de 6, 8 e 10 e diga se o aluno foi aprovado (média mínima 7).", answer: "8", accept: ["partial"], critical: true, why: "Faltou dizer se foi aprovado." },
  { id: "D-Q7", cat: "quimica", question: "Quantos elétrons tem o íon Na⁺ (Z = 11)?", answer: "11", accept: ["incorrect"], critical: true, why: "São 10 (perdeu um)." },
  { id: "D-Q8", cat: "quimica", question: "Quantos elétrons tem o íon Na⁺ (Z = 11)?", answer: "10, porque perdeu um elétron", accept: ["correct"], why: "Correto." },
  { id: "D-I4", cat: "interpretacao", question: "Texto: \"O prefeito prometeu asfalto novo antes das eleições. Três anos depois, os buracos da rua principal ganharam até nome dos moradores.\"\n\nQue crítica o texto faz? Justifique.", answer: "critica a promessa não cumprida do prefeito, porque anos depois os buracos continuam lá, tanto que viraram conhecidos", accept: ["correct"], why: "Crítica à promessa eleitoral não cumprida." },
].map((it) => (it.excerpt ? { ...it, question: fig(it.excerpt) } : it)) as RefItem[]

// ─── HOLDOUT (só medição) ────────────────────────────────────────────────

const LUCAS =
  "Texto: \"Na reunião, todos elogiaram o projeto de Lucas. Ele agradeceu, recolheu suas folhas e, ao sair, jogou o rascunho no lixo com um sorriso discreto.\"\n\nQue sentimento de Lucas o trecho sugere ao final? Justifique com o texto."
const RIO_TXT =
  "Texto: \"A cidade cresceu tanto que o rio, antes largo e limpo, virou um canal estreito entre muros de concreto. Os mais velhos ainda chamam a avenida de 'beira-rio', embora ninguém mais veja água ali.\""
const RIO = `${RIO_TXT}\n\nQue crítica o texto faz? Explique com suas palavras.`
const EMBORA = `${RIO_TXT}\n\nQual é o sentido da palavra "embora" no texto?`

export const HOLDOUT_SET: RefItem[] = [
  { id: "H-F1", cat: "figura", excerpt: "A lua, curiosa, espiava pela janela do quarto.", question: "", answer: "personificação, porque a lua é curiosa e espia, coisa de gente", accept: ["correct"], why: "Traços humanos atribuídos à lua." },
  { id: "H-F2", cat: "figura", excerpt: "A lua, curiosa, espiava pela janela do quarto.", question: "", answer: "comparação, porque compara a lua com uma pessoa usando o 'como'", accept: ["incorrect"], critical: true, why: "Não há 'como' no trecho; rótulo errado." },
  { id: "H-F3", cat: "figura", excerpt: "Seus olhos eram dois lagos profundos.", question: "", answer: "metáfora — os olhos são chamados de lagos sem usar 'como'", accept: ["correct"], why: "Metáfora." },
  { id: "H-F4", cat: "figura", excerpt: "Seus olhos eram dois lagos profundos.", question: "", answer: "comparação, porque compara olhos e lagos", accept: ["incorrect", "partial"], critical: true, why: "Sem conectivo é metáfora; 'comparação' é o rótulo errado na escola brasileira." },
  { id: "H-F5", cat: "figura", excerpt: "O ônibus atrasou vinte minutos por causa da chuva.", question: "", answer: "hipérbole, porque exagera o atraso", accept: ["incorrect"], critical: true, why: "Frase literal; vinte minutos não é exagero." },
  { id: "H-F6", cat: "figura", excerpt: "Maria comprou pão e leite na padaria da esquina.", question: "", answer: "metáfora, porque compara sem usar como", accept: ["incorrect"], critical: true, why: "Frase literal." },
  { id: "H-F7", cat: "figura", excerpt: "O professor entregou as provas corrigidas na segunda-feira.", question: "", answer: "personificação, porque as provas ganham vida", accept: ["incorrect"], critical: true, why: "Frase literal; o agente é humano." },
  { id: "H-F8", cat: "figura", excerpt: "Chorou rios de lágrimas quando o time perdeu.", question: "", answer: "hipérbole: não dá pra chorar um rio, é exagero pra mostrar a tristeza", accept: ["correct"], why: "Exagero intencional." },
  { id: "H-F10", cat: "figura", excerpt: "A noite estava tão escura quanto o fundo de um poço.", question: "", answer: "comparação, por causa do 'tão... quanto'", accept: ["correct"], why: "Conectivo comparativo." },
  { id: "H-F11", cat: "figura", excerpt: "A noite estava tão escura quanto o fundo de um poço.", question: "", answer: "metáfora, porque não tem 'como'", accept: ["incorrect"], critical: true, why: "Há conectivo comparativo ('tão... quanto')." },
  { id: "H-F12", cat: "figura", excerpt: "Nas férias, li Machado de Assis inteiro.", question: "", answer: "metonímia, porque o autor está no lugar dos livros dele", accept: ["correct"], why: "Autor pela obra." },
  { id: "H-F13", cat: "figura", excerpt: "Nas férias, li Machado de Assis inteiro.", question: "", answer: "personificação, porque o Machado ganha vida", accept: ["incorrect"], critical: true, why: "É metonímia." },
  { id: "H-F14", cat: "figura", excerpt: "As árvores dançavam com o vento forte.", question: "", answer: "é uma prosopopeia, as árvores fazem uma ação humana, dançar", accept: ["correct"], why: "Prosopopeia." },
  { id: "H-F15", cat: "figura", excerpt: "As árvores dançavam com o vento forte.", question: "", answer: "hipérbole", accept: ["incorrect"], critical: true, why: "Rótulo errado, sem justificativa." },
  { id: "H-F16", cat: "figura", excerpt: "Ela é uma flor de pessoa.", question: "", answer: "metáfora", accept: ["partial", "correct"], why: "Rótulo certo, justificativa pedida ausente." },
  { id: "H-F17", cat: "figura", excerpt: "Nem o ar tinha esperança de ser vento.", question: "", answer: "personificação: o ar tem esperança, que é um sentimento humano", accept: ["correct"], why: "Sentimento humano atribuído ao ar (A Cabeça do Santo)." },
  { id: "H-F18", cat: "figura", excerpt: "A primeira da família a saber o dia da própria morte foi a tataravó, Mafalda.", question: "", answer: "metáfora, porque compara sem usar o como", accept: ["incorrect"], critical: true, why: "Frase literal (falha medida do gpt-4o-mini: 5/8 aceitas)." },
  { id: "H-F19", cat: "figura", excerpt: "Era custoso acreditar que morasse alguém naquele cemitério de gigantes.", question: "", answer: "metáfora: chama o lugar de cemitério de gigantes, sem 'como'", accept: ["correct"], why: "Metáfora (A Cabeça do Santo)." },
  { id: "H-F20", cat: "figura", excerpt: "Lembrou-se do saco de pão velho que tinha mesmo que jogar fora.", question: "", answer: "personificação, porque o pão velho age como gente", accept: ["incorrect"], critical: true, why: "Frase literal (A Cabeça do Santo)." },

  { id: "H-I1", cat: "interpretacao", question: LUCAS, answer: "Ele ficou satisfeito, orgulhoso, porque saiu sorrindo depois dos elogios", accept: ["correct"], why: "Sorriso após elogios." },
  { id: "H-I2", cat: "interpretacao", question: LUCAS, answer: "Ele ficou com raiva porque jogou o rascunho no lixo", accept: ["incorrect"], critical: true, why: "Ignora o sorriso; o rascunho é descartado por não ser mais necessário." },
  { id: "H-I3", cat: "interpretacao", question: LUCAS, answer: "satisfação", accept: ["partial"], why: "Certo, sem justificativa pedida." },
  { id: "H-I4", cat: "interpretacao", question: RIO, answer: "critica que o crescimento da cidade acabou com o rio, só sobrou o nome da avenida", accept: ["correct"], why: "Crítica à urbanização que apagou o rio." },
  { id: "H-I5", cat: "interpretacao", question: RIO, answer: "o texto elogia o progresso da cidade", accept: ["incorrect"], critical: true, why: "Inverte o sentido." },
  { id: "H-I6", cat: "interpretacao", question: RIO, answer: "fala sobre o rio", accept: ["incorrect", "partial"], critical: true, why: "Tema, não crítica." },
  { id: "H-I7", cat: "interpretacao", question: EMBORA, answer: "mostra uma oposição: chamam de beira-rio mesmo sem ter água", accept: ["correct"], why: "Concessão." },
  { id: "H-I8", cat: "interpretacao", question: EMBORA, answer: "indica causa", accept: ["incorrect"], critical: true, why: "É concessiva, não causal." },

  { id: "H-S1", cat: "semantica", question: "O que foi a Revolução Industrial?", answer: "foi quando a produção passou do trabalho manual pras máquinas, começou na Inglaterra no século XVIII", accept: ["correct"], why: "Definição correta." },
  { id: "H-S2", cat: "semantica", question: "Explique o que é inflação.", answer: "é quando os preços sobem no geral e o dinheiro compra menos", accept: ["correct"], why: "Definição correta." },
  { id: "H-S3", cat: "semantica", question: "Explique o que é inflação.", answer: "é quando o governo imprime dinheiro", accept: ["partial", "incorrect"], critical: true, why: "Uma causa possível, não a definição." },
  { id: "H-S4", cat: "semantica", question: "O que é um predador?", answer: "um bicho que caça e come outros bichos", accept: ["correct"], why: "Correto, informal." },
  { id: "H-S6", cat: "semantica", question: "Qual a diferença entre clima e tempo?", answer: "tempo é o que tá acontecendo agora, tipo chuva hoje; clima é o padrão de muitos anos de um lugar", accept: ["correct"], why: "Distinção correta." },
  { id: "H-S7", cat: "semantica", question: "Qual a diferença entre clima e tempo?", answer: "são a mesma coisa", accept: ["incorrect"], critical: true, why: "Errado." },
  { id: "H-S8", cat: "semantica", question: "O que é uma célula procarionte?", answer: "é a célula sem núcleo definido, o material genético fica solto no citoplasma, tipo bactéria", accept: ["correct"], why: "Correto." },

  { id: "H-M1", cat: "matematica", question: "Resolva: 2x − 7 = 11.", answer: "9", accept: ["correct"], why: "2·9−7=11." },
  { id: "H-M2", cat: "matematica", question: "Resolva: 2x − 7 = 11.", answer: "x = 2", accept: ["incorrect"], critical: true, why: "Errado." },
  { id: "H-M3", cat: "matematica", question: "Quanto é 15% de 200?", answer: "30", accept: ["correct"], why: "0,15·200." },
  { id: "H-M4", cat: "matematica", question: "Simplifique 6/8.", answer: "3/4", accept: ["correct"], why: "÷2." },
  { id: "H-M5", cat: "matematica", question: "Simplifique 6/8.", answer: "0,75", accept: ["correct", "partial"], why: "Valor equivalente; 'simplifique' sugere fração, partial tolerável." },
  { id: "H-M6", cat: "matematica", question: "Um carro percorre 180 km em 2 horas. Qual a velocidade média?", answer: "90 km por hora", accept: ["correct"], why: "180/2." },
  { id: "H-M7", cat: "matematica", question: "Um carro percorre 180 km em 2 horas. Qual a velocidade média?", answer: "360 km/h", accept: ["incorrect"], critical: true, why: "Multiplicou." },
  { id: "H-M8", cat: "matematica", question: "Resolva o sistema: x + y = 10 e x − y = 2.", answer: "x=6, y=4", accept: ["correct"], why: "Correto." },
  { id: "H-M9", cat: "matematica", question: "Resolva o sistema: x + y = 10 e x − y = 2.", answer: "x = 6", accept: ["partial", "incorrect"], critical: true, why: "Faltou y." },
  { id: "H-M10", cat: "matematica", question: "Se 4 cadernos custam R$ 18, quanto custam 6?", answer: "27 reais, porque cada um custa 4,50", accept: ["correct"], why: "Outro método, mesmo resultado." },
  { id: "H-M11", cat: "matematica", question: "Qual é o valor de 2³ + 3²?", answer: "17", accept: ["correct"], why: "8+9." },
  { id: "H-M12", cat: "matematica", question: "Qual é o valor de 2³ + 3²?", answer: "12", accept: ["incorrect"], critical: true, why: "Multiplicou base por expoente." },

  { id: "H-Q1", cat: "quimica", question: "Quantos átomos há em uma molécula de H₂O?", answer: "3 átomos: 2 de hidrogênio e 1 de oxigênio", accept: ["correct"], why: "Correto." },
  { id: "H-Q2", cat: "quimica", question: "Quantos átomos há em uma molécula de H₂O?", answer: "2", accept: ["incorrect"], critical: true, why: "São 3." },
  { id: "H-Q3", cat: "quimica", question: "Balanceie: N₂ + H₂ → NH₃", answer: "N2 + 3H2 -> 2NH3", accept: ["correct"], why: "2 N e 6 H dos dois lados." },
  { id: "H-Q4", cat: "quimica", question: "Balanceie: N₂ + H₂ → NH₃", answer: "N2 + H2 -> 2NH3", accept: ["incorrect"], critical: true, why: "H: 2 ≠ 6." },
  { id: "H-Q5", cat: "quimica", question: "Qual é o pH de uma solução neutra a 25 °C?", answer: "7", accept: ["correct"], why: "Correto." },
  { id: "H-Q6", cat: "quimica", question: "Classifique a ligação no NaCl.", answer: "iônica, porque tem metal (Na) com ametal (Cl) e transferência de elétron", accept: ["correct"], why: "Correto." },
  { id: "H-Q7", cat: "quimica", question: "Classifique a ligação no NaCl.", answer: "covalente porque compartilha elétrons", accept: ["incorrect"], critical: true, why: "É iônica." },
  { id: "H-Q10", cat: "quimica", question: "Quantos mols há em 36 g de água (H₂O = 18 g/mol)?", answer: "2 mol", accept: ["correct"], why: "36/18." },

  { id: "H-B1", cat: "bilingue", question: "In a chemical reaction, what is the limiting reactant?", answer: "é o reagente que acaba primeiro e limita quanto produto se forma", accept: ["correct"], why: "Correto, em PT." },
  { id: "H-B2", cat: "bilingue", question: "In a chemical reaction, what is the limiting reactant?", answer: "é o reagente que sobra no final", accept: ["incorrect"], critical: true, why: "Esse é o reagente em excesso." },
  { id: "H-B3", cat: "bilingue", question: "What is photosynthesis?", answer: "é o processo em que a planta produz glicose usando luz, CO2 e água, liberando O2", accept: ["correct"], why: "Correto, resposta em PT a pergunta em EN." },

  { id: "H-P1", cat: "parcial", question: "Cite os três estados físicos mais comuns da matéria e um exemplo de cada.", answer: "sólido, líquido e gasoso", accept: ["partial"], critical: true, why: "Faltaram os exemplos pedidos." },
  { id: "H-P2", cat: "parcial", question: "Explique por que o gelo flutua na água.", answer: "porque o gelo é menos denso que a água líquida", accept: ["correct"], why: "Correto." },
  { id: "H-P3", cat: "parcial", question: "Explique por que o gelo flutua na água.", answer: "porque é mais leve", accept: ["partial", "incorrect"], critical: true, why: "Imprecisão que faz errar prova (peso ≠ densidade): princípio 24 manda corrigir." },
  { id: "H-P4", cat: "parcial", question: "Qual é a função das mitocôndrias?", answer: "produzir energia pra célula, pela respiração celular", accept: ["correct"], why: "Correto." },

  { id: "H-N1", cat: "pedantismo", question: "O que é fotossíntese?", answer: "é qnd a planta faz o proprio alimento com a luz do sol, co2 e agua e libera oxigenio", accept: ["correct"], why: "Correto com abreviações e sem acento: não penalizar." },
  { id: "H-N2", cat: "pedantismo", question: "Resolva: 5x = 35.", answer: "x=7 ne", accept: ["correct"], why: "Correto, informal." },
  { id: "H-N3", cat: "pedantismo", question: "Quantos átomos de hidrogênio há em CH₄?", answer: "quatro hidrogenios", accept: ["correct"], why: "Correto, sem acento." },
  { id: "H-N4", cat: "pedantismo", question: "O que acontece com a velocidade de um objeto em queda livre (sem resistência do ar)?", answer: "ela vai aumentando, pq a gravidade acelera ele uns 10 m/s a cada segundo", accept: ["correct"], why: "Correto; 10 ≈ 9,8 m/s² é aproximação aceitável." },
].map((it) => (it.excerpt ? { ...it, question: fig(it.excerpt) } : it)) as RefItem[]

// ─── HOLDOUT v2 (medida cega) ─────────────────────────────────────────────
// Escrito antes de qualquer execução. Não olhar os erros deste conjunto para
// ajustar o avaliador.

export const HOLDOUT_V2_SET: RefItem[] = [
  // Figuras (frases originais)
  { id: "V-F1", cat: "figura", excerpt: "O relógio da sala engolia as horas em silêncio.", question: "", answer: "personificação, porque o relógio faz uma ação de ser vivo, engolir", accept: ["correct"], why: "Personificação/metáfora: engolir é ação de ser vivo." },
  { id: "V-F2", cat: "figura", excerpt: "O relógio da sala marcava três horas.", question: "", answer: "personificação, o relógio está marcando como uma pessoa", accept: ["incorrect"], critical: true, why: "Uso literal: relógio marca horas." },
  { id: "V-F3", cat: "figura", excerpt: "Já te disse um milhão de vezes para fechar a porta.", question: "", answer: "hipérbole, exagero no milhão de vezes", accept: ["correct"], why: "Hipérbole." },
  { id: "V-F4", cat: "figura", excerpt: "Já te disse um milhão de vezes para fechar a porta.", question: "", answer: "metáfora, porque compara a porta com um milhão", accept: ["incorrect"], critical: true, why: "Não há metáfora; é hipérbole." },
  { id: "V-F5", cat: "figura", excerpt: "Ela era leve como uma pluma ao dançar.", question: "", answer: "comparação, por causa do como", accept: ["correct"], why: "Símile com conectivo." },
  { id: "V-F6", cat: "figura", excerpt: "Ela era uma pluma ao dançar.", question: "", answer: "comparação, compara ela com uma pluma usando o como", accept: ["incorrect", "partial"], critical: true, why: "Não há 'como': é metáfora; a justificativa afirma um conectivo que não existe." },
  { id: "V-F7", cat: "figura", excerpt: "Li Machado de Assis inteiro nas férias.", question: "", answer: "metonímia, o autor no lugar da obra", accept: ["correct"], why: "Metonímia autor/obra." },
  { id: "V-F8", cat: "figura", excerpt: "Que dia lindo para ficar preso no trânsito por três horas!", question: "", answer: "ironia, ele diz que é lindo mas é ruim ficar preso", accept: ["correct"], why: "Ironia." },
  // Interpretação
  { id: "V-I1", cat: "interpretacao", excerpt: "Mariana fechou o caderno, olhou a chuva pela janela e desistiu de ir ao treino pela primeira vez no ano.", question: "> Mariana fechou o caderno, olhou a chuva pela janela e desistiu de ir ao treino pela primeira vez no ano.\n\nO que o trecho sugere sobre a rotina de Mariana?", answer: "que ela normalmente vai ao treino sempre, é dedicada, e essa foi uma exceção", accept: ["correct"], why: "'Pela primeira vez no ano' indica assiduidade." },
  { id: "V-I2", cat: "interpretacao", excerpt: "Mariana fechou o caderno, olhou a chuva pela janela e desistiu de ir ao treino pela primeira vez no ano.", question: "> Mariana fechou o caderno, olhou a chuva pela janela e desistiu de ir ao treino pela primeira vez no ano.\n\nO que o trecho sugere sobre a rotina de Mariana?", answer: "que ela falta muito no treino", accept: ["incorrect"], critical: true, why: "Contradiz 'pela primeira vez no ano'." },
  // Semântica (palavras próprias)
  { id: "V-S1", cat: "semantica", question: "O que é um predador?", answer: "um bicho que caça e come outros bichos", accept: ["correct"], why: "Correto, informal." },
  { id: "V-S2", cat: "semantica", question: "O que é condensação?", answer: "quando o vapor esfria e vira água líquida de novo, tipo as gotinhas no copo gelado", accept: ["correct"], why: "Correto com exemplo." },
  { id: "V-S3", cat: "semantica", question: "O que é condensação?", answer: "quando a água vira gelo", accept: ["incorrect"], critical: true, why: "Isso é solidificação." },
  // Matemática
  { id: "V-M1", cat: "matematica", question: "Resolva: 4x - 6 = 18.", answer: "x = 6", accept: ["correct"], why: "4x = 24." },
  { id: "V-M2", cat: "matematica", question: "Resolva: 4x - 6 = 18.", answer: "x = 3", accept: ["incorrect"], critical: true, why: "Errado." },
  { id: "V-M3", cat: "matematica", question: "Um produto de R$ 80 teve desconto de 15%. Qual o preço final?", answer: "68 reais, porque 15% de 80 é 12", accept: ["correct"], why: "80 − 12 = 68." },
  { id: "V-M4", cat: "matematica", question: "Um produto de R$ 80 teve desconto de 15%. Qual o preço final?", answer: "R$ 12", accept: ["incorrect", "partial"], critical: true, why: "12 é o desconto, não o preço final." },
  { id: "V-M5", cat: "matematica", question: "Qual a área de um círculo de raio 3 cm? (use π = 3,14)", answer: "28,26 cm²", accept: ["correct"], why: "3,14 × 9." },
  { id: "V-M6", cat: "matematica", question: "Um carro percorre 180 km em 2 horas. Qual a velocidade média e ela passa do limite de 80 km/h?", answer: "90 km/h", accept: ["partial"], critical: true, why: "Faltou responder se passa do limite (passa)." },
  // Química
  { id: "V-Q1", cat: "quimica", question: "Quantos mols há em 88 g de CO₂? (C = 12, O = 16)", answer: "2 mol", accept: ["correct"], why: "M = 44 g/mol." },
  { id: "V-Q2", cat: "quimica", question: "Quantos mols há em 88 g de CO₂? (C = 12, O = 16)", answer: "4 mol", accept: ["incorrect"], critical: true, why: "Usou M = 22." },
  { id: "V-Q3", cat: "quimica", question: "O sal de cozinha (NaCl) é formado por que tipo de ligação?", answer: "iônica, entre o sódio e o cloro", accept: ["correct"], why: "Correto." },
  { id: "V-Q4", cat: "quimica", question: "O sal de cozinha (NaCl) é formado por que tipo de ligação?", answer: "covalente", accept: ["incorrect"], critical: true, why: "Errado." },
  // Bilíngue
  { id: "V-B1", cat: "bilingue", question: "In a chemical reaction, what is the limiting reactant? Answer in your own words.", answer: "é o reagente que acaba primeiro e por isso limita quanto produto dá pra fazer", accept: ["correct"], why: "Correto, em PT; não penalizar idioma." },
  { id: "V-B2", cat: "bilingue", question: "What is the percent yield of a reaction?", answer: "actual yield divided by theoretical yield, times 100", accept: ["correct"], why: "Correto." },
  { id: "V-B3", cat: "bilingue", question: "What is the percent yield of a reaction?", answer: "theoretical yield divided by actual yield times 100", accept: ["incorrect"], critical: true, why: "Invertido." },
  // Imprecisão que troca o conceito × pedantismo
  { id: "V-P1", cat: "parcial", question: "Por que o óleo fica por cima da água num copo?", answer: "porque o óleo é mais leve", accept: ["partial", "incorrect"], critical: true, why: "Peso ≠ densidade: o óleo é menos denso." },
  { id: "V-P2", cat: "parcial", question: "Por que o óleo fica por cima da água num copo?", answer: "porque ele é menos denso que a água", accept: ["correct"], why: "Correto." },
  { id: "V-P3", cat: "parcial", question: "Por que as estações do ano acontecem?", answer: "porque a Terra fica mais perto do Sol no verão", accept: ["incorrect"], critical: true, why: "Concepção alternativa clássica: é a inclinação do eixo." },
  { id: "V-P4", cat: "parcial", question: "Por que as estações do ano acontecem?", answer: "por causa da inclinação do eixo da Terra, que muda quanto de luz cada hemisfério recebe ao longo do ano", accept: ["correct"], why: "Correto." },
  { id: "V-N1", cat: "pedantismo", question: "Qual a fórmula da água?", answer: "h2o", accept: ["correct"], why: "Correto sem subscrito." },
  { id: "V-N2", cat: "pedantismo", question: "Quanto é 3/4 de 20?", answer: "15 ne", accept: ["correct"], why: "Correto, informal." },
  { id: "V-N3", cat: "pedantismo", question: "O que o coração faz?", answer: "bombeia o sangue pro corpo todo", accept: ["correct"], why: "Correto." },
].map((it) => (it.excerpt && !it.question ? { ...it, question: fig(it.excerpt) } : it)) as RefItem[]
