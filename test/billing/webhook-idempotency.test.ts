// IDEMPOTÊNCIA DO WEBHOOK DO STRIPE.
//
// Bug encontrado na auditoria pré-ativação: a rota gravava o `event.id`
// ANTES de processar, e devolvia 500 se o handler falhasse — pedindo reenvio
// ao Stripe. No reenvio, o insert batia na chave única, a rota respondia
// "duplicate: true" com 200, e o evento NUNCA era processado.
//
// Consequência concreta: uma falha transitória de banco numa
// `checkout.session.completed` deixava o aluno pagando e sem acesso, em
// silêncio, para sempre — e o Stripe considerava o evento entregue.
//
// Estes testes travam a ordem correta e as outras garantias da rota.

import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dirname, "..", "..")
const route = readFileSync(join(ROOT, "app/api/billing/webhook/route.ts"), "utf8")

const idx = (needle: string) => {
  const i = route.indexOf(needle)
  expect(i, `esperava encontrar ${needle}`).toBeGreaterThan(-1)
  return i
}

describe("autenticação do webhook", () => {
  it("exige o header de assinatura", () => {
    expect(route).toMatch(/stripe-signature/)
    expect(route).toMatch(/missing_signature/)
  })

  it("valida o HMAC com constructEvent sobre o corpo cru", () => {
    expect(route).toMatch(/webhooks\.constructEvent\(/)
    expect(route).toMatch(/invalid_signature/)
  })

  it("recusa ANTES de qualquer escrita", () => {
    expect(idx("invalid_signature")).toBeLessThan(idx('from("billing_events")'))
  })
})

describe("idempotência: a marca é desfeita quando o processamento falha", () => {
  it("a marca de processado é rastreada", () => {
    expect(route).toMatch(/marked\s*=\s*!seenError/)
  })

  it("evento repetido com sucesso anterior é ignorado", () => {
    expect(route).toMatch(/23505/)
    expect(route).toMatch(/duplicate: true/)
  })

  it("falha no handler APAGA a marca, pra que o reenvio reprocesse", () => {
    const fail = idx("handler_failed")
    const bloco = route.slice(idx("await handleEvent(event)"), fail + 200)
    expect(bloco, "o catch precisa apagar o event_id").toMatch(/\.delete\(\)/)
    expect(bloco).toMatch(/\.eq\("event_id", event\.id\)/)
  })

  it("ainda devolve 500 na falha, pra o Stripe reenviar", () => {
    const i = idx("handler_failed")
    expect(route.slice(i - 100, i + 120)).toMatch(/status: 500/)
  })

  it("o delete acontece ANTES do retorno 500", () => {
    const del = route.indexOf('.eq("event_id", event.id)')
    expect(del).toBeGreaterThan(-1)
    expect(del).toBeLessThan(idx("handler_failed"))
  })
})

describe("a assinatura é vinculada ao usuário certo", () => {
  it("o usuário vem do metadata do Stripe, nunca do corpo da request", () => {
    expect(route).toMatch(/metadata\?\.atenis_user_id/)
    expect(route).toMatch(/client_reference_id/)
  })

  it("sem usuário identificado, não grava nada", () => {
    expect(route).toMatch(/if \(!userId \|\| !customerId\) return/)
  })
})

describe("assinatura NÃO concede privilégio", () => {
  it("o webhook nunca escreve em profiles nem mexe em role", () => {
    expect(route).not.toMatch(/from\(["']profiles["']\)/)
    expect(route).not.toMatch(/role:\s*["'](admin|professor|leadership)["']/)
  })

  it("cancelamento e falha de pagamento são tratados", () => {
    expect(route).toMatch(/customer\.subscription\.deleted/)
    expect(route).toMatch(/invoice\.payment_failed/)
  })
})
