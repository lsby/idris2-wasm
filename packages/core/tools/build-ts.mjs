import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const toolsDir = path.dirname(fileURLToPath(import.meta.url))
const coreDir = path.resolve(toolsDir, '..')
const preflightOnly = process.argv.includes('--preflight')

function toWslPath(windowsPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath)
  if (match === null) return null
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`
}

if (preflightOnly === false) {
  const required = ['chez.cjs', 'chez.wasm', 'chez.data']
  const distDir = path.join(coreDir, 'dist')
  const missing = required.filter((file) => existsSync(path.join(distDir, file)) === false)
  if (missing.length > 0) {
    console.error(`错误：未检测到 Wasm 运行时产物（缺少 ${missing.map((f) => `dist/${f}`).join('、')}）。`)
    console.error('请先执行 pnpm run build:wasm（或 pnpm run build:all）生成 dist/ 后再运行 build:ts。')
    process.exit(1)
  }
}

if (process.platform === 'win32') {
  const tscCmd = path.join(coreDir, 'node_modules', '.bin', 'tsc.cmd')
  const tscPosix = path.join(coreDir, 'node_modules', '.bin', 'tsc')
  if (existsSync(tscCmd)) {
    if (preflightOnly) process.exit(0)
    const result = spawnSync(tscCmd, ['-p', 'tsconfig.json'], { cwd: coreDir, stdio: 'inherit', shell: true })
    process.exit(result.status ?? 1)
  }
  if (existsSync(tscPosix)) {
    const wslCoreDir = toWslPath(coreDir)?.replace(/'/g, "'\\''")
    if (wslCoreDir !== undefined) {
      const cmd = preflightOnly
        ? `cd '${wslCoreDir}' && command -v node >/dev/null 2>&1 && test -f node_modules/typescript/bin/tsc`
        : `cd '${wslCoreDir}' && node node_modules/typescript/bin/tsc -p tsconfig.json`
      if (preflightOnly === false) {
        console.log('检测到 WSL 安装的 node_modules，正在通过 WSL 执行 TypeScript 编译...')
      }
      const result = spawnSync('wsl', ['bash', '-lc', cmd], { stdio: 'inherit' })
      if (result.error === undefined && (result.status ?? 1) === 0) {
        process.exit(0)
      }
    }
  }
  console.error('错误：未检测到可用的 tsc（node_modules/.bin/tsc.cmd 不存在，且无法通过 WSL 运行）。')
  console.error('请在 Windows 终端先执行一次 pnpm install，然后再运行。')
  process.exit(1)
}

if (preflightOnly) {
  const tscBin = path.join(coreDir, 'node_modules', '.bin', 'tsc')
  if (existsSync(tscBin) === false) {
    console.error('错误：未检测到 node_modules/.bin/tsc，请先执行 pnpm install。')
    process.exit(1)
  }
  process.exit(0)
}

const result = spawnSync(path.join(coreDir, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.json'], {
  cwd: coreDir,
  stdio: 'inherit',
})
if (result.error !== undefined) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
