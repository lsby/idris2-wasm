// 浏览器语言服务器入口：服务端运行在当前线程，通过 MessagePort 与 LSP 客户端通信，
// Idris 本身运行在会话的 Web Worker 中。
import { BrowserMessageReader, BrowserMessageWriter, createConnection } from 'vscode-languageserver/browser'
import { type BrowserSessionOptions, getSession } from '../browser.js'
import { type LanguageServerOptions, startLanguageServer } from './server.js'

export type { ProjectConfigResult } from '../shared/ipkg.js'
export {
  tokenTypes,
  type CompileParams,
  type CompileResult,
  type EvaluateParams,
  type EvaluateResult,
} from './server.js'

export type BrowserLanguageServerOptions = BrowserSessionOptions &
  Pick<LanguageServerOptions, 'debounceMs' | 'files' | 'rootUri'>

/**
 * Serve LSP over `port`. Pass the other end of a `MessageChannel` to your LSP client.
 * Documents under the root (the client's `rootUri`, or `options.rootUri`) map to Idris module
 * paths. In the browser there is no disk to read: pass the project's files in `options.files`.
 */
export function startBrowserLanguageServer(port: MessagePort, options: BrowserLanguageServerOptions = {}): void {
  let { debounceMs, files, rootUri, ...会话选项 } = options
  let 连接 = createConnection(new BrowserMessageReader(port), new BrowserMessageWriter(port))
  // 标准库源码与运行资源一起放在 dist/src/ 下，跳转到库定义时按 URL 打开。
  let 发行目录 = new URL(会话选项.distUrl ?? new URL('../../dist/', import.meta.url), globalThis.location.href).href
  if (发行目录.endsWith('/') === false) 发行目录 += '/'
  startLanguageServer(连接, {
    session: getSession(会话选项),
    librarySources: {
      uri: (路径): string => new URL(路径, 发行目录).href,
      read: async (路径): Promise<string> => {
        let 响应 = await fetch(new URL(路径, 发行目录))
        if (响应.ok === false) throw new Error(`Cannot read ${路径}: HTTP ${响应.status}`)
        return await 响应.text()
      },
    },
    ...(debounceMs === undefined ? {} : { debounceMs }),
    ...(files === undefined ? {} : { files }),
    ...(rootUri === undefined ? {} : { rootUri }),
  })
  连接.listen()
}
