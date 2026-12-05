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

  // 边下载边累计字节数，节流后报告进度。
  let 已下载 = 0
  let 总量 = 0
  let 上次报告 = 0
  function 报告进度(强制: boolean): void {
    let 现在 = Date.now()
    if (强制 === false && 现在 - 上次报告 < 200) return
    上次报告 = 现在
    环境.postMessage({ kind: 'progress', loaded: 已下载, total: Math.max(总量, 已下载) })
  }

  class HTTP错误 extends Error {}

  // 限制并发：一次发出上百个请求在慢速或不稳定的网络上容易整体失败。
  let 空位 = 6
  let 排队: (() => void)[] = []
  async function 下载(地址: string): Promise<Uint8Array> {
    if (空位 === 0) await new Promise<void>((继续): void => void 排队.push(继续))
    else 空位 -= 1
    try {
      // 网络错误重试几次，每次重新下载整个文件（失败那次的字节从进度里扣掉）。
      for (let 次数 = 1; ; 次数++) {
        let 本次 = { 字节: 0 }
        try {
          return await 下载一次(地址, 本次)
        } catch (错误) {
          已下载 -= 本次.字节
          if (错误 instanceof HTTP错误 || 次数 >= 4) throw 错误
          await new Promise((继续): void => void setTimeout(继续, 1000 * 次数))
        }
      }
    } finally {
      let 下一个 = 排队.shift()
      if (下一个 !== undefined) 下一个()
      else 空位 += 1
    }
  }

  async function 下载一次(地址: string, 本次: { 字节: number }): Promise<Uint8Array> {
    let 响应 = await fetch(地址)
    if (响应.ok === false) throw new HTTP错误(`Cannot fetch ${地址}: ${响应.status}`)
    if (响应.body === null) {
      let 内容 = new Uint8Array(await 响应.arrayBuffer())
      本次.字节 += 内容.length
      已下载 += 内容.length
      报告进度(false)
      return 内容
    }
    let 块: Uint8Array[] = []
    let 读取器 = 响应.body.getReader()
    for (;;) {
      let { done: 完成, value: 值 } = await 读取器.read()
      if (完成 || 值 === undefined) break
      块.push(值)
      本次.字节 += 值.length
      已下载 += 值.length
      报告进度(false)
    }
    let 内容 = new Uint8Array(本次.字节)
    let 偏移 = 0
    for (let 项 of 块) {
      内容.set(项, 偏移)
      偏移 += 项.length
    }
    return 内容
  }

  async function 启动(通道: SharedArrayBuffer, 发行目录: string): Promise<void> {
    let 通道模块 = await import('../session/channel.js')
    let 运行时 = await import('../session/runtime.js')
    let 发送 = (消息: unknown): void => 环境.postMessage(消息)
    环境.importScripts(发行目录 + 'chez.cjs')
    let 创建模块 = 环境.createChezChecker
    if (typeof 创建模块 !== 'function') throw new Error('Chez Wasm factory is missing')
    // 自己下载 Wasm、启动镜像、标准库和代码生成支持文件（并行），以便报告进度；
    // Wasm 和启动镜像再交给 Emscripten（wasmBinary、getPreloadedPackage），不重复下载。
    let 清单 = JSON.parse(new TextDecoder().decode(await 下载(发行目录 + 'build-info.json'))) as {
      files: { path: string; bytes?: number }[]
    }
    let 需要 = 清单.files
      .map((项): string => 项.path)
      .filter((路径): boolean => (路径.startsWith('lib/') && 路径.endsWith('.ttc')) || 路径.startsWith('support/js/'))
    if (需要.some((路径): boolean => 路径.startsWith('lib/')) === false)
      throw new Error('No standard-library TTC files were found')
    let 运行文件 = ['chez.wasm', 'chez.data']
    let 大小 = new Map(清单.files.map((项): [string, number] => [项.path, 项.bytes ?? 0]))
    已下载 = 0
    总量 = [...运行文件, ...需要].reduce((和, 路径): number => 和 + (大小.get(路径) ?? 0), 0)
    报告进度(true)
    let [二进制, 启动镜像, ...内容] = await Promise.all(
      [...运行文件, ...需要].map((路径): Promise<Uint8Array> => 下载(发行目录 + 路径)),
    )
    报告进度(true)
    let 输出处理 = 运行时.创建输出处理(发送)
    let 应用文件: (写入: Record<string, string>, 删除: string[]) => void = (): void => {}
    let 模块 = await 创建模块({
      noInitialRun: true,
      // pthread 的 Worker 要加载 chez.cjs 本身，而不是当前这个脚本。
      mainScriptUrlOrBlob: 发行目录 + 'chez.cjs',
      wasmBinary: 二进制,
      getPreloadedPackage: (): ArrayBuffer | undefined => 启动镜像?.buffer as ArrayBuffer | undefined,
      locateFile: (文件: string): string => 发行目录 + 文件,
      stdin: 通道模块.创建标准输入(通道模块.创建接收器(通道), (写入, 删除): void => 应用文件(写入, 删除)),
      print: 输出处理.print,
      printErr: 输出处理.printErr,
      onExit: (代码: number): void => 发送({ kind: 'exit', code: 代码 }),
    })
    应用文件 = 运行时.创建文件应用器(模块.FS)
    需要.forEach((路径, 下标): void => {
      // 标准库在 /lib/<包>/，JavaScript 后端的支持文件在数据目录 /lib/support/js/（与 Node 端相同）。
      let 目标 = 路径.startsWith('support/') ? '/lib/' + 路径 : '/' + 路径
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
