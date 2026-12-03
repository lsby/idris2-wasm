// 浏览器会话工作线程。以经典 Worker 加载（importScripts 需要），共用模块通过动态 import 引入，
// 所以本文件不能有顶层 import/export。
//
// 启动消息：{ channel: SharedArrayBuffer, distUrl: string }，distUrl 指向包内 dist/ 目录（以 / 结尾）。

type 浏览器文件系统 = {
  mkdirTree: (目录: string) => void
  writeFile: (路径: string, 内容: string | Uint8Array) => void
  unlink: (路径: string) => void
  readdir: (路径: string) => string[]
  chdir: (目录: string) => void
}
type 浏览器模块 = { FS: 浏览器文件系统; callMain: (参数: string[]) => number }
type 浏览器工作线程环境 = {
  importScripts: (...地址: string[]) => void
  postMessage: (消息: unknown) => void
  onmessage: ((事件: { data: unknown }) => void) | null
  createChezChecker?: (选项: Record<string, unknown>) => Promise<浏览器模块>
}

{
  let 环境 = globalThis as unknown as 浏览器工作线程环境

  async function 下载(地址: string): Promise<Uint8Array> {
    let 响应 = await fetch(地址)
    if (响应.ok === false) throw new Error(`Cannot fetch ${地址}: ${响应.status}`)
    return new Uint8Array(await 响应.arrayBuffer())
  }

  async function 启动(通道: SharedArrayBuffer, 发行目录: string): Promise<void> {
    let 通道模块 = await import('./channel.js')
    let 运行时 = await import('./session-runtime.js')
    let 发送 = (消息: unknown): void => 环境.postMessage(消息)
    环境.importScripts(发行目录 + 'chez.cjs')
    let 创建模块 = 环境.createChezChecker
    if (typeof 创建模块 !== 'function') throw new Error('Chez Wasm factory is missing')
    // 并行下载标准库和代码生成支持文件。
    let 清单 = JSON.parse(new TextDecoder().decode(await 下载(发行目录 + 'build-info.json'))) as {
      files: { path: string }[]
    }
    let 需要 = 清单.files
      .map((项): string => 项.path)
      .filter((路径): boolean => (路径.startsWith('lib/') && 路径.endsWith('.ttc')) || 路径.startsWith('support/js/'))
    if (需要.some((路径): boolean => 路径.startsWith('lib/')) === false)
      throw new Error('No standard-library TTC files were found')
    let 内容 = await Promise.all(需要.map((路径): Promise<Uint8Array> => 下载(发行目录 + 路径)))
    let 输出处理 = 运行时.创建输出处理(发送)
    let 应用文件: (写入: Record<string, string>, 删除: string[]) => void = (): void => {}
    let 模块 = await 创建模块({
      noInitialRun: true,
      // pthread 的 Worker 要加载 chez.cjs 本身，而不是当前这个脚本。
      mainScriptUrlOrBlob: 发行目录 + 'chez.cjs',
      locateFile: (文件: string): string => 发行目录 + 文件,
      stdin: 通道模块.创建标准输入(通道模块.创建接收器(通道), (写入, 删除): void => 应用文件(写入, 删除)),
      print: 输出处理.print,
      printErr: 输出处理.printErr,
      onExit: (代码: number): void => 发送({ kind: 'exit', code: 代码 }),
    })
    应用文件 = 运行时.创建文件应用器(模块.FS)
    需要.forEach((路径, 下标): void => {
      let 目标 = '/' + 路径
      模块.FS.mkdirTree(目标.slice(0, 目标.lastIndexOf('/')))
      模块.FS.writeFile(目标, 内容[下标] ?? new Uint8Array(0))
    })
    模块.FS.mkdirTree(运行时.工作目录)
    模块.FS.chdir(运行时.工作目录)
    let 返回码 = 模块.callMain(['-q', '-b', '/petite.boot', '-b', '/checker.boot', '/lib', '--serve'])
    发送({ kind: 'exit', code: 返回码 })
  }

  环境.onmessage = (事件): void => {
    环境.onmessage = null
    let { channel: 通道, distUrl: 发行目录 } = 事件.data as { channel: SharedArrayBuffer; distUrl: string }
    启动(通道, 发行目录).catch((错误: unknown): void => {
      环境.postMessage({
        kind: 'fatal',
        message: 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误),
      })
    })
  }
}
