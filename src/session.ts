// 常驻会话的宿主端（Node 与浏览器通用）。具体的工作线程由各环境的入口提供。
import { 创建发送器, 创建通道, type 通道消息 } from './channel.js'
import {
  type DefinitionTarget,
  type HoleInfo,
  type HoverInfo,
  type SemanticToken,
  type SourcePosition,
  转换位置参数,
  转换高亮,
  转换定义,
  转换洞,
  转换悬停,
} from './query-types.js'
import { type Diagnostic, type 原始诊断, 校验路径, 转换诊断 } from './shared.js'
import type { 工作线程消息 } from './session-runtime.js'

export type SessionOptions = {
  /** Limit for one request; the instance is restarted when exceeded. Defaults to 30 seconds. */
  timeoutMs?: number
  /** Limit for starting the instance and loading the standard library. Defaults to 60 seconds. */
  startupTimeoutMs?: number
}

export type LoadResult = {
  /** Structured errors; empty when the module and its imports check. */
  diagnostics: Diagnostic[]
  /** Idris's readable output for this load (build progress, full error text, warnings). */
  output: string
}

/** 各环境提供：启动一个工作线程并把通道交给它。 */
export type 启动工作线程 = (
  通道: SharedArrayBuffer,
  收到: (消息: 工作线程消息) => void,
  出错: (错误: Error) => void,
) => {
  终止: () => Promise<void>
  /** 有请求在执行时为 true。Node 用它决定工作线程是否阻止进程退出。 */
  设置活跃?: (活跃: boolean) => void
}

type 实例 = {
  发送: (消息: 通道消息) => Promise<void>
  终止: () => Promise<void>
  设置活跃: (活跃: boolean) => void
  就绪: Promise<void>
  等待中: Map<number, { 完成: (消息: 工作线程消息 & { kind: 'response' }) => void; 失败: (错误: Error) => void }>
}

function 转义(文本: string): string {
  return '"' + 文本.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

function 校验限时(值: number, 名称: string): number {
  if (Number.isSafeInteger(值) === false || 值 <= 0 || 值 > 2147483647)
    throw new Error(`${名称} must be a positive integer no greater than 2147483647`)
  return 值
}

export class IdrisSession {
  #启动: 启动工作线程
  #限时: number
  #启动限时: number
  #文件 = new Map<string, string>()
  #实例: 实例 | null = null
  #队尾: Promise<unknown> = Promise.resolve()
  #编号 = 0
  #已关闭 = false
  /** 当前实例里加载的入口，以及加载后文件是否改动过。查询前据此决定是否自动重新加载。 */
  #已加载: string | null = null
  #已过期 = false

  constructor(启动: 启动工作线程, 选项: SessionOptions = {}) {
    this.#启动 = 启动
    this.#限时 = 校验限时(选项.timeoutMs ?? 30000, 'timeoutMs')
    this.#启动限时 = 校验限时(选项.startupTimeoutMs ?? 60000, 'startupTimeoutMs')
  }

  /** Start the instance now instead of on the first request. */
  async start(): Promise<void> {
    await this.#排队(async (): Promise<void> => {
      await this.#确保实例()
    })
  }

  /** Add or replace source files. Paths are relative and must end in `.idr`. */
  async setFiles(files: Readonly<Record<string, string>>): Promise<void> {
    let 写入: Record<string, string> = {}
    for (let [路径, 内容] of Object.entries(files)) {
      校验路径(路径)
      if (路径.endsWith('.idr') === false || typeof 内容 !== 'string') throw new Error(`Invalid source file: ${路径}`)
      写入[路径] = 内容
    }
    await this.#排队(async (): Promise<void> => {
      for (let [路径, 内容] of Object.entries(写入)) this.#文件.set(路径, 内容)
      this.#已过期 = true
      if (this.#实例 !== null) await this.#实例.发送({ kind: 'files', write: 写入, remove: [] })
    })
  }

  async removeFiles(paths: readonly string[]): Promise<void> {
    for (let 路径 of paths) 校验路径(路径)
    await this.#排队(async (): Promise<void> => {
      for (let 路径 of paths) this.#文件.delete(路径)
      this.#已过期 = true
      if (this.#实例 !== null) await this.#实例.发送({ kind: 'files', write: {}, remove: [...paths] })
    })
  }

  /** Type check a module and everything it imports. Unchanged imports are reused from the previous load. */
  async load(entry: string): Promise<LoadResult> {
    校验路径(entry)
    return await this.#排队((): Promise<LoadResult> => this.#加载(entry))
  }

  /**
   * The name under a position and its type (and documentation for globals); null when there is
   * no name there. Queries load `file` first if it is not the loaded module or files changed since.
   */
  async typeAt(file: string, position: SourcePosition): Promise<HoverInfo | null> {
    let [行, 列] = 转换位置参数(position)
    return 转换悬停((await this.#查询(file, `(:type-at ${转义(file)} ${行} ${列})`)) as Parameters<typeof 转换悬停>[0])
  }

  /** Where the name under a position is defined. Several targets when the name is ambiguous. */
  async definition(file: string, position: SourcePosition): Promise<DefinitionTarget[]> {
    let [行, 列] = 转换位置参数(position)
    return 转换定义(
      (await this.#查询(file, `(:definition ${转义(file)} ${行} ${列})`)) as Parameters<typeof 转换定义>[0],
    )
  }

  /** Holes (`?name`) in the module, with their goal types and the variables in scope. */
  async holes(file: string): Promise<HoleInfo[]> {
    let 全部 = 转换洞((await this.#查询(file, '(:holes)')) as Parameters<typeof 转换洞>[0])
    // 定义检查失败时，Idris 会把该声明当作洞继续（错误恢复），它不对应源码里的 ?名字，去掉。
    return 全部.filter((洞): boolean => {
      let 位置 = 洞.location
      if (位置 === null || 位置.file === null) return true
      let 行 = (this.#文件.get(位置.file) ?? '').split('\n')[位置.line - 1] ?? ''
      return [...行]
        .slice(位置.column - 1)
        .join('')
        .startsWith('?')
    })
  }

  /** Semantic highlighting for the module, from Idris's own elaboration. */
  async highlight(file: string): Promise<SemanticToken[]> {
    return 转换高亮((await this.#查询(file, `(:highlight ${转义(file)})`)) as Parameters<typeof 转换高亮>[0])
  }

  /** Stop the instance. Later requests start a new one with the same files. */
  async restart(): Promise<void> {
    await this.#排队(async (): Promise<void> => {
      await this.#丢弃实例(new Error('The session was restarted'))
    })
  }

  async dispose(): Promise<void> {
    this.#已关闭 = true
    await this.#排队(async (): Promise<void> => {
      await this.#丢弃实例(new Error('The session was disposed'))
    })
  }

  async #加载(入口: string): Promise<LoadResult> {
    if (this.#文件.has(入口) === false) throw new Error(`Unknown source file: ${入口}`)
    // 先标记，加载中途失败时下次查询会重新加载。
    this.#已加载 = null
    let 回答 = await this.#请求(`(:load ${转义(入口)})`)
    this.#已加载 = 入口
    this.#已过期 = false
    let 结果 = 回答.result as { diagnostics: 原始诊断[] }
    return { diagnostics: 结果.diagnostics.map(转换诊断), output: 回答.output }
  }

  async #查询(文件: string, 命令: string): Promise<unknown> {
    校验路径(文件)
    return await this.#排队(async (): Promise<unknown> => {
      if (this.#已加载 !== 文件 || this.#已过期 === true) await this.#加载(文件)
      return (await this.#请求(命令)).result
    })
  }

  #排队<T>(任务: () => Promise<T>): Promise<T> {
    let 本次 = this.#队尾.then(任务)
    this.#队尾 = 本次.catch((): void => {})
    return 本次
  }

  async #请求(命令: string): Promise<工作线程消息 & { kind: 'response' }> {
    if (this.#已关闭 === true) throw new Error('The session was disposed')
    let 实例 = await this.#确保实例()
    let 编号 = ++this.#编号
    实例.设置活跃(true)
    let 回答 = await new Promise<工作线程消息 & { kind: 'response' }>((完成, 失败): void => {
      let 计时器 = setTimeout((): void => {
        实例.等待中.delete(编号)
        // 正在执行的命令无法中断，只能丢弃整个实例；下一个请求会重新启动。
        void this.#丢弃实例(new Error(`Idris request exceeded ${this.#限时} ms`))
        失败(new Error(`Idris request exceeded ${this.#限时} ms`))
      }, this.#限时)
      实例.等待中.set(编号, {
        完成: (消息): void => {
          clearTimeout(计时器)
          完成(消息)
        },
        失败: (错误): void => {
          clearTimeout(计时器)
          失败(错误)
        },
      })
      实例.发送({ kind: 'line', text: `(${编号} ${命令})` }).catch((错误: unknown): void => {
        实例.等待中.get(编号)?.失败(错误 instanceof Error ? 错误 : new Error(String(错误)))
      })
    }).finally((): void => 实例.设置活跃(false))
    if (回答.ok === false) throw new Error((回答.error ?? 'Idris request failed').trimEnd())
    return 回答
  }

  async #确保实例(): Promise<实例> {
    if (this.#实例 !== null) {
      await this.#实例.就绪
      return this.#实例
    }
    this.#已加载 = null
    let 通道 = 创建通道()
    let 等待中: 实例['等待中'] = new Map()
    let 就绪回调: (() => void) | undefined
    let 失败回调: ((错误: Error) => void) | undefined
    let 就绪 = new Promise<void>((完成, 失败): void => {
      就绪回调 = 完成
      失败回调 = 失败
    })
    let 结束 = (错误: Error): void => {
      失败回调?.(错误)
      for (let 项 of 等待中.values()) 项.失败(错误)
      等待中.clear()
      if (this.#实例 === 实例) this.#实例 = null
    }
    let 句柄 = this.#启动(
      通道,
      (消息): void => {
        if (消息.kind === 'ready') 就绪回调?.()
        else if (消息.kind === 'response') {
          let 项 = 消息.id === null ? undefined : 等待中.get(消息.id)
          if (消息.id !== null) 等待中.delete(消息.id)
          项?.完成(消息)
        } else if (消息.kind === 'exit') 结束(new Error(`The Idris instance exited (${消息.code})`))
        else 结束(new Error(`The Idris instance failed: ${消息.message}`))
      },
      结束,
    )
    let 实例: 实例 = {
      发送: 创建发送器(通道),
      终止: 句柄.终止,
      设置活跃: 句柄.设置活跃 ?? ((): void => {}),
      就绪,
      等待中,
    }
    实例.设置活跃(true)
    this.#实例 = 实例
    let 计时器 = setTimeout((): void => {
      结束(new Error(`The Idris instance did not start within ${this.#启动限时} ms`))
      void 句柄.终止()
    }, this.#启动限时)
    try {
      await 就绪
    } finally {
      clearTimeout(计时器)
      实例.设置活跃(false)
    }
    if (this.#文件.size > 0) await 实例.发送({ kind: 'files', write: Object.fromEntries(this.#文件), remove: [] })
    return 实例
  }

  async #丢弃实例(原因: Error): Promise<void> {
    let 实例 = this.#实例
    if (实例 === null) return
    this.#实例 = null
    for (let 项 of 实例.等待中.values()) 项.失败(原因)
    实例.等待中.clear()
    await 实例.终止()
  }
}
