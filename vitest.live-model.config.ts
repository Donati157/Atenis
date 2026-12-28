// Validação com MODELO REAL (custa créditos do AI Gateway): fora do `npm test`.
//   ATENIS_LIVE_MODEL=1 npm run test:live-model
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const rootDir = fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, "")

export default defineConfig({
  resolve: { alias: { "@": rootDir } },
  test: {
    include: ["test/live-model/**/*.live.ts"],
    environment: "node",
    globals: false,
    sequence: { shuffle: false },
    fileParallelism: false,
    testTimeout: 3_600_000,
    hookTimeout: 60_000,
  },
})
