#!/bin/zsh
# scripts/ship-v1.sh
#
# Fecha a V1: aplica a 032, faz o deploy de produção NA MESMA JANELA e
# valida tudo contra o banco e a produção reais.
#
# A migration e o código são acoplados nas DUAS direções:
#   - Código sem 032: learning_topic_state não existe → o SupabaseLearningStore
#     não persiste nada e, como `priorState` saiu do contrato, a Sessão Guiada
#     trava em diagnose. Regressão dura.
#   - 032 sem código: o handler antigo escreve topic_mastery com o client do
#     usuário, que a 032 acabou de revogar → o chat para de registrar domínio.
#   Por isso: migration primeiro, deploy imediatamente depois, sem intervalo.
#
# NÃO reaplica 027–031. Não reseta banco. Não apaga dado real.
# Os validadores criam usuários temporários próprios e os removem no fim.
# Segredos são lidos com entrada oculta e nunca impressos.

set -o pipefail
cd ~/Documents/Claude/Projects/Atenis || exit 1
export PATH="$HOME/.local/node/bin:$PATH"

SRV=""
cleanup() {
  [[ -n "$SRV" ]] && kill "$SRV" 2>/dev/null
  node scripts/temp-student.mjs destroy >/dev/null 2>&1
  unset DATABASE_URL
}
trap cleanup EXIT INT TERM

MIG_RES="SKIP"; DEPLOY_RES="SKIP"; P0_RES="SKIP"; ADAPT_RES="SKIP"
P0_LOG=$(mktemp); ADAPT_LOG=$(mktemp)

# ─────────── 1. pré-checagens locais ───────────
print "\n===== 1/5 CHECKS LOCAIS ====="
npx tsc --noEmit || { print "tsc FALHOU — abortando antes de tocar em produção."; exit 1; }
print "tsc: 0 erros"
npx vitest run 2>&1 | tail -4 || { print "vitest FALHOU — abortando."; exit 1; }
npx next build > /tmp/shipbuild.txt 2>&1 || { print "build FALHOU:"; tail -20 /tmp/shipbuild.txt; exit 1; }
print "build: ok"

# ─────────── 2. migration 032 ───────────
print "\n===== 2/5 MIGRATION 032 ====="
print -n "DATABASE_URL (URI mode): "; read -s DBURL; echo
[[ -z "$DBURL" ]] && { print "ERRO: DATABASE_URL vazia."; exit 1; }
printf '%s' "$DBURL" | grep -q 'dpjgmdfddjwuryivgdap' || {
  print "ERRO: DATABASE_URL não referencia dpjgmdfddjwuryivgdap. Abortando."
  unset DBURL; exit 1
}
export DATABASE_URL="$DBURL"; unset DBURL

if node scripts/run-migrations.mjs 032_adaptive_evidence.sql; then
  MIG_RES="PASS"
else
  MIG_RES="FAIL"
  print "\n*** 032 FALHOU. Deploy NÃO será feito (código depende dela). ***"
  unset DATABASE_URL
  print "\nMIGRATION_032: FAIL"; print "V1 STATUS: NOT READY"
  exit 1
fi
unset DATABASE_URL

# ─────────── 3. deploy de produção ───────────
print "\n===== 3/5 DEPLOY PRODUÇÃO ====="
if npx vercel deploy --prod --yes 2>&1 | tail -6; then
  # `vercel deploy` pode sair 0 e ainda ter falhado; confirma pelo estado.
  if npx vercel ls --prod 2>/dev/null | grep -q "● Ready"; then
    DEPLOY_RES="PASS"
  else
    DEPLOY_RES="FAIL"
  fi
else
  DEPLOY_RES="FAIL"
fi
print "deploy: $DEPLOY_RES"

# ─────────── 4. os 7 invariantes P0 contra produção ───────────
print "\n===== 4/5 INVARIANTES P0 (produção) ====="
node scripts/temp-student.mjs create || { print "ERRO criando aluno temporário"; exit 1; }
EMAIL=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("/tmp/p0cred.json")).email)')
PW=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("/tmp/p0cred.json")).password)')
ATENIS_BASE_URL="https://www.atenis.com.br" \
ATENIS_STUDENT_EMAIL="$EMAIL" \
P_DAVI_STU="$PW" \
  node scripts/verify-v1-p0.mjs > "$P0_LOG" 2>&1
P0_EXIT=$?
cat "$P0_LOG"
[[ $P0_EXIT -eq 0 ]] && P0_RES="PASS" || P0_RES="FAIL"
node scripts/temp-student.mjs destroy >/dev/null 2>&1

# ─────────── 5. ciclo adaptativo ───────────
print "\n===== 5/5 CICLO ADAPTATIVO ====="
node scripts/verify-adaptive-cycle.mjs > "$ADAPT_LOG" 2>&1
ADAPT_EXIT=$?
cat "$ADAPT_LOG"
[[ $ADAPT_EXIT -eq 0 ]] && ADAPT_RES="PASS" || ADAPT_RES="FAIL"

# ─────────── relatório ───────────
print "\n================================"
print "ATENIS V1 — FECHAMENTO"
print "================================\n"
print "MIGRATION_032:    $MIG_RES"
print "DEPLOY_PRODUCAO:  $DEPLOY_RES"
print ""
for n in CHAT_AUTH ROLE_ESCALATION PROFILE_PRIVILEGED_FIELDS PLAN_DIRECT_ADVANCE PLAN_IDEMPOTENCY PLAN_CONCURRENCY PLAN_FINAL_DAY; do
  st="SKIP"
  grep -qE "^${n}[[:space:]]+PASS" "$P0_LOG" 2>/dev/null && st="PASS"
  grep -qE "^${n}[[:space:]]+FAIL" "$P0_LOG" 2>/dev/null && st="FAIL"
  print "P0 ${n}: ${st}"
done
print ""
for n in MASTERY_NOT_CLIENT_WRITABLE CLIENT_CANNOT_CLAIM_CORRECT CLIENT_EVIDENCE_KEY_STRIPPED \
         STUDENT_CANNOT_READ_OTHER_MODEL STUDENT_CANNOT_WRITE_OTHER_MODEL \
         STUDENT_CANNOT_READ_OTHER_SESSION_STATE SESSION_STATE_NOT_CLIENT_WRITABLE \
         EVIDENCE_PERSISTS_AND_MOVES_MODEL EVIDENCE_REPLAY_IS_IDEMPOTENT \
         MODEL_RESPONDS_TO_CORRECT_ANSWER MODEL_SHAPE_FEEDS_RECOMMENDATION \
         PLAN_WEAK_AREAS_DERIVABLE_FROM_DB STAFF_CAN_READ_STUDENT_MODEL; do
  st="SKIP"
  grep -qE "^PASS  ${n}" "$ADAPT_LOG" 2>/dev/null && st="PASS"
  grep -qE "^FAIL  ${n}" "$ADAPT_LOG" 2>/dev/null && st="FAIL"
  print "ADAPT ${n}: ${st}"
done
rm -f "$P0_LOG" "$ADAPT_LOG"

print ""
if [[ "$MIG_RES" == "PASS" && "$DEPLOY_RES" == "PASS" && "$P0_RES" == "PASS" && "$ADAPT_RES" == "PASS" ]]; then
  print "V1 STATUS: READY"
  exit 0
else
  print "V1 STATUS: NOT READY"
  exit 1
fi
