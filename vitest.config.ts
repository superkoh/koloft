import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

const OUTLASTS_SPEC_WAITFOR_BUDGETS_MS = 25000

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@core': resolve(__dirname, 'src/core'),
      '@plugins': resolve(__dirname, 'src/plugins'),
      '@agents': resolve(__dirname, 'src/agents'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      // PLATFORM§21
      '@xterm/headless': resolve(
        __dirname,
        'node_modules/@xterm/headless/lib-headless/xterm-headless.mjs'
      )
    }
  },
  test: {
    environment: 'node',
    include: ['test/unit/**/*.test.{ts,tsx}'],
    setupFiles: ['test/unit/setup/pollingFsWatch.ts'],
    execArgv: ['--experimental-sqlite'],
    // PLATFORM§65
    env: { ELECTRON_OVERRIDE_DIST_PATH: resolve(__dirname, 'test/unit/no-electron-binary') },
    testTimeout: OUTLASTS_SPEC_WAITFOR_BUDGETS_MS,
    hookTimeout: OUTLASTS_SPEC_WAITFOR_BUDGETS_MS
  }
})
