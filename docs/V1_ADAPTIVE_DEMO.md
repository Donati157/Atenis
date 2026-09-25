# Atenis — Demo do ciclo adaptativo (3–5 min)

Roteiro reproduzível. **Não depende de editar o banco durante a apresentação.**

O que a demo prova, em uma frase: *o Atenis observa uma resposta, registra
uma evidência, muda o modelo do aluno, e a próxima ação do produto muda por
causa disso — e o professor vê a mesma justificativa.*

```
CONVERSA → EVIDÊNCIA → MODELO DO ALUNO → PRÓXIMA AÇÃO → PLANO → PROFESSOR
```

---

## Pré-requisitos (fazer ANTES, não no palco)

1. **Rodar o fechamento** — aplica a `032`, faz o deploy e valida tudo:
   ```bash
   cd ~/Documents/Claude/Projects/Atenis && zsh scripts/ship-v1.sh
   ```
   Só seguir se imprimir `V1 STATUS: READY`.
2. Duas abas abertas e já logadas:
   - **Aba A** — aluno (`Davi.donati@conceptstudent.com.br`)
   - **Aba B** — professor (`Davi@donati.com.br`)
3. Na aba B, deixar aberta a página de progresso desse aluno:
   `/dashboard/students/<id-do-aluno>/progress`

> Se quiser demonstrar o estado "zero", basta usar um tópico que o aluno
> ainda não estudou — o painel mostra "Ainda não há evidências suficientes".

---

## Roteiro

### 1. Estado inicial (~30s) — aba B, professor

Mostrar o painel **Modelo de aprendizagem**.

- Sem evidência: aparece literalmente *"Ainda não há evidências suficientes"*.
- Com evidência de outros tópicos: mostrar **Dificuldades atuais** e
  **Pontos fortes**.

**Fala:** "Esse é o modelo que o Atenis tem do aluno agora. Ele não é
preenchido por opinião — só por resposta avaliada."

### 2. O aluno estuda (~90s) — aba A

Ir em **Sessão guiada** (`/dashboard/estudar`).

- O Atenis faz um diagnóstico e **propõe uma questão**.
- Responder **errado de propósito**. Ex.: se pede o valor de `a` em
  `f(x) = 3x² − 5x + 2`, responder `5`.

**Fala:** "Repare que eu não digitei 'errei'. Eu digitei uma resposta. Quem
decide se está certa é o servidor, comparando com o gabarito — que o
navegador nunca recebe."

> **Prova opcional (30s, forte com público técnico):** abrir o DevTools na
> aba Network, olhar a resposta de `/api/vnext/session` e mostrar que
> `expectedAnswer` **não** está lá. O aluno não tem como ler o gabarito nem
> como declarar acerto: o campo `correct` não existe mais no contrato.

### 3. A evidência aparece (~30s) — aba B, professor

Dar **F5** na página de progresso.

- Em **Evidências recentes** aparece a linha nova: tópico, origem
  (*Sessão guiada*) e data.
- **Dificuldades atuais** passa a listar o tópico, com o domínio em %.

**Fala:** "A resposta virou um fato registrado. É isso que alimenta tudo o
que vem a seguir."

### 4. O modelo mudou e a próxima ação mudou (~45s) — aba B

Ler em voz alta o card **Prioridade recomendada**:

```
Observado: 0 de 1 corretas em "funcao-quadratica" (matematica), com 1 evidência registrada.
Estado:    Domínio atual: 20% (caixa 1 de 5).
Ação:      Por isso o próximo passo prioriza "funcao-quadratica" antes de avançar para conteúdo novo.
```

**Fala:** "Isso não é a IA explicando o raciocínio dela. São três dados:
o que foi observado, o estado que resultou, e a ação que o produto vai
tomar. O aluno vê exatamente a mesma frase."

### 5. A adaptação vira ação real (~45s) — aba A, aluno

Ir em **Trilha de estudos** → **Criar plano com IA**.

- Preencher só o objetivo (ex.: "me preparar pra prova de matemática").
- **Não digitar nada no campo de pontos fracos.**

**Fala:** "Não vou dizer onde tenho dificuldade. O sistema já sabe."

O plano gerado prioriza o tópico frágil. O servidor injeta os pontos fracos
derivados do modelo (`deriveWeakAreas`), e a resposta devolve
`weakAreasUsed` com o que guiou a geração.

### 6. Persistência (~20s) — aba A

Voltar para a **Sessão guiada** e dar **F5**.

**Fala:** "Antes, atualizar a página zerava a sessão, porque o estado morava
no navegador. Agora ele mora no banco — e como o servidor é dono do estado,
o navegador também não consegue forjar progresso."

### 7. Fechamento (~20s)

**Fala:** "Uma resposta errada virou evidência, a evidência mudou o modelo,
o modelo mudou o próximo passo e o plano, e o professor viu a mesma
justificativa. Esse é o ciclo."

---

## O que dizer se perguntarem

**"E se o aluno conversar sem responder nada?"**
Não gera evidência. Falar sobre um assunto não é demonstrar domínio dele.
Só resposta com veredito entra no modelo.

**"E se o aluno recarregar e responder de novo?"**
Não conta duas vezes. Cada evidência tem chave de idempotência
(`evidence_key`), com índice único no banco.

**"E se a IA errar?"**
Na Sessão Guiada quem julga acerto não é a IA — é comparação determinística
com o gabarito. A IA ensina; ela não dá a nota. Em questão de rubrica
(redação), o sistema devolve `unclear` e **não** registra evidência, em vez
de fingir um veredito.

**"Dá pra trapacear pelo DevTools?"**
Não pelos caminhos conhecidos: `topic_mastery` não é gravável pelo cliente
(032), `correct` vindo do browser é zerado por trigger, o campo `correct`
saiu do contrato da sessão, e o gabarito não é mais serializado.

---

## Limitações a admitir se perguntarem

- **Dois tópicos com dataset**: função quadrática e concordância verbal. O
  roteamento por tópico já existe; faltam mais datasets.
- **A série usada na sessão é a do dataset**, não a do aluno. O selector
  filtra série de forma dura, então um aluno do 8º ano num dataset de EM01
  ficaria sem questão.
- **Questão algébrica fora do catálogo** sai como `unclear`, não como erro.
  É limitação nossa (não há CAS), e a escolha foi não punir o aluno por isso.
- **A evidência do chat tem confiança 0.7**, não 1: lá quem avalia é o
  modelo, não uma comparação mecânica.
