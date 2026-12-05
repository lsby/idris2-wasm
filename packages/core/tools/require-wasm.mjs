import { existsSync } from 'node:fs'
import path from 'node:path'

const required = ['chez.cjs', 'chez.wasm', 'chez.data']
const distDir = path.resolve('dist')
const missing = required.filter((file) => existsSync(path.join(distDir, file)) === false)

if (missing.length > 0) {
  console.error(`错误：未检测到 Wasm 运行时产物（缺少 ${missing.map((f) => `dist/${f}`).join('、')}）。`)
  console.error('请先在 Linux 或 WSL 中执行 pnpm run build:wasm（或 pnpm run build:all）生成 dist/ 后再运行 build:ts。')
  process.exit(1)
}
