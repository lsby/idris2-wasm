import fs from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import importMetaUrlPlugin from '@codingame/esbuild-import-meta-url-plugin'

type EsbuildPlugin = NonNullable<
  NonNullable<NonNullable<Parameters<typeof defineConfig>[0]>['optimizeDeps']>['esbuildOptions']
>['plugins'] extends (infer P)[] | undefined
  ? P
  : never

// Idris 运行在使用 SharedArrayBuffer 的 Worker 里，页面必须跨源隔离。
// 开发服务器直接发响应头；部署到 GitHub Pages 时由 public/coi-serviceworker.js 补上。
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

// 游乐场的版本就是主包的版本。CI 在 dev 分支上构建开发版（IDRIS2_WASM_CHANNEL=dev，
// IDRIS2_WASM_COMMIT=<提交>），部署到 /dev/；其余构建是正式版，部署到 /main/。
const corePkg = JSON.parse(fs.readFileSync(new URL('../core/package.json', import.meta.url), 'utf8')) as {
  version: string
}
const channel = process.env.IDRIS2_WASM_CHANNEL === 'dev' ? 'dev' : 'main'
const commit = /^[0-9a-f]{7,40}$/.test(process.env.IDRIS2_WASM_COMMIT ?? '')
  ? (process.env.IDRIS2_WASM_COMMIT as string)
  : null
if (channel === 'dev' && commit === null) throw new Error('A dev build needs IDRIS2_WASM_COMMIT')

// 构建时把运行资源（Wasm、标准库 TTC 与源码、代码生成支持文件）复制到输出目录的 idris2-wasm/<目录>/ 下，
// 页面通过 distUrl 指向它。正式版的目录是版本号，开发版是 dev-<提交>：这些文件名固定，目录随版本或
// 提交变化，更新后浏览器不会拿缓存里的旧文件配新页面。开发时直接用包里的 dist/。
const runtimeDir = channel === 'dev' && commit !== null ? `dev-${commit.slice(0, 12)}` : corePkg.version
const buildInfo = { channel, version: corePkg.version, commit, runtimeDir }
const runtimeAssets = ['chez.cjs', 'chez.wasm', 'chez.data', 'build-info.json', 'lib', 'src', 'support']

function copyIdrisRuntimeAssets(): Plugin {
  let outDir = 'dist'
  return {
    name: 'copy-idris2-wasm-dist',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
    },
    async closeBundle() {
      const srcBase = fileURLToPath(new URL('../core/dist/', import.meta.url))
      const dstBase = new URL(`idris2-wasm/${runtimeDir}/`, new URL(outDir + '/', new URL('.', import.meta.url)))
      await mkdir(dstBase, { recursive: true })
      for (const name of runtimeAssets) {
        await cp(path.join(srcBase, name), fileURLToPath(new URL(name, dstBase)), { recursive: true })
      }
    },
  }
}

/**
 * `@vscode/diff` uses `new URL('worker.js?esm', import.meta.url)` without a leading `./`,
 * which `@codingame/esbuild-import-meta-url-plugin` passes to `import-meta-resolve` as a bare package name.
 * Resolve relative URLs inside `@vscode/diff/dist` directly against the file's directory before `importMetaUrlPlugin` runs.
 */
const vscodeDiffImportMetaUrlPlugin: EsbuildPlugin = {
  name: 'vscode-diff-import-meta-url',
  setup(build) {
    build.onLoad({ filter: /[\\/]@vscode[\\/]diff[\\/]dist[\\/].*\.js$/, namespace: 'file' }, (args) => {
      const code = fs.readFileSync(args.path, 'utf8')
      const dir = path.dirname(args.path)
      const rewritten = code.replace(
        /\bnew\s+URL\s*\(\s*('[^']+'|"[^"]+"|`[^`]+`)\s*,\s*import\.meta\.url\s*(?:,\s*)?\)/g,
        (_match, rawSpec: string) => {
          const spec = rawSpec.slice(1, -1).split('?')[0]
          const resolved = path.resolve(dir, spec)
          return `new URL(${JSON.stringify(resolved)}, import.meta.url)`
        },
      )
      return { contents: rewritten }
    })
  },
}

export default defineConfig({
  base: './',
  resolve: {
    dedupe: ['vscode', 'monaco-editor'],
  },
  server: {
    headers: isolationHeaders,
    fs: { allow: ['../..'] },
  },
  preview: {
    headers: isolationHeaders,
  },
  optimizeDeps: {
    exclude: ['@lsby/idris2-wasm'],
    esbuildOptions: {
      plugins: [vscodeDiffImportMetaUrlPlugin, importMetaUrlPlugin],
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 8000,
  },
  define: {
    __PLAYGROUND_BUILD__: JSON.stringify(buildInfo),
  },
  plugins: [copyIdrisRuntimeAssets()],
})
