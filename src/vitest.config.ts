import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { dir: '../tests', include: ['**/*.test.ts'], testTimeout: 120_000, hookTimeout: 240_000, fileParallelism: false },
})
