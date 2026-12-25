import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

// Fase 1 precisa do alias `@/` que a app usa via tsconfig.paths, pra que
// route handlers de Next possam ser importados diretamente nos testes.
const rootUrl = new URL(".", import.meta.url)
const rootDir = fileURLToPath(rootUrl)

export default defineConfig({
  resolve: {
    alias: {
      "@": rootDir.replace(/\/$/, ""),
    },
  },
  test: {
    // test/vnext = runtime pedagógico; test/security = invariantes P0.
    include: ["test/**/*.test.ts"],
    environment: "node",
    globals: false,
    sequence: { shuffle: false },
    // Toda execução grava um JSON com resultado por teste em .test-results/
    // (fora do Git) — se uma falha intermitente aparecer, o nome do teste e a
    // mensagem ficam registrados. `npm run test:repeat -- N` roda N vezes e
    // resume os testes instáveis. Sem `retry`: repetir esconderia a falha.
    reporters: ["default", "json"],
    outputFile: { json: `.test-results/vitest-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.json` },
  },
})
