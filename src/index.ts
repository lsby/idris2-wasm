import { Worker } from 'node:worker_threads'

export type CheckOptions = {
  /** Virtual source files relative to the working directory. */
  files: Readonly<Record<string, string | Uint8Array>>
  entry: string
  /** Extra precompiled TTC files relative to the library directory. */
  libraries?: Readonly<Record<string, Uint8Array>>
  /** Wall-clock limit including initialization; defaults to 30 seconds. */
  timeoutMs?: number
}

export type CheckResult = {
  accepted: boolean
  exitCode: 0 | 1
  stdout: string
  stderr: string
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
