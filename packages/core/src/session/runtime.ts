// 会话工作线程内部的逻辑（Node 与浏览器通用）：解析 Idris 的输出协议，把文件更新写进虚拟文件系统。

export type 工作线程消息 =
  | { kind: 'ready' }
  | {
      kind: 'response'
      id: number | null
      ok: boolean
      result?: unknown
      error?: string
      /** 本次请求期间 Idris 打印的普通输出（如构建进度、错误原文）。 */
      output: string
      stderr: string
    }
  | { kind: 'exit'; code: number }
  | { kind: 'fatal'; message: string }
  /** 浏览器工作线程下载运行时和标准库的进度（字节）。 */
  | { kind: 'progress'; loaded: number; total: number }

export type 会话文件系统 = {
  mkdirTree: (目录: string) => void
  writeFile: (路径: string, 内容: string | Uint8Array) => void
  unlink: (路径: string) => void
  readdir: (路径: string) => string[]
}

export const 工作目录 = '/work'

/** 把文件更新写进 根目录（默认是 Wasm 虚拟文件系统的工作目录；原生检查器使用真实的临时目录）。 */
export function 创建文件应用器(
  文件系统: 会话文件系统,
  根目录: string = 工作目录,
): (写入: Record<string, string>, 删除: string[]) => void {
  return (写入, 删除): void => {
    let 尝试删除 = (目标: string): void => {
      try {
        文件系统.unlink(目标)
      } catch {
        // 文件本来就不存在。
      }
    }
    let 版本目录: string[] = []
    try {
      版本目录 = 文件系统.readdir(根目录 + '/build/ttc').filter((名称): boolean => 名称 !== '.' && 名称 !== '..')
    } catch {
      // 还没有构建过。
    }
    for (let 路径 of 删除) {
      尝试删除(根目录 + '/' + 路径)
      // 同时删除构建产物，否则 Idris 会把残留的 TTC 当作库模块继续导入。
      let 模块 = 路径.replace(/\.idr$/, '')
      for (let 版本 of 版本目录)
        for (let 后缀 of ['.ttc', '.ttm']) 尝试删除(`${根目录}/build/ttc/${版本}/${模块}${后缀}`)
    }
    for (let [路径, 内容] of Object.entries(写入)) {
      let 目标 = 根目录 + '/' + 路径
      文件系统.mkdirTree(目标.slice(0, 目标.lastIndexOf('/')))
      文件系统.writeFile(目标, 内容)
    }
  }
}

export function 创建输出处理(发送: (消息: 工作线程消息) => void): {
  print: (行: string) => void
  printErr: (行: string) => void
} {
  let 输出: string[] = []
  let 错误输出: string[] = []
  return {
    print: (行): void => {
      if (行 === 'AXIOM_READY') {
        输出 = []
        错误输出 = []
        发送({ kind: 'ready' })
      } else if (行.startsWith('AXIOM_RESPONSE ') === true) {
        let 回答 = JSON.parse(行.slice(15)) as { id: number | null; ok: boolean; result?: unknown; error?: string }
        发送({ kind: 'response', ...回答, output: 输出.join('\n'), stderr: 错误输出.join('\n') })
        输出 = []
        错误输出 = []
      } else 输出.push(行)
    },
    printErr: (行): void => {
      错误输出.push(行)
    },
  }
}
