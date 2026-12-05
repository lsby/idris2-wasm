import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const toolsDir = path.dirname(fileURLToPath(import.meta.url))
const coreDir = path.resolve(toolsDir, '..')

function toWslPath(windowsPath) {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(windowsPath)
  if (match === null) {
    throw new Error(`无法将路径转换为 WSL 路径: ${windowsPath}`)
  }
  const drive = match[1].toLowerCase()
  const rest = match[2].replace(/\\/g, '/')
  return `/mnt/${drive}/${rest}`
}

if (process.platform === 'win32') {
  const wslCoreDir = toWslPath(coreDir).replace(/'/g, "'\\''")
  console.log('检测到 Windows 环境，正在自动通过 WSL 执行 Wasm 构建...')
  const result = spawnSync('wsl', ['bash', '-lc', `cd '${wslCoreDir}' && bash scripts/build.sh`], {
    stdio: 'inherit',
  })
  if (result.error !== undefined) {
    console.error(`无法启动 WSL: ${result.error.message}`)
    console.error('请确认已安装并启用 WSL（Windows Subsystem for Linux）。')
    process.exit(1)
  }
  process.exit(result.status ?? 1)
}

const result = spawnSync('bash', ['scripts/build.sh'], { cwd: coreDir, stdio: 'inherit' })
if (result.error !== undefined) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
