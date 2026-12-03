import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import type { CheckOptions, CheckResult, Diagnostic } from './index.js'

type 文件系统 = {
  mkdirTree: (目录: string) => void
  writeFile: (路径: string, 内容: string | Uint8Array) => void
  readFile: (路径: string, 选项: { encoding: 'utf8' }) => string
  chdir: (目录: string) => void
}
type Wasm模块 = { FS: 文件系统; callMain: (参数: string[]) => number }
type 工厂选项 = {
  noInitialRun: boolean
  locateFile: (文件: string) => string
  print: (行: string) => void
  printErr: (行: string) => void
  onExit: (代码: number) => void
}

async function 挂载标准库(文件系统: 文件系统, 目录: string, 相对目录 = ''): Promise<number> {
  let 数量 = 0
  for (let 项 of await readdir(path.join(目录, 相对目录), { withFileTypes: true })) {
    let 相对路径 = path.posix.join(相对目录, 项.name)
    if (项.isDirectory() === true) 数量 += await 挂载标准库(文件系统, 目录, 相对路径)
    else if (项.name.endsWith('.ttc') === true) {
      let 目标 = '/lib/' + 相对路径
      文件系统.mkdirTree(path.posix.dirname(目标))
      文件系统.writeFile(目标, await readFile(path.join(目录, 相对路径)))
      数量 += 1
    }
  }
  return 数量
}

async function 挂载JS支持文件(文件系统: 文件系统, 目录: string): Promise<void> {
  let 名称列表 = (await readdir(目录)).filter((名称): boolean => 名称.endsWith('.js'))
  if (名称列表.includes('support.js') === false) throw new Error('JavaScript support files were not found')
  文件系统.mkdirTree('/lib/support/js')
  for (let 名称 of 名称列表) 文件系统.writeFile('/lib/support/js/' + 名称, await readFile(path.join(目录, 名称)))
}

type 原始诊断 = {
  phase: Diagnostic['phase']
  severity: 'error'
  message: string
  location: { file: string | null; start: [number, number]; end: [number, number] } | null
}

// Idris 位置为 0 起始，转换为与其可读输出一致的 1 起始。
function 转换诊断(原始: 原始诊断): Diagnostic {
  let 位置 = 原始.location
  return {
    phase: 原始.phase,
    severity: 原始.severity,
    message: 原始.message,
    location:
      位置 === null
        ? null
        : {
            file: 位置.file === null ? null : 位置.file.replace(/^(\.\/)+/, ''),
            line: 位置.start[0] + 1,
            column: 位置.start[1] + 1,
            endLine: 位置.end[0] + 1,
            endColumn: 位置.end[1] + 1,
          },
  }
}

async function 执行(): Promise<void> {
  if (parentPort === null) throw new Error('The checker must run in a worker')
  // 参数在公开入口校验，并通过 Node structured clone 传入。
  let 选项 = workerData as CheckOptions
  let 运行目录 = fileURLToPath(new URL('../dist/', import.meta.url))
  let require = createRequire(import.meta.url)
  // Emscripten 生成的 CommonJS 工厂没有 TypeScript 声明。
  let 创建模块 = require(path.join(运行目录, 'chez.cjs')) as (选项: 工厂选项) => Promise<Wasm模块>
  if (typeof 创建模块 !== 'function') throw new Error('Chez Wasm factory is missing')
  let stdout: string[] = []
  let stderr: string[] = []
  let 退出码: number | undefined
  let 模块 = await 创建模块({
    noInitialRun: true,
    locateFile: (文件): string => path.join(运行目录, 文件),
    print: (行): void => {
      stdout.push(行)
    },
    printErr: (行): void => {
      stderr.push(行)
    },
    onExit: (代码): void => {
      退出码 = 代码
    },
  })
  let 标准库数量 = await 挂载标准库(模块.FS, path.join(运行目录, 'lib'))
  if (标准库数量 === 0) throw new Error('No standard-library TTC files were found')
  if (选项.emit !== undefined) await 挂载JS支持文件(模块.FS, path.join(运行目录, 'support', 'js'))
  for (let [路径, 内容] of Object.entries(选项.libraries ?? {})) {
    let 目标 = '/lib/' + 路径
    模块.FS.mkdirTree(path.posix.dirname(目标))
    模块.FS.writeFile(目标, 内容)
  }
  模块.FS.mkdirTree('/work')
  模块.FS.chdir('/work')
  for (let [路径, 内容] of Object.entries(选项.files)) {
    模块.FS.mkdirTree(path.posix.dirname('/work/' + 路径))
    模块.FS.writeFile('/work/' + 路径, 内容)
  }
  let 参数 = ['-q', '-b', '/petite.boot', '-b', '/checker.boot', '/lib', 选项.entry]
  if (选项.emit !== undefined) 参数.push(选项.emit, 'main.js')
  let 返回码 = 模块.callMain(参数)
  let 代码 = 退出码 ?? 返回码
  if (代码 !== 0 && 代码 !== 1) throw new Error(`Chez runtime failed (${代码}): ${stderr.join('\n')}`)
  let 诊断: Diagnostic[] = []
  let 输出路径: string | undefined
  let 可读行: string[] = []
  for (let 行 of stdout) {
    if (行.startsWith('AXIOM_DIAGNOSTIC ') === true) 诊断.push(转换诊断(JSON.parse(行.slice(17)) as 原始诊断))
    else if (行.startsWith('AXIOM_OUTPUT ') === true) 输出路径 = 行.slice(13)
    else 可读行.push(行)
  }
  let 输出 = 可读行.join('\n')
  if (代码 === 1 && (输出.includes('Error:') === false || 诊断.length === 0))
    throw new Error(`Checker failed without an Idris diagnostic: ${stderr.join('\n')}\n${输出}`)
  if (代码 === 0 && 输出.includes('AXIOM_CHECK_ACCEPTED') === false)
    throw new Error('Checker exited successfully without its acceptance marker')
  if (代码 === 0 && 选项.emit !== undefined && 输出路径 === undefined)
    throw new Error('Checker exited successfully without generated code')
  let 结果: CheckResult = {
    accepted: 代码 === 0,
    exitCode: 代码,
    stdout: 输出,
    stderr: stderr.join('\n'),
    diagnostics: 诊断,
  }
  if (代码 === 0 && 输出路径 !== undefined) 结果.javascript = 模块.FS.readFile(输出路径, { encoding: 'utf8' })
  process.exitCode = 0
  parentPort.postMessage(结果)
}

void 执行().catch((错误: unknown): void => {
  setImmediate((): void => {
    throw 错误
  })
})
