import { defineConfig } from 'vite'

// Idris 运行在使用 SharedArrayBuffer 的 Worker 里，页面必须跨源隔离。
const 隔离头 = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  server: { headers: 隔离头, fs: { allow: ['../..'] } },
  preview: { headers: 隔离头 },
  // 包自带 Wasm 运行时和经典 Worker 脚本，不要预打包。
  optimizeDeps: { exclude: ['@lsby/idris2-wasm'] },
})
