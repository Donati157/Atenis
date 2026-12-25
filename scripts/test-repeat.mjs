// Roda a suíte N vezes (padrão 10) e resume testes INSTÁVEIS: os que
// passaram em alguma rodada e falharam em outra, com a primeira mensagem de
// erro. Cada rodada também fica em .test-results/vitest-*.json.
//
//   npm run test:repeat -- 20
//   npm run test:repeat -- 20 test/conformance   (filtro opcional)
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs"

const N = Number(process.argv[2] ?? 10)
const filters = process.argv.slice(3)
const dir = ".test-results"
mkdirSync(dir, { recursive: true })
const sha = (() => { try { return execFileSync("git", ["rev-parse", "HEAD"]).toString().trim() } catch { return null } })()
const stats = new Map() // fullName → { file, pass, fail, firstError }
const runs = []

for (let i = 1; i <= N; i++) {
  const out = `${dir}/repeat-${Date.now()}-${i}.json`
  try {
    execFileSync("npx", ["vitest", "run", "--reporter=json", `--outputFile=${out}`, ...filters], { stdio: "ignore" })
  } catch {
    /* falha de teste sai com código ≠ 0; o JSON tem o detalhe */
  }
  let d
  try { d = JSON.parse(readFileSync(out, "utf8")) } catch { runs.push({ i, error: "sem JSON" }); continue }
  runs.push({ i, passed: d.numPassedTests, failed: d.numFailedTests })
  for (const f of d.testResults) for (const a of f.assertionResults) {
    if (a.status !== "passed" && a.status !== "failed") continue
    const s = stats.get(a.fullName) ?? { file: f.name.replace(process.cwd() + "/", ""), pass: 0, fail: 0, firstError: null }
    if (a.status === "passed") s.pass++
    else { s.fail++; s.firstError ??= (a.failureMessages?.[0] ?? "").slice(0, 800) }
    stats.set(a.fullName, s)
  }
  console.log(`rodada ${i}/${N}: ${d.numPassedTests} ok, ${d.numFailedTests} falha(s)`)
}

const unstable = [...stats].filter(([, s]) => s.fail > 0 && s.pass > 0).map(([name, s]) => ({ name, ...s }))
const alwaysFail = [...stats].filter(([, s]) => s.fail > 0 && s.pass === 0).map(([name, s]) => ({ name, ...s }))
const summary = { at: new Date().toISOString(), commit: sha, rounds: N, filters, runs, unstable, alwaysFail }
writeFileSync(`${dir}/flaky-summary.json`, JSON.stringify(summary, null, 1))
appendFileSync(`${dir}/history.jsonl`, JSON.stringify({ at: summary.at, commit: sha, rounds: N, unstable: unstable.map((u) => u.name), alwaysFail: alwaysFail.map((u) => u.name) }) + "\n")
console.log(`\ninstáveis: ${unstable.length} · sempre falham: ${alwaysFail.length} → ${dir}/flaky-summary.json`)
for (const u of [...unstable, ...alwaysFail]) console.log(` - [${u.pass}✓/${u.fail}✗] ${u.file} › ${u.name}\n   ${u.firstError?.split("\n")[0]}`)
process.exit(unstable.length || alwaysFail.length ? 1 : 0)
