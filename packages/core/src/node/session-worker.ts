// Node 会话工作线程：启动一个常驻的 Idris 实例，直到宿主关闭通道或终止线程。
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { 创建接收器, 创建标准输入 } from '../session/channel.js'
import { type 文件系统, 挂载JS支持文件, 挂载标准库 } from './mount.js'
import { type 工作线程消息, 创建文件应用器, 创建输出处理, 工作目录 } from '../session/runtime.js'

type Wasm模块 = { FS: 文件系统; callMain: (参数: string[]) => number }
type 工厂选项 = {
  noInitialRun: boolean
  locateFile: (文件: string) => string
  stdin: () => number | null
  print: (行: string) => void
  printErr: (行: string) => void
  onExit: (代码: number) => void
}

async function 执行(): Promise<void> {
  let 端口 = parentPort
  if (端口 === null) throw new Error('The session must run in a worker')
  let { channel: 通道 } = workerData as { channel: SharedArrayBuffer }
  let 发送 = (消息: 工作线程消息): void => 端口.postMessage(消息)
  let 运行目录 = fileURLToPath(new URL('../../dist/', import.meta.url))
  let require = createRequire(import.meta.url)
  let 创建模块 = require(path.join(运行目录, 'chez.cjs')) as (选项: 工厂选项) => Promise<Wasm模块>
  if (typeof 创建模块 !== 'function') throw new Error('Chez Wasm factory is missing')
  let 输出处理 = 创建输出处理(发送)
  let 应用文件: (写入: Record<string, string>, 删除: string[]) => void = (): void => {}
  let 模块 = await 创建模块({
    noInitialRun: true,
    locateFile: (文件): string => path.join(运行目录, 文件),
    stdin: 创建标准输入(创建接收器(通道), (写入, 删除): void => 应用文件(写入, 删除)),
    print: 输出处理.print,
    printErr: 输出处理.printErr,
    onExit: (代码): void => 发送({ kind: 'exit', code: 代码 }),
  })
  应用文件 = 创建文件应用器(模块.FS)
  if ((await 挂载标准库(模块.FS, path.join(运行目录, 'lib'))) === 0)
    throw new Error('No standard-library TTC files were found')
  await 挂载JS支持文件(模块.FS, path.join(运行目录, 'support', 'js'))
  模块.FS.mkdirTree(工作目录)
  模块.FS.chdir(工作目录)
  // callMain 在通道关闭前不会返回。
  let 返回码 = 模块.callMain(['-q', '-b', '/petite.boot', '-b', '/checker.boot', '/lib', '--serve'])
  发送({ kind: 'exit', code: 返回码 })
}

void 执行().catch((错误: unknown): void => {
  parentPort?.postMessage({
    kind: 'fatal',
    message: 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误),
  })
})
