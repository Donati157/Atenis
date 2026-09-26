-- 033_thread_objective.sql
--
-- Persiste o OBJETIVO DE APRENDIZAGEM da conversa.
--
-- POR QUE É INDISPENSÁVEL
-- O Método Atenis se organiza em torno de um objetivo específico ("Plano
-- Cartesiano"), e a prontidão que o aluno vê é a prontidão PARA ELE. Hoje
-- o objetivo existe só como instrução de prompt (lib/teaching-methods.ts)
-- e não é persistido em lugar nenhum — a única coluna parecida é
-- study_plans.goal (010:51), que pertence ao planner de cronograma, um
-- conceito diferente e que não queremos no centro da experiência.
--
-- Sem persistir: um refresh perde o escopo da sessão, a prontidão não tem
-- a que se referir, e o professor não consegue ver no que o aluno está
-- trabalhando.
--
-- COMPATIBILIDADE
-- Coluna nullable e aditiva. Threads existentes continuam funcionando com
-- objective = null (o método simplesmente não injeta a camada de escopo).
-- Nenhuma policy, trigger, índice ou grant é alterado.
--
-- NÃO altera a 032 nem nenhuma migration já aplicada.
-- Idempotente. Não destrutivo.

alter table public.chat_threads
  add column if not exists objective text;

comment on column public.chat_threads.objective is
  'Objetivo de aprendizagem da sessão, ex: "Plano Cartesiano". Define o escopo pedagógico e é a unidade de medida da prontidão.';

-- Busca das threads de um aluno por objetivo (visão do aluno e do professor).
create index if not exists chat_threads_user_objective_idx
  on public.chat_threads (user_id, updated_at desc)
  where objective is not null;

notify pgrst, 'reload schema';
