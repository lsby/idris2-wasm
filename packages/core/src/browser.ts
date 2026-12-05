// 浏览器入口：常驻会话。页面需要跨源隔离（COOP: same-origin、COEP: require-corp），
// 因为 Chez 的线程和请求通道都依赖 SharedArrayBuffer。
import { IdrisSession, type SessionOptions } from './session/session.js'

export type { IdrisSession } from './session/session.js'
export type { AnalyzeResult, LoadResult, SessionOptions, SessionTrace, SessionTraceRequest } from './session/session.js'
export type {
  DefinitionTarget,
  HoleInfo,
  HoverInfo,
  RichSpanKind,
  RichText,
  SemanticToken,
  SemanticTokenKind,
  SourcePosition,
  SourceRange,
  CompletionEntry,
  EvalResult,
  CompletionKind,
} from './shared/query-types.js'
export type { SourceEdit } from './shared/edits.js'
export type { Diagnostic, DiagnosticLocation } from './shared/diagnostics.js'

export type BrowserSessionOptions = SessionOptions & {
  /** URL of the package's `dist/` directory. Defaults to `../dist/` next to this module. */
  distUrl?: string | URL
}

let 全局会话: IdrisSession | undefined

/** The page-wide resident session. Options apply only to the first call. */
export function getSession(options: BrowserSessionOptions = {}): IdrisSession {
  if (全局会话 !== undefined) return 全局会话
  if (globalThis.crossOriginIsolated !== true)
    throw new Error('idris2-wasm needs a cross-origin isolated page (COOP: same-origin, COEP: require-corp)')
  let 发行目录 = new URL(options.distUrl ?? new URL('../dist/', import.meta.url), globalThis.location.href).href
  if (发行目录.endsWith('/') === false) 发行目录 += '/'
  let { distUrl: _忽略, ...会话选项 } = options
  全局会话 = new IdrisSession((通道, 收到, 出错) => {
    let 工作线程 = new Worker(new URL('./browser/session-worker.js', import.meta.url), { name: 'idris2-wasm-session' })
    工作线程.onmessage = (事件: MessageEvent): void => 收到(事件.data as Parameters<typeof 收到>[0])
    工作线程.onerror = (事件: ErrorEvent): void => 出错(new Error(事件.message))
    工作线程.postMessage({ channel: 通道, distUrl: 发行目录 })
    return {
      终止: async (): Promise<void> => {
        工作线程.terminate()
      },
    }
  }, 会话选项)
  return 全局会话
}
