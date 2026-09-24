#!/bin/zsh
# scripts/apply-and-verify-v1-p0.sh
#
# Fecha o P0 da V1 contra o banco real.
#
# 1. Aplica 027 -> 028 -> 029 -> 030, nessa ordem, uma por vez.
#    Para imediatamente na primeira que falhar (as seguintes NAO rodam).
# 2. Descarta DATABASE_URL do ambiente assim que as migrations terminam.
# 3. Sobe um servidor local temporario (porta 3141) so para o CHAT_AUTH
#    validar o auth gate do codigo atual. Isso NAO e deploy.
# 4. Roda scripts/verify-v1-p0.mjs, derruba o servidor e limpa os secrets.
# 5. Imprime o relatorio consolidado. Exit 0 so se TUDO passar.
#
# Segredos: DATABASE_URL e a senha do aluno sao lidos com entrada oculta
# (read -s) e nunca sao impressos. Nao reseta banco, nao reaplica migrations
# antigas, nao apaga dados reais, nao faz deploy.

set -o pipefail

cd ~/Documents/Claude/Projects/Atenis || exit 1
export PATH="$HOME/.local/node/bin:$PATH"

# ---------- DATABASE_URL (oculta) ----------
print -n "DATABASE_URL (URI mode): "; read -s DBURL; echo
[[ -z "$DBURL" ]] && { print "ERRO: DATABASE_URL vazia."; exit 1; }
printf '%s' "$DBURL" | grep -q 'dpjgmdfddjwuryivgdap' || {
  print "ERRO: DATABASE_URL nao referencia o projeto dpjgmdfddjwuryivgdap. Abortando."
  unset DBURL
  exit 1
}
export DATABASE_URL="$DBURL"; unset DBURL

# ---------- migrations, em ordem, fail-fast ----------
MIGS=(027_study_plan_advance.sql 028_signup_intent_single_use.sql 029_profile_privilege_guard.sql 030_plan_day_guard.sql)
typeset -A MRES; for m in $MIGS; do MRES[$m]="SKIP"; done
MIG_OK=1
for m in $MIGS; do
  print "\n>>> aplicando $m"
  if node scripts/run-migrations.mjs "$m"; then
    MRES[$m]="PASS"
  else
    MRES[$m]="FAIL"; MIG_OK=0
    print "\n*** FALHOU: $m -- parando. As migrations seguintes NAO foram aplicadas. ***"
    break
  fi
done
unset DATABASE_URL

# ---------- verificacao dos invariantes ----------
VERIFY_EXIT=99; VLOG=$(mktemp)
if [[ $MIG_OK -eq 1 ]]; then
  print -n "\nSenha da conta student: "; read -s PSTU; echo
  [[ -z "$PSTU" ]] && { print "ERRO: senha vazia."; rm -f "$VLOG"; exit 1; }
  export P_DAVI_STU="$PSTU"; unset PSTU

  print "\n>>> build local (nao e deploy)"
  BLOG=$(mktemp)
  if npx next build > "$BLOG" 2>&1; then
    npx next start -p 3141 > /dev/null 2>&1 &
    SRV=$!
    for i in {1..45}; do curl -s -o /dev/null http://localhost:3141/ && break; sleep 1; done
    print ">>> rodando verificador\n"
    ATENIS_BASE_URL="http://localhost:3141" node scripts/verify-v1-p0.mjs > "$VLOG" 2>&1
    VERIFY_EXIT=$?
    kill $SRV 2>/dev/null; wait $SRV 2>/dev/null
  else
    print "ERRO: next build falhou."; tail -20 "$BLOG"
  fi
  rm -f "$BLOG"; unset P_DAVI_STU
  cat "$VLOG"
fi

# ---------- relatorio consolidado ----------
print "\n================================"
print "ATENIS V1 — P0 VALIDATION"
print "================================\n"
for m in $MIGS; do print "MIGRATION_${m%%_*}: ${MRES[$m]}"; done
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
if [[ $MIG_OK -eq 1 && $INV_OK -eq 1 && $VERIFY_EXIT -eq 0 ]]; then
  print "RESULTADO_FINAL: PASS"
  exit 0
else
  print "RESULTADO_FINAL: FAIL"
  exit 1
fi
