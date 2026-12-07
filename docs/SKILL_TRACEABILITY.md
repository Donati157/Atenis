# Rastreabilidade — ATENIS ADAPTIVE EXAM PREPARATION SKILL (29 princípios)

Medido em **dez/2026**, branch `preview/cadastro-independente`. Uma regra só conta
como implementada se o comportamento foi **testado** — aparecer no system prompt
não basta.

**Regra de arquitetura:** o que pode ser decidido pelo servidor não é pedido ao
modelo. O modelo escreve explicações; o servidor decide fase, alvo, nível,
representação, evidência e prontidão — e confere o que o modelo escreveu.

## Status

| Status | Significado |
|---|---|
| **Validado** | Implementado no servidor (ou com portão/verificação do servidor) e testado: teste unitário/de rota **e** comportamento real (modelo real, banco real). |
| **Implementado, não validado** | Implementado, mas só verificado por teste unitário do texto da diretiva — sem medição de comportamento real. |
| **Parcial** | Parte da regra no servidor, parte só no prompt. |
| **Não implementado** | — |

## Fontes de evidência

| Sigla | O quê | Onde |
|---|---|---|
| **U** | Vitest (unitário + rota com modelo mockado) | `test/` — `npx vitest run` |
| **R10** | Regressão 10× com o livro real *A Cabeça do Santo* (PDF 159 págs.), 6 turnos por execução, 12 critérios | script de verificação fora do repo |
| **AUD** | Auditoria externa das saídas da R10 por um juiz independente (gpt-4o): trecho avaliável, pergunta cega, premissa correta, veredito justo | idem |
| **S1–S9** | Cenários reais (modelo real, banco real, conta nova por cenário) | idem |
| **SEC** | Isolamento entre alunos no banco real (13 checagens) | idem |

## Matriz

| # | Princípio | Implementação (o que decide) | Arquivo(s) | Teste(s) | Resultado | Limitação restante | Status |
|---|---|---|---|---|---|---|---|
| 1 | Source-bound learning | PDF grande vira texto (unpdf); turno recebe só trechos relevantes; trechos exibidos são escolhidos **por índice** de uma lista verificada (literais por construção); citação entre aspas/bloco atribuída ao material e ausente do texto real → nota do servidor na mesma resposta | `material-text.ts`, `diagnostic.ts`, `simulation.ts`, `prompt-compose.ts` | U: `material-text.test.ts`, `real-flow` (source-bound, âncora por índice); R10: citacoesLiterais, semInvencaoSemCorrecao | R10 10/10 nos dois critérios; 0 âncoras falsas | Separar "No material / Fora do material" quando o aluno pede conhecimento externo é só instrução de prompt | Validado |
| 2 | Material analysis | Análise estruturada (conceitos, habilidades, vocabulário, estilo de questão, trechos literais verificados); retry se vazia; mensagem honesta se falhar; pergunta de recorte com `pending.kind = scope` | `material.ts`, `skills.ts`, `route.ts` (CAMINHO 2) | U: `real-flow` (modelagem do escopo, robustez); R10: escopoDoMaterial, respeitaRecorte | R10 10/10 | Análise usa amostra de 45 mil caracteres em livro grande | Validado |
| 3 | Initial diagnostic | Pergunta estruturada (schema sem campo de explicação); finita (cobre até 3 habilidades); tipos variam; **pergunta cega**: portão `namesTargetConcept` (regra larga com o trecho) + retry + enunciado cego do servidor sobre o mesmo trecho | `diagnostic.ts`, `pedagogical-phase.ts`, `route.ts` | U: `blind-question.test.ts`, `deadlock.test.ts`, `real-flow` (diagnóstico estrutural); R10: semPreEnsino, perguntaCega; AUD | Ver "Números da auditoria" | gpt-4o-mini às vezes escolhe trecho fraco (1 em ~73 sem nada avaliável) | Validado |
| 4 | Readiness score | Prontidão = cobertura × domínio × fator de dificuldade, com teto 60% em erro recorrente; "sim/entendi" não movem; estimativa, nunca garantia | `knowledge-state.ts`, `turn-engine.ts`, `pedagogical-phase.ts` | U: `turn-engine` (mapa e prontidão, 2 de 8 ≠ 100%), `real-flow` (readiness não sobe com "sim"); S2 | Validado em U e S2 | Pesos são heurísticos, não calibrados com notas reais | Validado |
| 5 | Evidence-based mastery | Avaliador estruturado em **todas** as fases; equivalência semântica; tipo de erro (6 categorias); julga só os trechos que a pergunta cita; "não sei" não ganha tipo inventado; **resolve antes de julgar** (`solution`/`finalAnswer`/`comparison` antes do veredito, sem exigir método não pedido) e o servidor reconcilia número final igual ao da solução do próprio avaliador (`reconcileNumeric`: só promove incorrect→correct, nunca rebaixa) | `answer-eval.ts`, `evidence.ts` | U: `answer-eval-scope.test.ts`, `answer-eval-numeric.test.ts`, `real-flow` (taxonomia); S1; AUD (vereditos); sonda 12× (abaixo) | Ver "Números da auditoria" | Juiz externo ainda discorda de uma minoria de vereditos | Validado |
| 6 | Correction protocol | Conduta por tipo de erro decidida pelo servidor; "não dê mini-lesson do que ele acabou de acertar"; toda correção termina em nova questão (verificada; faltando, o servidor acrescenta) | `turn-engine.ts` (`teachingDirectives`, `endsWithActivity`, `fallbackActivity`) | U: `turn-engine`; S1 | S1: termina com exercício, não devolve a condução | A ordem "o que acertou → onde errou → por quê" é instrução de prompt | Validado |
| 7 | Self-correction | Contestação → reavaliação da resposta ORIGINAL; evidência só pode melhorar; domínio reconstruído reexecutando os eventos | `turn-engine.ts`, `answer-eval.ts`, `evidence.ts` (`reviseEvidence`) | U: `turn-engine` (contestação); S3 | S3: evidência revisada, domínio reconstruído, tutor reconhece | — | Validado |
| 8 | Mini-lesson protocol | Fase ENSINO + PRÁTICA: CONCEITO → MODELO MENTAL → EXEMPLO → CONTRASTE → **UM** exercício; ensina só a lacuna; exercício verificado pelo servidor | `pedagogical-phase.ts`, `route.ts` (`runFreeText`) | U: `pedagogical-phase`, `real-flow` (mini-lição com exercício); S1 | Validado | A estrutura interna da mini-lesson é instrução de prompt; o exercício é garantido | Validado |
| 9 | Do not advance with confusion | Turno classificado como confusão → REMEDIAÇÃO; não gera evidência; termina medindo | `turn-engine.ts` (`classifyTurn`), `objective.ts` | U: `turn-engine`, `real-flow`; S1 | S1 | — | Validado |
| 10 | Representation switching | Servidor escolhe a representação (nunca repete a que falhou; a que funcionou vira preferida) **e a monta**: o modelo só preenche campos | `turn-engine.ts` (`pickRepresentation`), `representation.ts` (saída estrita; esquema **só da representação escolhida**, campos obrigatórios; 1 nova tentativa; `check` vazio → pergunta de aplicação do servidor), `route.ts` (CAMINHO 2b) | U: `turn-engine`, `representation.test.ts`, `real-flow` (tabela é tabela; reserva); S1 | S1 50/50 (rodada final): tabela montada pelo servidor; 2ª confusão = analogia com mapeamento | Representação incompleta → texto livre com a diretiva (registrado em log) | Validado |
| 11 | Analogies | Analogia **com mapeamento** montada pelo servidor: ANALOGIA → pares "parte → conceito" → volta ao termo acadêmico | `representation.ts` | U: `turn-engine` (mapeamento); S1 (2ª confusão) | S1 50/50 (rodada final): tabela montada pelo servidor; 2ª confusão = analogia com mapeamento | — | Validado |
| 12 | Contrast tables | 1ª representação na confusão; tabela Markdown montada pelo servidor a partir das linhas | `representation.ts` | U: `real-flow`; S1 | S1 50/50 (rodada final): tabela montada pelo servidor; 2ª confusão = analogia com mapeamento | — | Validado |
| 13 | Exercise loop | Toda resposta de ensino termina em atividade; senão o servidor acrescenta recuperação ativa + teach-back | `turn-engine.ts` (`endsWithActivity`, `fallbackActivity`) | U: `turn-engine` (formatos reais); R10: avanca; S1, S5 | R10 10/10 | — | Validado |
| 14 | Exercise difficulty | Escada 1–5 por habilidade: acerto sobe (2 seguidos sobem mais rápido), erro desce 1, parcial mantém; nível vai na diretiva | `turn-engine.ts` (`applyVerdicts`) | U: `turn-engine`, `real-flow` (progressão) | Validado em U | A aderência do texto ao nível pedido é do modelo | Validado |
| 15 | Retrieval practice | Atividade de fechamento é recuperação ativa ("sem voltar à explicação acima"); simulado "sem consultar"; repetição espaçada (Leitner) leva tópicos vencidos ao prompt | `turn-engine.ts`, `simulation.ts`, `route.ts` (`dueTopicsSummary`) | U; R10 | Validado (atividade garantida) | A proposta de revisão de tópico vencido é sugestão no prompt; o "Revisar hoje" saiu da sidebar nesta rodada | Parcial |
| 16 | Teach-back | Nível 3+: o servidor confere se o exercício pede explicação "como se ensinasse"; faltando, acrescenta ao MESMO exercício | `turn-engine.ts` (`asksTeachBack`, `teachBackAddendum`), `route.ts` | U: `turn-engine`; S9 | S9 (rodada final): pede teach-back no nível 3+ | — | Validado |
| 17 | Error recurrence | Erros registrados por habilidade+tipo; recorrência (≥2) vira alvo prioritário, intervenção específica e teto de 60% na prontidão | `turn-engine.ts` | U: `turn-engine`, `real-flow` | Validado em U | Sem cenário real longo o bastante para recorrência espontânea | Validado |
| 18 | Integration | Domínio 75–90% com ≥2 habilidades → INTEGRAÇÃO (sem dizer a ferramenta) | `pedagogical-phase.ts` | U: `pedagogical-phase`, `real-flow`; S5 | S5 | — | Validado |
| 19 | Simulation threshold | ≥90% → SIMULADO; dominar 2 de 8 nunca chega lá | `pedagogical-phase.ts` | U: `pedagogical-phase` | Validado | — | Validado |
| 20 | Simulation mode | Com material: simulado estruturado (trecho por índice, enunciado cego, portões); sem material: numerado, sem gabarito | `simulation.ts`, `route.ts` (CAMINHO 3a) | U: `simulation.test.ts`; R10: simulado; S6 | R10 10/10 | Sem material, o simulado é texto livre (com verificações) | Validado |
| 21 | Simulation correction | Tabela de correção do SERVIDOR (uma linha por questão, tipo de erro); uma evidência por questão; errar não reinicia nada | `turn-engine.ts` (`simulationCorrectionTable`), `pedagogical-phase.ts` | U; S6 | Ver S6 | — | Validado |
| 22 | Mastery map | Pedido de progresso → mapa (✅ 🟡 ❌ ⬜) montado pelo servidor + aviso "não é nota garantida" | `turn-engine.ts` (`masteryMapMarkdown`) | U; S1 | S1 | — | Validado |
| 23 | Terminology | Vocabulário vem da ANÁLISE DO MATERIAL e vira diretiva do servidor (preservar o termo original, explicar no idioma do aluno) | `turn-engine.ts` (`languageDirectives`), `material.ts` | U: `turn-engine` | Só U | Sem medição de comportamento real com material bilíngue | Implementado, não validado |
| 24 | Precision without pedantry | Avaliador não penaliza informalidade, mistura PT/EN, erro de escrita; diretiva "corrija só o que faria errar a prova" | `answer-eval.ts`, `turn-engine.ts` | U; AUD (vereditos justos) | Parte do avaliador medida pela AUD | A parte da explicação é diretiva, sem medição própria | Parcial |
| 25 | Administrator feedback | Marcador explícito; só `role = admin` aplica (diretiva desta conversa); nunca vira evidência; aluno não altera regras | `turn-engine.ts` (`classifyTurn`, `canApplyAdminFeedback`) | U; S4 | S4 (aluno recusado) | Caminho do admin real testado só em U (não usamos conta admin real) | Validado |
| 26 | Continuity | "ok/sim/vamos" reapresentam a MESMA questão sem chamar o modelo; não reiniciam descoberta nem pedem material de novo; não geram evidência | `turn-engine.ts`, `objective.ts`, `route.ts` | U: `real-flow` (continuidade); R10: continuidade, semReupload; S2 | R10 10/10; S2 | — | Validado |
| 27 | Stop conditions | "Pronto" (revisão final) exige cobertura total, ≥95%, evidência suficiente **e** um simulado aprovado; texto proíbe declarar domínio absoluto | `pedagogical-phase.ts` | U: `pedagogical-phase` | Validado em U | — | Validado |
| 28 | Core pedagogical loop | Máquina de estados: descoberta → análise → diagnóstico → ensino → integração → simulado → revisão final | `pedagogical-phase.ts`, `turn-engine.ts` (`nextTargetSkill`) | U: alcança as 8 fases; R10: avanca, simulado | R10 10/10 | — | Validado |
| 29 | Fundamental principle | Evidência só vem de resposta avaliada; explicação, "entendi" e confusão não movem prontidão; elogio a resposta julgada errada é corrigido pelo servidor | `answer-eval.ts`, `evidence.ts`, `turn-engine.ts` (`praisesWrongAnswer`) | U; S2; R10: evidenciaRegistrada | Validado | — | Validado |

## Números da auditoria (livro real, 10 execuções)

Preenchido a cada rodada de regressão. Juiz externo: gpt-4o, cego para o resultado esperado.

| Rodada | Pergunta cega (juiz) | Nomeia figura de fato¹ | Premissa correta | Trecho avaliável | Vereditos justos |
|---|---|---|---|---|---|
| Antes desta rodada | 24/77 | — | 73/77 | 76/77 | — |
| 1 (portão estreito) | 48/77 | 5/77 | 76/77 | 76/77 | 22/29 |
| 2 (portão largo, avaliador com escopo) | 52/73 | 1/73 | 72/73 | 72/73 | 27/30 |
| 3 (final: saída estrita, avaliador resolve-antes-de-julgar, sem marca d'água) | 46/76 | 1/71 | 76/76 | 76/76 | 29/30 |

**Rodada final (R10):** 11 de 12 critérios 10/10. `citacoesLiterais` 9/10: numa
execução o modelo, no ensino em texto livre, citou um trecho que não está no
livro; o servidor detectou e corrigiu na MESMA resposta (`semInvencaoSemCorrecao`
10/10). Tempo até o 1º conteúdo: p50 3,6 s, p90 5,1 s. **Cenários S1–S9: 50/50.**
**Isolamento (SEC): 13/13.**

Limitação medida do avaliador (gpt-4o-mini) em figuras de linguagem: num trecho
literal, a resposta "metáfora, porque compara sem usar 'como'" foi aceita em 5 de
8 chamadas — a própria solução do avaliador "vê" a metáfora. Uma regra no prompt
piorou (8/8) e foi revertida. Resolver exige um avaliador mais forte para
identificação de figuras (decisão de custo/produto).

¹ O juiz marca "nomeia o conceito" também quando a pergunta só diz a **categoria**
("que figura de linguagem aparece?"), que é pergunta cega. A coluna "nomeia figura
de fato" conta só nomes de figura fora do próprio trecho.

## Sonda do avaliador — resposta numérica certa (12 chamadas reais cada)

Achado no navegador com aluno independente: "16 reais, porque cada maçã custa 2"
(5 maçãs = R$ 10 → 8 maçãs) recebia "Não é por aí". O avaliador exigia o método
"regra de três" que a pergunta não pedia.

| Resposta | Esperado | Antes | Depois |
|---|---|---|---|
| "16 reais, porque cada maçã custa 2" | correct | 0/8 correct | 11/12 correct, 1/12 partial |
| "10 litros" | correct | — | 12/12 correct |
| "15" (errado) | incorrect | — | 12/12 incorrect |

## Bugs de produção encontrados nesta rodada (corrigidos na branch, aguardam deploy aprovado)

| Bug | Efeito em produção | Correção | Teste |
|---|---|---|---|
| Aluno sem série em loop `/auth/complete` ↔ `/dashboard` | Tela presa em "Levando você para o app…" | Série não bloqueia o dashboard do aluno | `independent-signup.test.ts` |
| Avaliador marca resposta numérica certa como errada | Aluno penalizado por erro do tutor (princípio 8) | Resolve-antes-de-julgar + `reconcileNumeric` | `answer-eval-numeric.test.ts` + sonda |
| Correção ENEM responde 500 quando o modelo omite `strengths`/`improvements` | Aluno sem correção | Campos com padrão + aproveitamento do que o modelo escreveu nas competências | `test/correctors/enem-normalize.test.ts` |
| Nota total ENEM vinha do modelo (medido: 520 exibido, soma real 620; nota 100 inválida) | Nota errada na tela | Servidor encaixa cada competência em 0/40/…/200, soma, nível = nota/40 | idem |
| AP e GCD: total também vinha do modelo ("MUST equal the sum") | Mesmo risco | Servidor limita cada critério ao máximo da rubrica e soma | idem |
| Saída estruturada NÃO estrita (`@ai-sdk/openai` 2.x: `strictJsonSchema=false` por padrão) | JSON quebrado/campos faltando → corretor 500; tabela/analogia e simulado caíam no texto livre | `strictJsonSchema: true` nos três corretores, na representação e no simulado (esquemas todos obrigatórios) + 1 nova tentativa | `representation.test.ts`, `simulation-generate.test.ts`, `enem-normalize.test.ts` |
| Marca d'água do PDF ("Baixe Livros…") virava trecho de questão | Questão sobre texto que não é da obra | `isBoilerplate` no banco de trechos | `simulation.test.ts` |

## Como manter

- Mudou uma regra do motor? Atualize a linha dela aqui **e** o teste que a trava.
- Regra nova que dependa do modelo obedecer: primeiro procure como o servidor
  pode decidir ou conferir (schema, índice, portão). Só então prompt.
