// 会话查询的公开类型，以及从 Idris 原始 JSON 的转换（Node 与浏览器通用）。
import { type DiagnosticLocation, 转换诊断 } from './diagnostics.js'

/**
 * A position in a source file. Lines and columns start at 1, as in Idris's messages and in
 * `DiagnosticLocation`; columns count Unicode code points.
 */
export type SourcePosition = { line: number; column: number }

/** A range in the file named by the request. The end is exclusive. */
export type SourceRange = { line: number; column: number; endLine: number; endColumn: number }

export type RichSpanKind = 'type' | 'constructor' | 'function' | 'bound' | 'keyword' | 'hole' | 'pragma'

/**
 * Text produced by Idris's pretty printer with its semantic annotations. `start`/`end` are
 * offsets into `text` (JavaScript string indices); `name` is the fully qualified name when known.
 */
export type RichText = { text: string; spans: { start: number; end: number; kind: RichSpanKind; name?: string }[] }

export type HoverInfo = {
  /** Fully qualified name for globals, the plain name for local variables. */
  name: string
  /** The occurrence under the position. */
  range: SourceRange
  local: boolean
  /**
   * The type signature, e.g. `map : (a -> b) -> List a -> List b`. For local variables the type is
   * reduced, so types refined by dependent pattern matching show their refined form.
   */
  type: RichText
  /** For local variables whose type reduces, the type before reduction (e.g. `if b then Nat else String`). */
  unreduced: RichText | null
  /** The documentation comment, without indentation; null when there is none. */
  docs: RichText | null
}

export type DefinitionTarget = {
  name: string
  /**
   * Where the name is declared. For project files the range covers the name itself. For the
   * bundled libraries `file` is null and the range is Idris's declaration range in `librarySource`.
   */
  location: DiagnosticLocation | null
  /**
   * For definitions in the bundled Prelude and base libraries: the source file's path inside the
   * package's `dist/` directory, e.g. `src/prelude-0.8.0/Prelude/Basics.idr`. Null otherwise.
   */
  librarySource: string | null
}

/** The result of evaluating an expression: its normal form and type, as Idris's REPL shows them. */
export type EvalResult = { value: RichText; type: RichText | null }

export type HoleInfo = {
  name: string
  location: DiagnosticLocation | null
  /** The goal type. */
  type: RichText
  /** Variables in scope, as in Idris's hole display. */
  context: { name: string; type: RichText; multiplicity: '0' | '1' | 'many'; implicit: boolean }[]
}

export type SemanticTokenKind =
  'comment' | 'type' | 'function' | 'constructor' | 'keyword' | 'bound' | 'namespace' | 'postulate' | 'module'

export type SemanticToken = { range: SourceRange; kind: SemanticTokenKind; name: string | null }

type 原始范围 = { start: [number, number]; end: [number, number] }
type 原始位置 = { file: string | null } & 原始范围

function 转换范围(原始: 原始范围): SourceRange {
  return { line: 原始.start[0] + 1, column: 原始.start[1] + 1, endLine: 原始.end[0] + 1, endColumn: 原始.end[1] + 1 }
}

function 转换位置(原始: 原始位置 | null): DiagnosticLocation | null {
  return 转换诊断({ phase: 'check', severity: 'error', message: '', location: 原始 }).location
}

/** 去掉每行共同的前导空格（Idris 文档整体缩进两格），同时平移区间偏移。 */
function 去除缩进(原始: RichText): RichText {
  let 行列表 = 原始.text.split('\n')
  let 缩进 = Math.min(
    ...行列表.filter((行): boolean => 行.trim() !== '').map((行): number => 行.length - 行.trimStart().length),
  )
  if (Number.isFinite(缩进) === false || 缩进 === 0) return 原始
  // 旧偏移 → 新偏移：每行开头删掉 min(缩进, 该行长度) 个字符。
  let 删除点: { 位置: number; 数量: number }[] = []
  let 偏移 = 0
  for (let 行 of 行列表) {
    删除点.push({ 位置: 偏移, 数量: Math.min(缩进, 行.length) })
    偏移 += 行.length + 1
  }
  let 映射 = (旧: number): number => {
    let 新 = 旧
    for (let 点 of 删除点) if (点.位置 < 旧) 新 -= Math.min(点.数量, 旧 - 点.位置)
    return 新
  }
  return {
    text: 行列表.map((行): string => 行.slice(Math.min(缩进, 行.length))).join('\n'),
    spans: 原始.spans
      .map((区间): RichText['spans'][number] => ({ ...区间, start: 映射(区间.start), end: 映射(区间.end) }))
      .filter((区间): boolean => 区间.start < 区间.end),
  }
}

export function 转换位置参数(位置: SourcePosition): [number, number] {
  for (let 值 of [位置.line, 位置.column])
    if (Number.isSafeInteger(值) === false || 值 < 1) throw new Error('Positions start at line 1, column 1')
  return [位置.line - 1, 位置.column - 1]
}

type 原始悬停 = {
  name: string
  range: 原始范围
  local: boolean
  type: RichText
  unreduced: RichText | null
  docs: RichText | null
}

export function 转换悬停(原始: 原始悬停 | null): HoverInfo | null {
  if (原始 === null) return null
  return {
    name: 原始.name,
    range: 转换范围(原始.range),
    local: 原始.local,
    type: 原始.type,
    unreduced: 原始.unreduced,
    docs: 原始.docs === null ? null : 去除缩进(原始.docs),
  }
}

// 随发行包提供源码的库模块：prelude 包含这几个顶层模块和 Prelude.*，其余都属于 base。
function 库源码(模块: string | undefined): string | null {
  if (模块 === undefined || /^[A-Z][\w']*(\.[A-Z][\w']*)*$/.test(模块) === false) return null
  let 包 = ['Builtin', 'PrimIO', 'Prelude'].includes(模块.split('.')[0] ?? '') ? 'prelude' : 'base'
  return `src/${包}-0.8.0/${模块.replaceAll('.', '/')}.idr`
}

export function 转换定义(
  原始: { name: string; location: (原始位置 & { module?: string }) | null }[],
): DefinitionTarget[] {
  return 原始.map(
    (项): DefinitionTarget => ({
      name: 项.name,
      location: 转换位置(项.location),
      librarySource: 项.location?.file === null ? 库源码(项.location.module) : null,
    }),
  )
}

export function 转换洞(
  原始: { name: string; location: 原始位置 | null; type: RichText; context: HoleInfo['context'] }[],
): HoleInfo[] {
  return 原始.map((项): HoleInfo => ({ ...项, location: 转换位置(项.location) }))
}

export function 转换高亮(原始: [number, number, number, number, SemanticTokenKind, string | null][]): SemanticToken[] {
  return 原始.map(([起行, 起列, 止行, 止列, 种类, 名字]): SemanticToken => ({
    range: 转换范围({ start: [起行, 起列], end: [止行, 止列] }),
    kind: 种类,
    name: 名字,
  }))
}

export type CompletionKind = 'local' | 'function' | 'type' | 'constructor'

export type CompletionEntry = {
  /** The text to insert (the unqualified name). */
  label: string
  /** Fully qualified name for globals. */
  name: string
  kind: CompletionKind
  /** The type, when Idris can display it. */
  type: string | null
}
