import { Worker } from 'node:worker_threads'

export type CheckOptions = {
  /** Virtual source files relative to the working directory. */
  files: Readonly<Record<string, string | Uint8Array>>
  entry: string
  /** Extra precompiled TTC files relative to the library directory. */
  libraries?: Readonly<Record<string, Uint8Array>>
  /** Wall-clock limit including initialization; defaults to 30 seconds. */
  timeoutMs?: number
  /**
   * After a successful check, compile `main` of the entry module to JavaScript.
   * `javascript` uses the browser/JavaScript FFI, `node` the Node.js FFI.
   */
  emit?: EmitTarget
}

export type EmitTarget = 'javascript' | 'node'

/** A source range. Lines and columns start at 1, as in Idris's own messages; the end is exclusive. */
export type DiagnosticLocation = {
  /** Virtual source path relative to the working directory, or null if Idris cannot map it to a file. */
  file: string | null
  line: number
  column: number
  endLine: number
  endColumn: number
}

export type Diagnostic = {
  /** `check` for type checking, `codegen` for errors while emitting JavaScript. */
  phase: 'check' | 'codegen'
  severity: 'error'
  /** Idris's message without the source excerpt. */
  message: string
  location: DiagnosticLocation | null
}

export type CheckResult = {
  accepted: boolean
  exitCode: 0 | 1
  /** Idris's readable output; protocol lines used for diagnostics are removed. */
  stdout: string
  stderr: string
  /** Structured errors. Empty when accepted; warnings are only in `stdout`. */
  diagnostics: Diagnostic[]
  /** Generated code when `emit` was requested and the check succeeded. */
  javascript?: string
}

function 校验路径(路径: string): void {
  if (
    路径.length === 0 ||
    路径.includes('\\') === true ||
    路径.includes(':') === true ||
    路径.includes('\0') === true ||
    路径.split('/').some((段): boolean => 段 === '' || 段 === '.' || 段 === '..') === true
  )
    throw new Error(`Invalid virtual path: ${路径}`)
}

function 是位置(值: unknown): 值 is DiagnosticLocation | null {
  if (值 === null) return true
  if (typeof 值 !== 'object') return false
  let 位置 = 值 as Record<string, unknown>
  return (
    (位置.file === null || typeof 位置.file === 'string') &&
    ['line', 'column', 'endLine', 'endColumn'].every((键): boolean => Number.isSafeInteger(位置[键]) === true)
  )
}

function 是诊断(值: unknown): 值 is Diagnostic {
  if (typeof 值 !== 'object' || 值 === null) return false
  let 诊断 = 值 as Record<string, unknown>
  return (
    (诊断.phase === 'check' || 诊断.phase === 'codegen') &&
    诊断.severity === 'error' &&
    typeof 诊断.message === 'string' &&
    是位置(诊断.location)
  )
}

function 是检查结果(值: unknown): 值 is CheckResult {
  return (
    typeof 值 === 'object' &&
    值 !== null &&
    'accepted' in 值 &&
    typeof 值.accepted === 'boolean' &&
    'exitCode' in 值 &&
    (值.exitCode === 0 || 值.exitCode === 1) &&
    'stdout' in 值 &&
    typeof 值.stdout === 'string' &&
    'stderr' in 值 &&
    typeof 值.stderr === 'string' &&
    'diagnostics' in 值 &&
    Array.isArray(值.diagnostics) &&
    值.diagnostics.every(是诊断) &&
    (值.accepted === true) === (值.diagnostics.length === 0) &&
    ('javascript' in 值 === false || 值.javascript === undefined || typeof 值.javascript === 'string') &&
    值.accepted === (值.exitCode === 0)
  )
}

/** Run one check in a fresh Node worker. Infrastructure failures reject the promise. */
export async function check(选项: CheckOptions): Promise<CheckResult> {
  校验路径(选项.entry)
  if (选项.entry.endsWith('.idr') === false || Object.hasOwn(选项.files, 选项.entry) === false)
    throw new Error('The entry must name an .idr file in files')
  for (let [路径, 内容] of Object.entries(选项.files)) {
    校验路径(路径)
    if (
      (路径.endsWith('.idr') === false && 路径.endsWith('.ttc') === false) ||
      (typeof 内容 !== 'string' && 内容 instanceof Uint8Array === false)
    )
      throw new Error(`Invalid source file: ${路径}`)
  }
  for (let [路径, 内容] of Object.entries(选项.libraries ?? {})) {
    校验路径(路径)
    if (路径.endsWith('.ttc') === false || 内容 instanceof Uint8Array === false)
      throw new Error(`Invalid library file: ${路径}`)
  }
  if (选项.emit !== undefined && 选项.emit !== 'javascript' && 选项.emit !== 'node')
    throw new Error('emit must be "javascript" or "node"')
  let 限时 = 选项.timeoutMs ?? 30000
  if (Number.isSafeInteger(限时) === false || 限时 <= 0 || 限时 > 2147483647)
    throw new Error('timeoutMs must be a positive integer no greater than 2147483647')
  return await new Promise<CheckResult>((完成, 失败): void => {
    let 工作线程 = new Worker(new URL('./worker.js', import.meta.url), { workerData: 选项, execArgv: [] })
    let 已结束 = false
    function 收尾(错误?: Error, 结果?: CheckResult): void {
      if (已结束 === true) return
      已结束 = true
      clearTimeout(计时器)
      void 工作线程.terminate().then((): void => {
        if (错误 !== undefined) 失败(错误)
        else if (结果 !== undefined) 完成(结果)
        else 失败(new Error('Checker completed without a result'))
      }, 失败)
    }
    let 计时器 = setTimeout((): void => {
      收尾(new Error(`Idris check exceeded ${限时} ms`))
    }, 限时)
    工作线程.once('error', (错误: unknown): void => {
      收尾(错误 instanceof Error ? 错误 : new Error(String(错误)))
    })
    工作线程.once('exit', (代码): void => {
      收尾(new Error(`Checker worker exited before returning a result (${代码})`))
    })
    工作线程.once('message', (消息: unknown): void => {
      if (是检查结果(消息) === false) 收尾(new Error('Invalid checker worker response'))
      else 收尾(undefined, 消息)
    })
  })
}
