# idris2-wasm 游乐场 {{VERSION}}

这是 https://lsby.github.io/idris2-wasm/ 上 {{VERSION}} 版本的游乐场，包括页面、Monaco 编辑器和 Idris 运行时（`idris2-wasm/{{VERSION}}/`），不需要联网。

## 本地打开

Idris 运行时依赖 SharedArrayBuffer，页面必须跨源隔离。`coi-serviceworker.js` 会在首次打开时补上所需的响应头并刷新一次，但 service worker 只在 `http://localhost` 或 HTTPS 下可用，直接双击 `index.html`（`file://`）打不开。在解压后的目录里启动任意静态服务器即可，例如：

```sh
python3 -m http.server 8000
# 或
npx serve .
```

然后在浏览器里打开 http://localhost:8000/ 。

编辑的文件保存在浏览器的 localStorage 里，按页面地址（协议、主机和端口）区分。
