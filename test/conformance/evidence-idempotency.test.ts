import { describe, it, expect } from "vitest"
import { evidenceKeyFor } from "@/lib/skill/integrity"

// Item 5 da validação: respostas duplicadas, retentativas e envios simultâneos
// não podem contar ponto duas vezes. A unicidade é do banco (índice 032 em
// user_id + evidence_key); aqui se prova que a CHAVE não depende do navegador.
const base = { threadId: "t1", missionId: "3.abcdef12", lastTutorRowId: "row-9", itemIndex: 0, topic: "frações" }

describe("Chave de evidência — duplicados e concorrência", () => {
  it("dois envios simultâneos da mesma missão com históricos de tamanhos diferentes ⇒ MESMA chave", () => {
    const a = evidenceKeyFor({ ...base, clientTurn: 4 })
    const b = evidenceKeyFor({ ...base, clientTurn: 5 }) // cliente acrescentou uma fala
    expect(a).toBe(b)
  })

  it("controle: a chave antiga (contagem do cliente) dava chaves DIFERENTES — o defeito era real", () => {
    const old = (n: number) => `chat:t1:${n}:0:frações`
    expect(old(4)).not.toBe(old(5))
    // sem missão, a função cai na chave antiga — o comportamento legado é o mesmo
    expect(evidenceKeyFor({ ...base, missionId: null, clientTurn: 4 })).toBe(old(4))
  })

  it("nova tentativa legítima na mesma missão (depois de nova fala do tutor) ⇒ chave NOVA, conta", () => {
    const first = evidenceKeyFor({ ...base, clientTurn: 4 })
    const retry = evidenceKeyFor({ ...base, lastTutorRowId: "row-10", clientTurn: 6 })
    expect(retry).not.toBe(first)
  })

  it("missões diferentes e itens diferentes nunca colidem", () => {
    const k = evidenceKeyFor({ ...base, clientTurn: 4 })
    expect(evidenceKeyFor({ ...base, missionId: "4.00000000", clientTurn: 4 })).not.toBe(k)
    expect(evidenceKeyFor({ ...base, itemIndex: 1, clientTurn: 4 })).not.toBe(k)
  })
})
