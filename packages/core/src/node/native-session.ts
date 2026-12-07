// 原生 Chez 上的常驻会话：与 Wasm 会话运行同一份检查器（同一提交的 Idris 与 Chez，同一个 Checker.idr），
// 只是检查器在原生 Chez 子进程里执行，源文件写在真实的临时目录中。宿主端的 IdrisSession 完全相同。
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { 创建异步接收器 } from '../session/channel.js'
import { type 会话文件系统, 创建文件应用器, 创建输出处理 } from '../session/runtime.js'
import { IdrisSession, type SessionOptions } from '../session/session.js'

/** 构建脚本写入原生运行时目录的说明，用于核对版本与文件完整性。 */
type 原生构建信息 = {
  machine: string
  idris: { version: string; revision: string }
  chez: { version: string; revision: string }
  optimizeLevel: number
  files: Record<string, string>
}

type Wasm构建信息 = { idris: { version: string; revision: string }; chez: { version: string; revision: string } }

let 运行目录 = fileURLToPath(new URL('../../dist/', import.meta.url))

/** 当前平台对应的 Chez 机器类型（带线程）；没有原生构建的平台为 null。 */
export function nativeMachineType(): string | null {
  let 表: Record<string, string> = {
    'linux-x64': 'ta6le',
    'linux-arm64': 'tarm64le',
    'darwin-x64': 'ta6osx',
    'darwin-arm64': 'tarm64osx',
    'win32-x64': 'ta6nt',
  }
  return 表[`${process.platform}-${process.arch}`] ?? null
}

/**
 * 当前平台的原生运行时 npm 包（例如 `@lsby/idris2-wasm-native-linux-x64`），版本与本包相同；没有发布的平台为 null。
 * 使用方把它列为可选依赖，解析它的 package.json，把旁边的 runtime 目录交给 createNativeSession。
 */
export function nativeRuntimePackage(): string | null {
  let 表: Record<string, string> = { 'linux-x64': 'linux-x64', 'linux-arm64': 'linux-arm64', 'win32-x64': 'win32-x64' }
  let 平台 = 表[`${process.platform}-${process.arch}`]
  return 平台 === undefined ? null : `@lsby/idris2-wasm-native-${平台}`
}

/** 本包 dist 中的原生运行时目录（源码构建时由 build-native-checker.sh 生成）；没有时为 null。 */
export function findNativeRuntime(): string | null {
  let 机器 = nativeMachineType()
  if (机器 === null) return null
  let 目录 = path.join(运行目录, 'chez-native', 机器)
  return existsSync(path.join(目录, 'build-info.json')) === true ? 目录 : null
}

let 已核对 = new Map<string, 原生构建信息>()

/**
 * 核对原生运行时：机器类型与当前平台一致，Idris 与 Chez 的提交与 Wasm 运行时相同，每个文件的 SHA-256 与构建记录一致。
 * 任何一项不符都直接报错，不退回其他运行时。每个目录在进程内只核对一次。
 */
function 核对运行时(目录: string): 原生构建信息 {
  let 已有 = 已核对.get(目录)
  if (已有 !== undefined) return 已有
  let 信息 = JSON.parse(readFileSync(path.join(目录, 'build-info.json'), 'utf8')) as 原生构建信息
  let 机器 = nativeMachineType()
  if (信息.machine !== 机器) throw new Error(`Native runtime is for ${信息.machine}, this platform needs ${机器 ?? 'none'}`)
  if (信息.optimizeLevel !== 2) throw new Error(`Native runtime was compiled at optimize-level ${信息.optimizeLevel}, expected 2`)
  let Wasm信息 = JSON.parse(readFileSync(path.join(运行目录, 'build-info.json'), 'utf8')) as Wasm构建信息
  for (let 组件 of ['idris', 'chez'] as const) {
    if (信息[组件].revision !== Wasm信息[组件].revision || 信息[组件].version !== Wasm信息[组件].version)
      throw new Error(
        `Native ${组件} ${信息[组件].version} (${信息[组件].revision}) differs from the Wasm runtime's ${Wasm信息[组件].version} (${Wasm信息[组件].revision})`,
      )
  }
  // 来自平台包时，包版本必须与本包完全相同。
  let 包文件 = path.join(目录, '..', 'package.json')
  if (existsSync(包文件) === true) {
    let 平台包 = JSON.parse(readFileSync(包文件, 'utf8')) as { name?: string; version?: string }
    if (平台包.name?.startsWith('@lsby/idris2-wasm-native-') === true) {
      let 本包 = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
      if (平台包.version !== 本包.version)
        throw new Error(`${平台包.name} ${平台包.version ?? ''} does not match @lsby/idris2-wasm ${本包.version}`)
    }
  }
  let 实际文件 = 列出文件(目录).filter((文件): boolean => 文件 !== 'build-info.json')
  let 记录文件 = Object.keys(信息.files)
  if (实际文件.length !== 记录文件.length || 实际文件.some((文件): boolean => Object.hasOwn(信息.files, 文件) === false))
    throw new Error('Native runtime files do not match its build record')
  for (let [文件, 摘要] of Object.entries(信息.files)) {
    let 实际 = createHash('sha256')
      .update(readFileSync(path.join(目录, ...文件.split('/'))))
      .digest('hex')
    if (实际 !== 摘要) throw new Error(`Native runtime file was modified: ${文件}`)
  }
  已核对.set(目录, 信息)
  return 信息
}

function 列出文件(目录: string, 相对 = ''): string[] {
  let 结果: string[] = []
  for (let 项 of readdirSync(path.join(目录, 相对), { withFileTypes: true })) {
    let 路径 = 相对 === '' ? 项.name : `${相对}/${项.name}`
    if (项.isDirectory() === true) 结果.push(...列出文件(目录, 路径))
    else 结果.push(路径)
  }
  return 结果.sort()
}

/** 真实文件系统上的会话文件操作，与 Wasm 虚拟文件系统的语义相同。 */
let 真实文件系统: 会话文件系统 = {
  mkdirTree: (目录): void => {
    mkdirSync(目录, { recursive: true })
  },
  writeFile: (路径, 内容): void => {
    writeFileSync(路径, 内容)
  },
  unlink: (路径): void => {
    unlinkSync(路径)
  },
  readdir: (路径): string[] => readdirSync(路径),
}

type 可引用 = { ref: () => void; unref: () => void }

function 设置引用(对象: unknown, 活跃: boolean): void {
  let 目标 = 对象 as Partial<可引用> | null
  if (目标 === null || typeof 目标.ref !== 'function' || typeof 目标.unref !== 'function') return
  if (活跃 === true) 目标.ref()
  else 目标.unref()
}

/**
 * 新建一个原生会话。runtimeDirectory 缺省时使用随包提供的当前平台运行时；没有时报错，由调用方决定是否改用 Wasm 会话。
 * 检查器以子进程运行在独立的临时目录中，标准库直接链接到包内的 TTC，会话结束或实例重启时删除临时目录。
 */
export function createNativeSession(options: SessionOptions & { runtimeDirectory?: string } = {}): IdrisSession {
  let { runtimeDirectory, ...会话选项 } = options
  let 目录 = runtimeDirectory ?? findNativeRuntime()
  if (目录 === null) throw new Error(`No native Idris runtime for ${process.platform}-${process.arch}`)
  let 信息 = 核对运行时(目录)
  let Chez目录 = path.join(目录, 'chez')
  let 启动文件目录 = path.join(Chez目录, 'lib', 'csv10.4.1', 信息.machine)
  let 检查器目录 = path.join(目录, 'checker')
  let 可执行文件 = path.join(Chez目录, 'bin', process.platform === 'win32' ? 'scheme.exe' : 'scheme')

  return new IdrisSession((通道, 收到, 出错) => {
    let 临时目录 = mkdtempSync(path.join(tmpdir(), 'idris2-native-'))
    let 库目录 = path.join(临时目录, 'lib')
    let 工作目录 = path.join(临时目录, 'work')
    let 输出目录 = path.join(临时目录, 'out')
    let 清理 = (): void => {
      rmSync(临时目录, { recursive: true, force: true })
    }
    let 子进程: ChildProcess
    try {
      mkdirSync(库目录)
      mkdirSync(工作目录)
      mkdirSync(输出目录)
      // 与 Wasm 会话挂载的 /lib 相同：Prelude 与 Base 的 TTC，以及代码生成用的 JavaScript 支持文件。
      symlinkSync(path.join(运行目录, 'lib', 'prelude-0.8.0'), path.join(库目录, 'prelude-0.8.0'), 'junction')
      symlinkSync(path.join(运行目录, 'lib', 'base-0.8.0'), path.join(库目录, 'base-0.8.0'), 'junction')
      symlinkSync(path.join(运行目录, 'support'), path.join(库目录, 'support'), 'junction')
      // 包管理器打包时不一定保留可执行权限（pnpm pack 会去掉），在实例自己的临时目录里放一份已核对过的副本并设为可执行。
      // Windows 不需要可执行位，直接使用包内的文件。
      let 进程文件 = 可执行文件
      if (process.platform !== 'win32') {
        进程文件 = path.join(临时目录, 'scheme')
        copyFileSync(可执行文件, 进程文件)
        chmodSync(进程文件, 0o755)
      }
      // Windows 按 PATH 查找 libidris2_support.dll。环境变量名不分大小写，沿用已有的写法（通常是 Path），
      // 否则复制出的环境里会同时出现 Path 与 PATH，子进程拿到哪一个不确定。
      let 库路径变量 =
        process.platform === 'win32'
          ? (Object.keys(process.env).find((名称): boolean => 名称.toUpperCase() === 'PATH') ?? 'PATH')
          : process.platform === 'darwin'
            ? 'DYLD_LIBRARY_PATH'
            : 'LD_LIBRARY_PATH'
      let 原值 = process.env[库路径变量]
      子进程 = spawn(
        进程文件,
        [
          '-q',
          '-b',
          path.join(启动文件目录, 'petite.boot'),
          '-b',
          path.join(启动文件目录, 'scheme.boot'),
          '--libdirs',
          检查器目录,
          '--program',
          path.join(检查器目录, 'mainprog.so'),
          库目录,
          '--serve',
        ],
        {
          cwd: 工作目录,
          env: {
            ...process.env,
            [库路径变量]: 原值 === undefined ? 检查器目录 : 检查器目录 + path.delimiter + 原值,
            // 代码生成写到会话自己的临时目录（Wasm 运行时写在虚拟文件系统的 /out）。
            AXIOM_OUTPUT_DIR: 输出目录,
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )
    } catch (错误) {
      清理()
      throw 错误
    }
    let { stdin: 标准输入, stdout: 标准输出, stderr: 标准错误 } = 子进程
    if (标准输入 === null || 标准输出 === null || 标准错误 === null) {
      子进程.kill('SIGKILL')
      清理()
      throw new Error('The native checker was started without pipes')
    }
    let 已结束 = false
    let 输出处理 = 创建输出处理(收到)
    createInterface({ input: 标准输出, crlfDelay: Infinity }).on('line', 输出处理.print)
    // 最近的错误输出：检查器异常退出时一并报告，否则只有一个退出码，无从判断原因。
    let 最近错误输出: string[] = []
    createInterface({ input: 标准错误, crlfDelay: Infinity }).on('line', (行): void => {
      最近错误输出 = [...最近错误输出.slice(-19), 行]
      输出处理.printErr(行)
    })
    let 主动终止 = false
    子进程.on('error', (错误): void => {
      已结束 = true
      清理()
      出错(错误)
    })
    子进程.on('exit', (代码, 信号): void => {
      已结束 = true
      清理()
      if (主动终止 === false && 代码 !== 0) {
        let 详情 = 最近错误输出.length === 0 ? '(no stderr output)' : 最近错误输出.join('\n')
        收到({ kind: 'fatal', message: `native checker exited (${代码 ?? 信号 ?? 'unknown'}): ${详情}` })
        return
      }
      收到({ kind: 'exit', code: 代码 ?? (信号 === null ? -1 : 128) })
    })

    // 宿主经共享内存通道发来的消息：文件更新写进临时目录，请求行交给检查器。
    let 接收 = 创建异步接收器(通道)
    let 应用文件 = 创建文件应用器(真实文件系统, 工作目录.split(path.sep).join('/'))
    // 子进程随时可能退出（由事件回调置位），每次等到消息后都要重新读取。
    let 子进程已结束 = (): boolean => 已结束
    let 转发 = async (): Promise<void> => {
      while (子进程已结束() === false) {
        let 消息 = await 接收()
        if (子进程已结束() === true) return
        if (消息.kind === 'files') 应用文件(消息.write, 消息.remove)
        else if (消息.kind === 'line') 标准输入.write(消息.text + '\n')
        else 标准输入.end('\n')
      }
    }
    void 转发().catch((错误: unknown): void => {
      出错(错误 instanceof Error ? 错误 : new Error(String(错误)))
    })

    let 设置活跃 = (活跃: boolean): void => {
      for (let 对象 of [子进程, 标准输入, 标准输出, 标准错误]) 设置引用(对象, 活跃)
    }
    // 空闲时不阻止进程退出；有请求在执行时才保持引用。
    设置活跃(false)
    return {
      终止: async (): Promise<void> => {
        if (已结束 === true) return
        let 已退出 = new Promise<void>((完成): void => {
          子进程.once('exit', (): void => 完成())
        })
        // 等待退出期间保持引用，否则空闲时被取消引用的子进程不会让 Node 等到它退出。
        设置活跃(true)
        主动终止 = true
        子进程.kill('SIGKILL')
        await 已退出
      },
      设置活跃,
    }
  }, 会话选项)
}
