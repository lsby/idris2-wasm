// Node 与浏览器共用的类型和纯函数。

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
  /** Errors reject the module; warnings (shadowing, unreachable clauses, deprecations…) do not. */
  severity: 'error' | 'warning'
  /** Idris's message without the source excerpt. */
  message: string
  location: DiagnosticLocation | null
}

export function 校验路径(路径: string): void {
  if (
    路径.length === 0 ||
    路径.includes('\\') === true ||
    路径.includes(':') === true ||
    路径.includes('\0') === true ||
    路径.split('/').some((段): boolean => 段 === '' || 段 === '.' || 段 === '..') === true
  )
    throw new Error(`Invalid virtual path: ${路径}`)
}

export type 原始诊断 = {
  phase: Diagnostic['phase']
  severity: Diagnostic['severity']
  message: string
  location: { file: string | null; start: [number, number]; end: [number, number] } | null
}

// Idris 位置为 0 起始，转换为与其可读输出一致的 1 起始。
export function 转换诊断(原始: 原始诊断): Diagnostic {
  let 位置 = 原始.location
  return {
    phase: 原始.phase,
    severity: 原始.severity,
    message: 原始.message,
    location:
      位置 === null
        ? null
        : {
            // 原生检查器在 Windows 上用反斜杠分隔路径；虚拟路径不允许反斜杠（见 校验路径），统一换成斜杠。
            file: 位置.file === null ? null : 位置.file.replaceAll('\\', '/').replace(/^(\.\/)+/, ''),
            line: 位置.start[0] + 1,
            column: 位置.start[1] + 1,
            endLine: 位置.end[0] + 1,
            endColumn: 位置.end[1] + 1,
          },
  }
}
