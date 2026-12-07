// 常驻会话的宿主端（Node 与浏览器通用）。具体的工作线程由各环境的入口提供。
import { 创建发送器, 创建通道, type 通道消息 } from './channel.js'
import {
  type DefinitionTarget,
  type EvalResult,
  type HoleInfo,
  type HoverInfo,
  type SemanticToken,
  type SourcePosition,
  type SourceRange,
  转换位置参数,
  转换高亮,
  转换定义,
  转换洞,
  转换悬停,
} from '../shared/query-types.js'
import { type Diagnostic, type 原始诊断, 校验路径, 转换诊断 } from '../shared/diagnostics.js'
import { type SourceEdit, 位置上的词, 名字范围, 插入引理声明, 替换行, 行后插入, 补全前缀 } from '../shared/edits.js'
import type { CompletionEntry } from '../shared/query-types.js'
import type { 工作线程消息 } from './runtime.js'

export type SessionOptions = {
  /** Limit for one request; the instance is restarted when exceeded. Defaults to 30 seconds. */
  timeoutMs?: number
  /**
   * Limit for starting the instance and loading the standard library. Defaults to 60 seconds.
   * In the browser, time spent downloading the runtime does not count while bytes keep arriving.
   */
  startupTimeoutMs?: number
  /** Called while the browser worker downloads the runtime and standard library (bytes). */
  onDownloadProgress?: (progress: { loaded: number; total: number }) => void
  /**
   * Called after each queued task finishes, for profiling: how long it waited behind earlier
   * tasks, how long it ran, and the Idris commands it sent with their durations.
   */
  onTrace?: (trace: SessionTrace) => void
}

export type AnalyzeResult = LoadResult & {
  /** The entry's source that was checked; the holes and highlighting refer to it. */
  text: string
  holes: HoleInfo[]
  highlight: SemanticToken[]
}

export type SessionTraceRequest = { command: string; ms: number }
export type SessionTrace = {
  /** start, setFiles, removeFiles, load, query, edit, complete, compile, restart, dispose */
  task: string
  waitMs: number
  runMs: number
  ok: boolean
  requests: SessionTraceRequest[]
}

export type LoadResult = {
  /** Structured errors and warnings; the module checks when there is no error. */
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
  /** 有请求或消息发送在进行时为 true。Node 用它决定工作线程是否阻止进程退出。 */
  设置活跃?: (活跃: boolean) => void
}

type 实例 = {
  /** 发送期间保持活跃：通道满时要等工作线程取走，而 Atomics.waitAsync 不会阻止进程退出。 */
  发送: (消息: 通道消息) => Promise<void>
  终止: () => Promise<void>
  /**
   * 进入活跃状态，返回离开函数。用计数而非开关：请求与发送可能重叠，
   * 先结束的一方不能把仍在等待的另一方置为非活跃，否则进程会在等待中途退出。
   */
  进入活跃: () => () => void
  就绪: Promise<void>
  等待中: Map<number, { 完成: (消息: 工作线程消息 & { kind: 'response' }) => void; 失败: (错误: Error) => void }>
}

function 文本行(结果: unknown): string[] {
  let 值 = 结果 as { kind: string; text?: string; lines?: string[] }
  return 值.kind === 'lines' ? (值.lines ?? []) : (值.text ?? '').split('\n')
}

function 单行文本(结果: unknown): string {
  return (结果 as { text?: string }).text ?? ''
}

// Idris 的原始类型常量，以及 Type 本身。
const 原始类型 = new Set([
  'Type',
  'Int',
  'Integer',
  'Int8',
  'Int16',
  'Int32',
  'Int64',
  'Bits8',
  'Bits16',
  'Bits32',
  'Bits64',
  'Double',
  'Char',
  'String',
])

/** 同一声明里（到下一个顶格行或空行为止）同名标识符在 词 之后的出现位置，最多 5 处。 */
function 签名内后续出现(文本: string, 词: { 词: string; 范围: SourceRange }): SourcePosition[] {
  let 行 = 文本.split('\n')
  let 结果: SourcePosition[] = []
  let 模式 = /[\p{L}\p{N}_']+/gu
  for (let 下标 = 词.范围.line - 1; 下标 < 行.length && 结果.length < 5; 下标++) {
    let 码点 = [...(行[下标] ?? '')]
    if (下标 > 词.范围.line - 1 && (码点.length === 0 || /\s/u.test(码点[0] ?? '') === false)) break
    let 行文本 = 码点.join('')
    for (let 匹配 of 行文本.matchAll(模式)) {
      let 列 = [...行文本.slice(0, 匹配.index)].length + 1
      if (下标 === 词.范围.line - 1 && 列 <= 词.范围.column) continue
      if (匹配[0] === 词.词 && 码点[列 - 2] !== '?') 结果.push({ line: 下标 + 1, column: 列 })
    }
  }
  return 结果.slice(0, 5)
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
  #下载进度: SessionOptions['onDownloadProgress']
  #文件 = new Map<string, string>()
  #实例: 实例 | null = null
  #队尾: Promise<unknown> = Promise.resolve()
  #编号 = 0
  #已关闭 = false
  /** 当前实例里加载的入口，以及加载后文件是否改动过。查询前据此决定是否自动重新加载。 */
  #已加载: string | null = null
  #已过期 = false
  #追踪: SessionOptions['onTrace']
  #当前命令: SessionTraceRequest[] | undefined

  constructor(启动: 启动工作线程, 选项: SessionOptions = {}) {
    this.#启动 = 启动
    this.#限时 = 校验限时(选项.timeoutMs ?? 30000, 'timeoutMs')
    this.#启动限时 = 校验限时(选项.startupTimeoutMs ?? 60000, 'startupTimeoutMs')
    this.#下载进度 = 选项.onDownloadProgress
    this.#追踪 = 选项.onTrace
  }

  /** Start the instance now instead of on the first request. */
  async start(): Promise<void> {
    await this.#排队('start', async (): Promise<void> => {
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
    await this.#排队('setFiles', async (): Promise<void> => {
      for (let [路径, 内容] of Object.entries(写入)) this.#文件.set(路径, 内容)
      this.#已过期 = true
      if (this.#实例 !== null) await this.#实例.发送({ kind: 'files', write: 写入, remove: [] })
    })
  }

  async removeFiles(paths: readonly string[]): Promise<void> {
    for (let 路径 of paths) 校验路径(路径)
    await this.#排队('removeFiles', async (): Promise<void> => {
      for (let 路径 of paths) this.#文件.delete(路径)
      this.#已过期 = true
      if (this.#实例 !== null) await this.#实例.发送({ kind: 'files', write: {}, remove: [...paths] })
    })
  }

  /** Type check a module and everything it imports. Unchanged imports are reused from the previous load. */
  async load(entry: string): Promise<LoadResult> {
    校验路径(entry)
    return await this.#排队('load', (): Promise<LoadResult> => this.#加载(entry))
  }

  /**
   * `load`, then the module's holes and semantic highlighting, as one queued task: no other
   * request or file update runs in between, so the holes and highlighting describe exactly the
   * text that was checked (`text`, the entry's source at the time of the load).
   */
  async analyze(entry: string): Promise<AnalyzeResult> {
    校验路径(entry)
    return await this.#排队('analyze', async (): Promise<AnalyzeResult> => {
      let 结果 = await this.#加载(entry)
      let text = this.#文本(entry)
      let holes = this.#过滤洞(转换洞((await this.#请求('(:holes)')).result as Parameters<typeof 转换洞>[0]))
      let highlight = 转换高亮(
        (await this.#请求(`(:highlight ${转义(entry)})`)).result as Parameters<typeof 转换高亮>[0],
      )
      return { ...结果, text, holes, highlight }
    })
  }

  /**
   * The name under a position and its type (and documentation for globals); null when there is
   * no name there. Queries load `file` first if it is not the loaded module or files changed since.
   */
  async typeAt(file: string, position: SourcePosition): Promise<HoverInfo | null> {
    let 结果 = await this.#查类型(file, position)
    if (结果 !== null) return 结果
    // Idris 的元数据里没有的两类位置，在这里补上。
    let 词 = 位置上的词(this.#文件.get(file) ?? '', position)
    if (词 === null || 词.词.startsWith('?')) return null
    // 原始类型（String、Int……）在 Idris 里是常量而不是名字，没有名字位置。
    if (原始类型.has(词.词)) {
      let 名字 = 词.词
      return {
        name: 名字,
        range: 词.范围,
        local: false,
        type: {
          text: `${名字} : Type`,
          spans: [
            { start: 0, end: 名字.length, kind: 'type', name: 名字 },
            { start: 名字.length + 3, end: 名字.length + 7, kind: 'type', name: 'Type' },
          ],
        },
        unreduced: null,
        docs: { text: 名字 === 'Type' ? 'The type of types.' : 'A primitive type.', spans: [] },
      }
    }
    // 类型签名里的绑定名（如 (b : Bool) -> ... 里的 b）：Idris 只为 lambda/let/case 的绑定
    // 记录类型，Pi 绑定没有。改用同一签名里该名字之后的出现处。
    for (let 后处 of 签名内后续出现(this.#文件.get(file) ?? '', 词)) {
      let 信息 = await this.#查类型(file, 后处)
      if (信息 !== null && 信息.local === true && 信息.name === 词.词) return { ...信息, range: 词.范围 }
    }
    return null
  }

  async #查类型(file: string, position: SourcePosition): Promise<HoverInfo | null> {
    let [行, 列] = 转换位置参数(position)
    return 转换悬停((await this.#查询(file, `(:type-at ${转义(file)} ${行} ${列})`)) as Parameters<typeof 转换悬停>[0])
  }

  /** Where the name under a position is defined. Several targets when the name is ambiguous. */
  async definition(file: string, position: SourcePosition): Promise<DefinitionTarget[]> {
    let [行, 列] = 转换位置参数(position)
    let 目标 = 转换定义(
      (await this.#查询(file, `(:definition ${转义(file)} ${行} ${列})`)) as Parameters<typeof 转换定义>[0],
    )
    return 目标.map((项): DefinitionTarget => {
      let 位置 = 项.location
      let 文本 = 位置?.file === null || 位置 === null ? undefined : this.#文件.get(位置.file)
      return 位置 === null || 文本 === undefined
        ? 项
        : { ...项, location: { ...位置, ...名字范围(文本, 位置, 项.name) } }
    })
  }

  /** Holes (`?name`) in the module, with their goal types and the variables in scope. */
  async holes(file: string): Promise<HoleInfo[]> {
    return this.#过滤洞(转换洞((await this.#查询(file, '(:holes)')) as Parameters<typeof 转换洞>[0]))
  }

  // 定义检查失败时，Idris 会把该声明当作洞继续（错误恢复），它不对应源码里的 ?名字，去掉。
  #过滤洞(全部: HoleInfo[]): HoleInfo[] {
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

  // 交互式编辑 ---------------------------------------------------------------
  // 结果是对 file 的修改，调用方决定是否应用。Idris 无法完成时 Promise 拒绝，消息来自 Idris。

  /** Split the pattern variable under the position into one clause per constructor. */
  async caseSplit(file: string, position: SourcePosition): Promise<SourceEdit[]> {
    let 词 = this.#取词(file, position, '变量')
    let [结果] = await this.#编辑(file, [
      `(:case-split ${转义(file)} ${position.line} ${词.范围.column} ${转义(词.词)})`,
    ])
    return [替换行(this.#文本(file), position.line, 文本行(结果))]
  }

  /** Add a clause skeleton for the declaration under the position. */
  async addClause(file: string, position: SourcePosition): Promise<SourceEdit[]> {
    let 词 = this.#取词(file, position, '名字')
    let [结果] = await this.#编辑(file, [`(:add-clause ${转义(file)} ${position.line} ${转义(词.词)})`])
    return [行后插入(this.#文本(file), position.line, 文本行(结果))]
  }

  /** Search for complete definitions of the declaration under the position. Each alternative is one edit list. */
  async generateDefinition(file: string, position: SourcePosition, alternatives = 1): Promise<SourceEdit[][]> {
    let 词 = this.#取词(file, position, '名字')
    let 结果 = await this.#编辑(
      file,
      [`(:generate-def ${转义(file)} ${position.line} ${转义(词.词)})`],
      '(:generate-def-next)',
      alternatives,
    )
    return 结果.map((项): SourceEdit[] => [行后插入(this.#文本(file), position.line, 文本行(项))])
  }

  /** Search for expressions that fill the hole under the position. */
  async searchExpression(file: string, position: SourcePosition, alternatives = 1): Promise<SourceEdit[][]> {
    let 洞 = this.#取洞(file, position)
    let 结果 = await this.#编辑(
      file,
      [`(:expr-search ${转义(file)} ${position.line} ${转义(洞.名字)})`],
      '(:expr-search-next)',
      alternatives,
    )
    return 结果.map((项): SourceEdit[] => [{ range: 洞.范围, newText: 单行文本(项) }])
  }

  /** Refine the hole under the position with the constructors of its type. Each alternative is one edit list. */
  async intro(file: string, position: SourcePosition): Promise<SourceEdit[][]> {
    let 洞 = this.#取洞(file, position)
    let [结果] = await this.#编辑(file, [`(:intro ${转义(file)} ${position.line} ${转义(洞.名字)})`])
    let 候选 = (结果 as { items?: string[] }).items ?? []
    return 候选.map((项): SourceEdit[] => [{ range: 洞.范围, newText: 项 }])
  }

  /** Lift the hole under the position into a new top-level lemma. */
  async makeLemma(file: string, position: SourcePosition): Promise<SourceEdit[]> {
    let 洞 = this.#取洞(file, position)
    let [结果] = await this.#编辑(file, [`(:make-lemma ${转义(file)} ${position.line} ${转义(洞.名字)})`])
    let 引理 = 结果 as { name: string; type: string; application: string }
    // 声明插在洞之前的行，两处修改互不重叠。
    return [
      插入引理声明(this.#文本(file), position.line, `${引理.name} : ${引理.type}`),
      { range: 洞.范围, newText: 引理.application },
    ]
  }

  /** Replace the clause of the hole under the position with a `case` block. */
  async makeCase(file: string, position: SourcePosition): Promise<SourceEdit[]> {
    let 洞 = this.#取洞(file, position)
    let [结果] = await this.#编辑(file, [`(:make-case ${转义(file)} ${position.line} ${转义(洞.名字)})`])
    return [替换行(this.#文本(file), position.line, 文本行(结果))]
  }

  /** Replace the clause of the hole under the position with a `with` block. */
  async makeWith(file: string, position: SourcePosition): Promise<SourceEdit[]> {
    let 洞 = this.#取洞(file, position)
    let [结果] = await this.#编辑(file, [`(:make-with ${转义(file)} ${position.line} ${转义(洞.名字)})`])
    return [替换行(this.#文本(file), position.line, 文本行(结果))]
  }

  /**
   * Evaluate an expression in the context of `file`, like typing it at Idris's REPL: the
   * expression is type checked and normalised (compile-time evaluation; IO actions are not run).
   * Names from the module, including private ones, and from its imports are in scope.
   * Rejects with Idris's message when the expression does not parse or check.
   */
  async evaluate(file: string, expression: string): Promise<EvalResult> {
    // 请求是一行文本；表达式里的换行换成空格。
    let 单行 = expression.replace(/\r?\n/g, ' ').trim()
    if (单行 === '') throw new Error('Expected an expression')
    return (await this.#查询(file, `(:eval ${转义(file)} ${转义(单行)})`)) as EvalResult
  }

  /**
   * Compile `main` of `file` to JavaScript for browsers (Idris's JavaScript backend, like
   * `:compile` at the REPL): `putStr` and friends write through `console.log`. The file is
   * reloaded first; it must check without errors and define `main : IO ()`. Running the code is
   * up to the caller. Rejects with Idris's message on errors.
   */
  async compile(file: string): Promise<string> {
    校验路径(file)
    return await this.#排队('compile', async (): Promise<string> => {
      let 结果 = await this.#加载(file)
      let 错误 = 结果.diagnostics.find((诊断): boolean => 诊断.severity === 'error')
      if (错误 !== undefined) throw new Error(`${file} has errors: ${错误.message}`)
      try {
        return ((await this.#请求(`(:compile ${转义(file)})`)).result as { javascript: string }).javascript
      } finally {
        // 代码生成会改动 Idris 的上下文（内联等），之后的查询重新加载。
        this.#已加载 = null
      }
    })
  }

  /**
   * Names that complete the identifier before the position: local variables of the current
   * declaration first, then visible globals. Uses the last loaded state of `file` without
   * re-checking, so completion keeps working while the file is being edited.
   */
  async complete(file: string, position: SourcePosition): Promise<CompletionEntry[]> {
    let [行, 列] = 转换位置参数(position)
    校验路径(file)
    return await this.#排队('complete', async (): Promise<CompletionEntry[]> => {
      if (this.#已加载 !== file) await this.#加载(file)
      let 前缀 = 补全前缀(this.#文本(file), position)
      let 回答 = await this.#请求(`(:complete ${转义(file)} ${行} ${列} ${转义(前缀)})`)
      return 回答.result as CompletionEntry[]
    })
  }

  #文本(文件: string): string {
    let 文本 = this.#文件.get(文件)
    if (文本 === undefined) throw new Error(`Unknown source file: ${文件}`)
    return 文本
  }

  #取词(文件: string, 位置: SourcePosition, 说明: string): { 词: string; 范围: SourceRange } {
    转换位置参数(位置)
    let 结果 = 位置上的词(this.#文本(文件), 位置)
    if (结果 === null || 结果.词.startsWith('?'))
      throw new Error(`No ${说明 === '变量' ? 'variable' : 'name'} at this position`)
    return 结果
  }

  #取洞(文件: string, 位置: SourcePosition): { 名字: string; 范围: SourceRange } {
    转换位置参数(位置)
    let 结果 = 位置上的词(this.#文本(文件), 位置)
    if (结果 === null || 结果.词.startsWith('?') === false) throw new Error('No hole at this position')
    return { 名字: 结果.词.slice(1), 范围: 结果.范围 }
  }

  /** 在同一个排队任务里执行一个编辑命令，以及最多 次数-1 次“下一个结果”。 */
  async #编辑(文件: string, 命令: string[], 下一个?: string, 次数 = 1): Promise<unknown[]> {
    校验路径(文件)
    if (Number.isSafeInteger(次数) === false || 次数 < 1) throw new Error('alternatives must be a positive integer')
    return await this.#排队('edit', async (): Promise<unknown[]> => {
      if (this.#已加载 !== 文件 || this.#已过期 === true) await this.#加载(文件)
      let 结果: unknown[] = []
      for (let 项 of 命令) 结果.push((await this.#请求(项)).result)
      if (下一个 !== undefined)
        while (结果.length < 次数) {
          try {
            结果.push((await this.#请求(下一个)).result)
          } catch {
            break // 没有更多结果
          }
        }
      return 结果
    })
  }

  /** Stop the instance. Later requests start a new one with the same files. */
  async restart(): Promise<void> {
    await this.#排队('restart', async (): Promise<void> => {
      await this.#丢弃实例(new Error('The session was restarted'))
    })
  }

  async dispose(): Promise<void> {
    this.#已关闭 = true
    await this.#排队('dispose', async (): Promise<void> => {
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
    return await this.#排队('query', async (): Promise<unknown> => {
      if (this.#已加载 !== 文件 || this.#已过期 === true) await this.#加载(文件)
      return (await this.#请求(命令)).result
    })
  }

  #排队<T>(标签: string, 任务: () => Promise<T>): Promise<T> {
    let 追踪 = this.#追踪
    if (追踪 === undefined) {
      let 本次 = this.#队尾.then(任务)
      this.#队尾 = 本次.catch((): void => {})
      return 本次
    }
    // 记录排队等待和执行的时间，以及执行期间发给 Idris 的每条命令。
    let 入队 = performance.now()
    let 本次 = this.#队尾.then(async (): Promise<T> => {
      let 开始 = performance.now()
      let 命令: SessionTraceRequest[] = []
      this.#当前命令 = 命令
      let 成功 = true
      try {
        return await 任务()
      } catch (错误) {
        成功 = false
        throw 错误
      } finally {
        this.#当前命令 = undefined
        let 结束 = performance.now()
        try {
          追踪({ task: 标签, waitMs: 开始 - 入队, runMs: 结束 - 开始, ok: 成功, requests: 命令 })
        } catch {
          // 追踪回调出错不影响请求。
        }
      }
    })
    this.#队尾 = 本次.catch((): void => {})
    return 本次
  }

  async #请求(命令: string): Promise<工作线程消息 & { kind: 'response' }> {
    if (this.#已关闭 === true) throw new Error('The session was disposed')
    let 实例 = await this.#确保实例()
    let 编号 = ++this.#编号
    let 命令记录 = this.#当前命令
    let 发出 = performance.now()
    let 离开活跃 = 实例.进入活跃()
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
    }).finally((): void => {
      离开活跃()
      命令记录?.push({ command: 命令.split(' ')[0] ?? 命令, ms: performance.now() - 发出 })
    })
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
        else if (消息.kind === 'progress') {
          计时()
          this.#下载进度?.({ loaded: 消息.loaded, total: 消息.total })
        } else if (消息.kind === 'response') {
          let 项 = 消息.id === null ? undefined : 等待中.get(消息.id)
          if (消息.id !== null) 等待中.delete(消息.id)
          项?.完成(消息)
        } else if (消息.kind === 'exit') 结束(new Error(`The Idris instance exited (${消息.code})`))
        else 结束(new Error(`The Idris instance failed: ${消息.message}`))
      },
      结束,
    )
    let 活跃数 = 0
    let 进入活跃 = (): (() => void) => {
      活跃数 += 1
      if (活跃数 === 1) 句柄.设置活跃?.(true)
      let 已离开 = false
      return (): void => {
        if (已离开 === true) throw new Error('Session activity was released twice')
        已离开 = true
        活跃数 -= 1
        if (活跃数 === 0) 句柄.设置活跃?.(false)
      }
    }
    let 原始发送 = 创建发送器(通道)
    let 实例: 实例 = {
      发送: async (消息): Promise<void> => {
        let 离开 = 进入活跃()
        try {
          await 原始发送(消息)
        } finally {
          离开()
        }
      },
      终止: 句柄.终止,
      进入活跃,
      就绪,
      等待中,
    }
    let 离开启动活跃 = 进入活跃()
    this.#实例 = 实例
    // 下载期间每收到一次进度就重新计时：网速慢时不因总时长超限而反复重启、重新下载。
    let 计时器: ReturnType<typeof setTimeout> | undefined
    let 已启动 = false
    let 计时 = (): void => {
      if (已启动) return
      clearTimeout(计时器)
      计时器 = setTimeout((): void => {
        结束(new Error(`The Idris instance did not start within ${this.#启动限时} ms`))
        void 句柄.终止()
      }, this.#启动限时)
    }
    计时()
    try {
      await 就绪
    } finally {
      已启动 = true
      clearTimeout(计时器)
      离开启动活跃()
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
