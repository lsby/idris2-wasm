// 给本站的响应加上跨源隔离头（COOP/COEP）。GitHub Pages 不能自定义响应头，而 Idris 运行时
// 依赖 SharedArrayBuffer，页面必须跨源隔离。页面首次打开时注册本脚本并刷新一次。
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (事件) => 事件.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (事件) => {
  const 请求 = 事件.request
  if (请求.cache === 'only-if-cached' && 请求.mode !== 'same-origin') return
  // 只处理本站资源；其他来源不经过这里。
  if (new URL(请求.url).origin !== self.location.origin) return
  事件.respondWith(
    fetch(请求).then((响应) => {
      if (响应.status === 0) return 响应
      const 头 = new Headers(响应.headers)
      头.set('Cross-Origin-Opener-Policy', 'same-origin')
      头.set('Cross-Origin-Embedder-Policy', 'require-corp')
      头.set('Cross-Origin-Resource-Policy', 'cross-origin')
      // Emscripten 的运行时是 .cjs，静态托管不一定按 JavaScript 返回，而 importScripts 要求 JavaScript 类型。
      if (new URL(请求.url).pathname.endsWith('.cjs')) 头.set('Content-Type', 'text/javascript')
      return new Response(响应.body, { status: 响应.status, statusText: 响应.statusText, headers: 头 })
    }).catch(() => Response.error()), // 网络失败（或下载被中止）照常作为网络错误交给页面，由页面重试。
  )
})
