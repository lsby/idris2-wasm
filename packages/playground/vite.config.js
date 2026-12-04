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

// 游乐场的版本就是主包的版本。
const 版本 = JSON.parse(readFileSync(new URL('../core/package.json', import.meta.url), 'utf8')).version

// 构建时把运行资源（Wasm、标准库 TTC 与源码、代码生成支持文件）复制到输出目录的 idris2-wasm/<版本>/ 下，
// 页面通过 distUrl 指向它。目录带版本号：这些文件名固定，发布新版本后浏览器不会拿缓存里的旧文件
// 配新页面。开发时直接用包里的 dist/。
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
      const 目标 = new URL(`idris2-wasm/${版本}/`, new URL(输出目录 + '/', new URL('.', import.meta.url)))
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
  define: { __IDRIS2_WASM_VERSION__: JSON.stringify(版本) },
  plugins: [复制运行资源()],
})
