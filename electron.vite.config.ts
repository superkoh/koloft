import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { oneNodeFile } from './scripts/oneNodeFile'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@core': resolve(__dirname, 'src/core'),
  '@plugins': resolve(__dirname, 'src/plugins'),
  '@agents': resolve(__dirname, 'src/agents'),
  '@renderer': resolve(__dirname, 'src/renderer/src')
}

const inOneFile = (fileName: string, entry: string): Plugin => ({
  name: `${fileName}-in-one-file`,
  async generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName,
      source: await oneNodeFile(resolve(__dirname, entry), alias)
    })
  }
})

const license = { fileName: '.vite/license.json' }

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin(),
      // ADR-0061
      inOneFile('terminalHost.js', 'src/main/terminals/hostProgram.ts'),
      inOneFile('usageScanWorker.js', 'src/main/usageScanWorker.ts')
    ],
    build: {
      license,
      rollupOptions: {
        input: {
          boot: resolve(__dirname, 'src/main/boot.ts'),
          index: resolve(__dirname, 'src/main/index.ts')
        }
      }
    },
    resolve: {
      alias: {
        ...alias,
        // PLATFORM§21
        '@xterm/headless': resolve(
          __dirname,
          'node_modules/@xterm/headless/lib-headless/xterm-headless.mjs'
        )
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias },
    build: {
      license,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          guest: resolve(__dirname, 'src/preload/guest.ts'),
          extAlias: resolve(__dirname, 'src/preload/extAlias.ts')
        }
      }
    }
  },
  renderer: {
    resolve: { alias },
    build: {
      license,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          signInBar: resolve(__dirname, 'src/renderer/sign-in-bar.html')
        }
      }
    },
    worker: { format: 'es' },
    plugins: [react()]
  }
})
