// lib/adaptive/answer-key-store.ts — SERVER-ONLY.
//
// O gabarito cego mora no estado da conversa (linha role=system de
// chat_messages), que o DONO da conversa consegue ler pelas próprias
// políticas de RLS. Gabarito não pode ser exposto ao aluno — então ele é
// gravado CIFRADO (AES-256-GCM) com uma chave que só o servidor tem. Sem
// migration e sem mexer em RLS: quem ler a linha vê só texto cifrado.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { answerKeySchema, type AnswerKey } from "@/lib/adaptive/answer-eval"

function secret(): Buffer | null {
  const base = process.env.ATENIS_ANSWER_KEY_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base) return null
  return createHash("sha256").update(`atenis:answer-key:v1:${base}`).digest()
}

export function sealAnswerKey(key: AnswerKey | null): string | null {
  const k = secret()
  if (!k || !key || key.items.length === 0) return null
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", k, iv)
  const body = Buffer.concat([c.update(JSON.stringify(key), "utf8"), c.final()])
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${body.toString("base64url")}`
}

export function openAnswerKey(sealed: string | null | undefined): AnswerKey | null {
  const k = secret()
  if (!k || !sealed) return null
  try {
    const [v, iv, tag, body] = sealed.split(".")
    if (v !== "v1") return null
    const d = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64url"))
    d.setAuthTag(Buffer.from(tag, "base64url"))
    const json = Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8")
    return answerKeySchema.parse(JSON.parse(json))
  } catch {
    return null
  }
}
