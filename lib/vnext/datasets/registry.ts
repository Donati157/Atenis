// lib/vnext/datasets/registry.ts
//
// Resolve (subject, topic) → dataset a carregar.
//
// Antes a rota chamava loadQuadraticaDataset direto
// (app/api/vnext/session/route.ts:136), com o comentário "Dataset único
// hoje: quadrática". Isso deixava a Sessão Guiada presa num único tópico
// para todo aluno, independente do que a página pedisse.
//
// Os dois datasets já existiam e estavam prontos; só faltava o roteamento.
// Adicionar um terceiro é uma entrada nesta lista.

import type { QuestionBank } from "@/lib/vnext/questions/bank"
import type { SourceRegistry } from "@/lib/vnext/knowledge/registry"
import type { MisconceptionRegistry } from "@/lib/vnext/misconceptions/registry"
import { loadQuadraticaDataset } from "@/lib/vnext/datasets/matematica-funcao-quadratica"
import { loadConcordanciaDataset } from "@/lib/vnext/datasets/portugues-concordancia-verbal"

export interface DatasetDescriptor {
  /** Identificador do tópico como o dataset o registra. */
  topic: string
  subject: string
  label: string
  /** Série que o dataset cobre, pro selector não filtrar tudo fora. */
  grade: string
  load: (
    sources: SourceRegistry,
    bank: QuestionBank,
    misconceptions?: MisconceptionRegistry,
  ) => Promise<unknown>
}

export const DATASETS: readonly DatasetDescriptor[] = [
  {
    topic: "funcao-quadratica",
    subject: "matematica",
    label: "Função quadrática",
    grade: "EM01",
    load: (s, b, m) => loadQuadraticaDataset(s, b, m) as Promise<unknown>,
  },
  {
    topic: "concordancia-verbal",
    subject: "portugues",
    label: "Concordância verbal",
    grade: "9",
    load: (s, b, m) => loadConcordanciaDataset(s, b, m) as Promise<unknown>,
  },
]

export const DEFAULT_DATASET = DATASETS[0]

/** Descritor por tópico. Null se não houver dataset pro tópico pedido. */
export function findDataset(topic: string): DatasetDescriptor | null {
  return DATASETS.find((d) => d.topic === topic) ?? null
}

/**
 * Carrega o dataset do tópico pedido. Cai no default quando o tópico não
 * tem dataset — melhor conduzir uma sessão real de outro tópico do que
 * abortar com "question-unavailable".
 */
export async function loadDatasetFor(
  subject: string,
  topic: string,
  sources: SourceRegistry,
  bank: QuestionBank,
  misconceptions: MisconceptionRegistry,
): Promise<DatasetDescriptor> {
  const found =
    findDataset(topic) ??
    DATASETS.find((d) => d.subject === subject) ??
    DEFAULT_DATASET
  await found.load(sources, bank, misconceptions)
  return found
}
