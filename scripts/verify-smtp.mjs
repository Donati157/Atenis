#!/usr/bin/env node
// scripts/verify-smtp.mjs
//
// VERIFICA O SMTP DE ENVIO DE E-MAIL DO SUPABASE.
//
// Por que existe: o Atenis usa confirmação de e-mail no cadastro. Com o SMTP
// embutido do Supabase, a cota é de poucos e-mails por hora — medido em
// produção: `over_email_send_rate_limit` depois de ~2 envios. Isso significa
// que, no lançamento, o terceiro aluno que tentar se cadastrar não recebe
// nada e o cadastro falha. Não é um detalhe de infraestrutura: é o cadastro
// não funcionando.
//
// Este script NÃO configura nada e não pede credencial nenhuma. Ele mede o
// que dá pra medir de fora, e diz o que ainda falta.
//
// Uso:
//   node --env-file=.env.local scripts/verify-smtp.mjs
//
// Ele envia UM e-mail de cadastro de teste para um endereço do próprio
// domínio do projeto (que não tem MX, portanto não chega a caixa nenhuma) e
// apaga a conta em seguida.

const SB = process.env.NEXT_PUBLIC_SUPABASE_URL
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SRV = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SB || !ANON) {
  console.error("Faltam NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY.")
  process.exit(1)
}

const DOMINIO = "atenis.com.br"
const linhas = []
const diz = (icone, texto) => { linhas.push(`${icone} ${texto}`); console.log(`${icone} ${texto}`) }

async function dns(nome, tipo) {
  try {
    const r = await fetch(`https://dns.google/resolve?name=${nome}&type=${tipo}`)
    const j = await r.json()
    return (j.Answer ?? []).map((a) => a.data)
  } catch {
    return []
  }
}

console.log(`\n=== DNS de ${DOMINIO} (autenticação de envio) ===`)
const txt = await dns(DOMINIO, "TXT")
const spf = txt.filter((t) => /v=spf1/i.test(t))
const dmarc = await dns(`_dmarc.${DOMINIO}`, "TXT")

spf.length
  ? diz("OK  ", `SPF presente: ${spf[0].slice(0, 90)}`)
  : diz("FALTA", "SPF ausente — o provedor de SMTP vai pedir um registro TXT v=spf1")
dmarc.length
  ? diz("OK  ", `DMARC presente: ${dmarc[0].slice(0, 90)}`)
  : diz("FALTA", "DMARC ausente — sem ele, Gmail e Outlook tratam o remetente com desconfiança")

// DKIM fica num seletor escolhido pelo provedor; só dá pra checar os comuns.
const seletores = ["resend._domainkey", "s1._domainkey", "s2._domainkey",
  "pm._domainkey", "google._domainkey", "default._domainkey"]
const dkim = []
for (const s of seletores) {
  const r = await dns(`${s}.${DOMINIO}`, "TXT")
  if (r.length) dkim.push(s)
}
dkim.length
  ? diz("OK  ", `DKIM encontrado em: ${dkim.join(", ")}`)
  : diz("FALTA", "DKIM não encontrado nos seletores comuns (o provedor dá o seu)")

console.log("\n=== Configuração de auth do projeto ===")
const cfg = await (await fetch(`${SB}/auth/v1/settings`, { headers: { apikey: ANON } })).json()
const providers = Object.entries(cfg.external ?? {}).filter(([, v]) => v === true).map(([k]) => k)
diz(providers.includes("google") ? "OK  " : "FALTA",
  `providers habilitados: ${providers.join(", ") || "nenhum"}${providers.includes("google") ? "" : " — Google NÃO está ligado"}`)
diz(cfg.mailer_autoconfirm ? "AVISO" : "OK  ",
  `confirmação de e-mail ${cfg.mailer_autoconfirm ? "DESLIGADA (qualquer e-mail falso entra)" : "exigida"}`)
diz(cfg.disable_signup ? "AVISO" : "OK  ",
  `cadastros ${cfg.disable_signup ? "DESABILITADOS" : "abertos"}`)

console.log("\n=== Envio real (1 e-mail, endereço sem caixa) ===")
const email = `smtp-check-${Date.now()}@${DOMINIO}`
const r = await fetch(`${SB}/auth/v1/signup`, {
  method: "POST",
  headers: { apikey: ANON, "Content-Type": "application/json" },
  body: JSON.stringify({ email, password: `Vz!${Math.random().toString(36).slice(2, 12)}9a` }),
})
const body = await r.json().catch(() => ({}))

if (r.status === 429 || body.error_code === "over_email_send_rate_limit") {
  diz("FALHA", "cota de e-mail estourada (over_email_send_rate_limit) — SMTP próprio NÃO está ativo")
  diz("     ", "com o SMTP embutido, o cadastro para de funcionar depois de poucos alunos por hora")
} else if (r.status === 200) {
  diz("OK  ", "envio aceito — o Supabase conseguiu despachar o e-mail de confirmação")
  const id = body.id ?? body.user?.id
  if (id && SRV) {
    await fetch(`${SB}/auth/v1/admin/users/${id}`, {
      method: "DELETE",
      headers: { apikey: SRV, Authorization: `Bearer ${SRV}` },
    })
    diz("OK  ", "conta de teste removida")
  } else if (id) {
    diz("AVISO", `conta de teste ${email} ficou criada (sem SUPABASE_SERVICE_ROLE_KEY pra apagar)`)
  }
} else {
  diz("FALHA", `status ${r.status}: ${JSON.stringify(body).slice(0, 200)}`)
}

const faltas = linhas.filter((l) => l.startsWith("FALTA") || l.startsWith("FALHA")).length
console.log(`\n=== ${faltas === 0 ? "TUDO PRONTO" : `${faltas} pendência(s)`} ===`)
process.exit(faltas === 0 ? 0 : 1)
