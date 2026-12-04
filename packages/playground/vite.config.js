import { readFileSync } from 'node:fs'
import { cp, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// Idris 运行在使用 SharedArrayBuffer 的 Worker 里，页面必须跨源隔离。
// 开发服务器直接发响应头；部署到 GitHub Pages 时由 public/coi-serviceworker.js 补上。
const 隔离头 = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

// 游乐场的版本就是主包的版本。CI 在 dev 分支上构建开发版（IDRIS2_WASM_CHANNEL=dev，
// IDRIS2_WASM_COMMIT=<提交>），部署到 /dev/；其余构建是正式版，部署到 /main/。
const 版本 = JSON.parse(readFileSync(new URL('../core/package.json', import.meta.url), 'utf8')).version
const 通道 = process.env.IDRIS2_WASM_CHANNEL === 'dev' ? 'dev' : 'main'
const 提交 = /^[0-9a-f]{7,40}$/.test(process.env.IDRIS2_WASM_COMMIT ?? '') ? process.env.IDRIS2_WASM_COMMIT : null
if (通道 === 'dev' && 提交 === null) throw new Error('A dev build needs IDRIS2_WASM_COMMIT')

// 构建时把运行资源（Wasm、标准库 TTC 与源码、代码生成支持文件）复制到输出目录的 idris2-wasm/<目录>/ 下，
// 页面通过 distUrl 指向它。正式版的目录是版本号，开发版是 dev-<提交>：这些文件名固定，目录随版本或
// 提交变化，更新后浏览器不会拿缓存里的旧文件配新页面。开发时直接用包里的 dist/。
const 运行时目录 = 通道 === 'dev' ? `dev-${提交.slice(0, 12)}` : 版本
const 构建信息 = { channel: 通道, version: 版本, commit: 提交, runtimeDir: 运行时目录 }
const 运行资源 = ['chez.cjs', 'chez.wasm', 'chez.data', 'build-info.json', 'lib', 'src', 'support']

function 复制运行资源() {
  let 输出目录
  return {
    name: 'copy-idris2-wasm-dist',
    apply: 'build',
    configResolved(配置) {
      输出目录 = 配置.build.outDir
    },
    async closeBundle() {
      const 来源 = fileURLToPath(new URL('../core/dist/', import.meta.url))
      const 目标 = new URL(`idris2-wasm/${运行时目录}/`, new URL(输出目录 + '/', new URL('.', import.meta.url)))
      await mkdir(目标, { recursive: true })
      for (const 名称 of 运行资源) await cp(来源 + 名称, fileURLToPath(new URL(名称, 目标)), { recursive: true })
    },
  }
}

export default defineConfig({
  base: './',
  server: { headers: 隔离头, fs: { allow: ['../..'] } },
  preview: { headers: 隔离头 },
  build: { target: 'es2022', chunkSizeWarningLimit: 8000 },
  // 包自带 Wasm 运行时和经典 Worker 脚本，不要预打包。
  optimizeDeps: { exclude: ['@lsby/idris2-wasm'] },
  define: { __PLAYGROUND_BUILD__: JSON.stringify(构建信息) },
  plugins: [复制运行资源()],
})
