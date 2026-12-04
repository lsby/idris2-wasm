// 浏览器语言服务器入口：服务端运行在当前线程，通过 MessagePort 与 LSP 客户端通信，
// Idris 本身运行在会话的 Web Worker 中。
import { BrowserMessageReader, BrowserMessageWriter, createConnection } from 'vscode-languageserver/browser'
import { type BrowserSessionOptions, getSession } from '../browser.js'
import { type LanguageServerOptions, startLanguageServer } from './server.js'

export { tokenTypes } from './server.js'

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
  startLanguageServer(连接, {
    session: getSession(会话选项),
    ...(debounceMs === undefined ? {} : { debounceMs }),
    ...(files === undefined ? {} : { files }),
    ...(rootUri === undefined ? {} : { rootUri }),
  })
  连接.listen()
}
