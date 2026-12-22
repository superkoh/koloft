import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { build, type Plugin, type Rollup } from 'vite'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@core': resolve(__dirname, 'src/core'),
  '@plugins': resolve(__dirname, 'src/plugins'),
  '@agents': resolve(__dirname, 'src/agents'),
  '@renderer': resolve(__dirname, 'src/renderer/src')
}

// ADR-0061
const terminalHostInOneFile: Plugin = {
  name: 'terminal-host-in-one-file',
  async generateBundle() {
    const built = (await build({
      configFile: false,
      logLevel: 'warn',
      resolve: { alias },
      build: {
        write: false,
        ssr: resolve(__dirname, 'src/main/terminals/hostProgram.ts'),
        rollupOptions: { output: { format: 'cjs' } }
      }
    })) as Rollup.RollupOutput
    this.emitFile({ type: 'asset', fileName: 'terminalHost.js', source: built.output[0].code })
  }
}

const license = { fileName: '.vite/license.json' }

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), terminalHostInOneFile],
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
