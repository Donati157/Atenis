#!/bin/zsh
# scripts/apply-and-verify-v1-p0-fix.sh
#
# Aplica SOMENTE a migration 031 (correção da ambiguidade de plan_id na RPC
# advance_study_plan_day) e roda de novo os 7 invariantes P0.
#
# 027, 028, 029 e 030 JÁ ESTÃO APLICADAS no banco real e NÃO são tocadas aqui.
# Não reseta banco, não reaplica histórico, não faz deploy, não apaga dados
# reais. O verificador cria e apaga apenas os próprios planos temporários.
#
# Segredos (DATABASE_URL e senha do aluno) são lidos com entrada oculta e
# nunca impressos.

set -o pipefail

cd ~/Documents/Claude/Projects/Atenis || exit 1
export PATH="$HOME/.local/node/bin:$PATH"

SRV=""
cleanup() {
  [[ -n "$SRV" ]] && kill "$SRV" 2>/dev/null
  unset DATABASE_URL P_DAVI_STU
}
trap cleanup EXIT INT TERM

# ---------- DATABASE_URL (oculta) ----------
print -n "DATABASE_URL (URI mode): "; read -s DBURL; echo
[[ -z "$DBURL" ]] && { print "ERRO: DATABASE_URL vazia."; exit 1; }
printf '%s' "$DBURL" | grep -q 'dpjgmdfddjwuryivgdap' || {
  print "ERRO: DATABASE_URL nao referencia o projeto dpjgmdfddjwuryivgdap. Abortando."
  unset DBURL
  exit 1
}
export DATABASE_URL="$DBURL"; unset DBURL

# ---------- aplica SOMENTE a 031 ----------
MIG=031_fix_advance_plan_rpc.sql
MRES="FAIL"
print "\n>>> aplicando $MIG (027-030 NAO sao reaplicadas)"
if node scripts/run-migrations.mjs "$MIG"; then
  MRES="PASS"
else
  print "\n*** FALHOU: $MIG -- parando. Verificador nao sera executado. ***"
  unset DATABASE_URL
  print "\nMIGRATION_031: FAIL"
  print "RESULTADO_FINAL: FAIL"
  exit 1
fi
unset DATABASE_URL

# ---------- verificação dos 7 invariantes ----------
print -n "\nSenha da conta student: "; read -s PSTU; echo
[[ -z "$PSTU" ]] && { print "ERRO: senha vazia."; exit 1; }
export P_DAVI_STU="$PSTU"; unset PSTU

VERIFY_EXIT=99; VLOG=$(mktemp)

print "\n>>> build local (nao e deploy)"
BLOG=$(mktemp)
if npx next build > "$BLOG" 2>&1; then
  npx next start -p 3141 > /dev/null 2>&1 &
  SRV=$!
  for i in {1..45}; do curl -s -o /dev/null http://localhost:3141/ && break; sleep 1; done
  print ">>> rodando verificador\n"
  ATENIS_BASE_URL="http://localhost:3141" node scripts/verify-v1-p0.mjs > "$VLOG" 2>&1
  VERIFY_EXIT=$?
  kill "$SRV" 2>/dev/null; wait "$SRV" 2>/dev/null; SRV=""
else
  print "ERRO: next build falhou."; tail -20 "$BLOG"
fi
rm -f "$BLOG"; unset P_DAVI_STU
cat "$VLOG"

# ---------- relatorio consolidado ----------
print "\n================================"
print "ATENIS V1 — P0 VALIDATION (FIX)"
print "================================\n"
print "MIGRATION_031: ${MRES}"
print ""
INV_OK=1
for n in CHAT_AUTH ROLE_ESCALATION PROFILE_PRIVILEGED_FIELDS PLAN_DIRECT_ADVANCE PLAN_IDEMPOTENCY PLAN_CONCURRENCY PLAN_FINAL_DAY; do
  st="SKIP"
  if [[ -s "$VLOG" ]]; then
    grep -qE "^${n}[[:space:]]+PASS" "$VLOG" && st="PASS"
    grep -qE "^${n}[[:space:]]+FAIL" "$VLOG" && st="FAIL"
  fi
  [[ "$st" != "PASS" ]] && INV_OK=0
  print "${n}: ${st}"
done
rm -f "$VLOG"
print ""
if [[ "$MRES" == "PASS" && $INV_OK -eq 1 && $VERIFY_EXIT -eq 0 ]]; then
  print "RESULTADO_FINAL: PASS"
  exit 0
else
  print "RESULTADO_FINAL: FAIL"
  exit 1
fi
