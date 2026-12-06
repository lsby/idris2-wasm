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

/**
 * 面板（求值、运行）是 VS Code 的 webview：内容在 assets/ 下 index.html 与 fake.html 两层 iframe 里，
 * 由 webview 自己的 service worker 管着（作用域 assets/，比 coi-serviceworker.js 更具体，所以它优先）。
 * 那个 worker 只处理 vscode-resource 等跨源请求，同源请求直接走网络；GitHub Pages 不带 COOP/COEP，
 * 跨源隔离的页面就拒绝显示这两层 iframe（“拒绝连接”）。开发服务器给所有响应都发了这些头，所以只在部署后出现。
 * 构建时在 webview 的 service worker 末尾追加一个处理器，给同源响应补上和 coi-serviceworker.js 一样的头。
 * Idris 的 Worker 脚本也在 assets/ 下，同样归这个 worker 管，所以 .cjs 的类型修正也要照搬。
 * 原来的处理器只对跨源请求调用 respondWith，所以两者不会冲突。
 */
function webviewIsolationHeaders(): Plugin {
  const 追加 = `
;sw.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return
  if (new URL(request.url).origin !== sw.origin) return
  event.respondWith(fetch(request).then((response) => {
    if (response.status === 0) return response
    const headers = new Headers(response.headers)
    headers.set('Cross-Origin-Opener-Policy', 'same-origin')
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
    headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
    if (new URL(request.url).pathname.endsWith('.cjs')) headers.set('Content-Type', 'text/javascript')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }).catch(() => Response.error()))
})
`
  return {
    name: 'webview-isolation-headers',
    apply: 'build',
    generateBundle(_options, bundle) {
      let 找到 = 0
      for (const 文件 of Object.values(bundle)) {
        if (文件.type !== 'asset' || !/(^|\/)service-worker-[^/]*\.js$/.test(文件.fileName)) continue
        const 源码 = typeof 文件.source === 'string' ? 文件.source : new TextDecoder().decode(文件.source)
        if (!源码.includes('resourceBaseAuthority')) continue
        文件.source = 源码 + 追加
        找到++
      }
      if (找到 !== 1) this.error(`expected one VS Code webview service worker in the bundle, found ${找到}`)
    },
  }
}

/**
 * Vite 6 构建时会把 `const { a, b } = await import('x')` 改写成只取用到的导出，但它没看到后面还跟着
 * `.then(n => n.main)`：textmate 后台分词拿到的变成 `{ a, b }.main`，也就是 undefined，控制台报
 * “Cannot destructure property 'applyStateStackDiff'”，语法高亮的后台分词失败。
 * 构建前把这一处改成 `(await import('x')).main`，就不再匹配 Vite 的改写规则。
 */
function fixTextMateDynamicImport(): Plugin {
  const 原文 = /await import\('@codingame\/monaco-vscode-api\/_virtual\/main'\)\.then\(function \(n\) \{ return n\.main; \}\)/g
  return {
    name: 'fix-textmate-dynamic-import',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('textMateWorkerTokenizerController')) return null
      const 改后 = code.replace(原文, "(await import('@codingame/monaco-vscode-api/_virtual/main')).main")
      if (改后 === code) this.error('textMateWorkerTokenizerController no longer matches the dynamic import pattern')
      return { code: 改后, map: null }
    },
  }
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
  plugins: [copyIdrisRuntimeAssets(), webviewIsolationHeaders(), fixTextMateDynamicImport()],
})
