import { check } from '@lsby/idris2-wasm'
import { runInNewContext } from 'node:vm'

// 检查通过后把入口模块的 main 编译成 JavaScript，然后直接运行生成的代码。
async function main() {
  const result = await check({
    entry: 'Main.idr',
    files: {
      'Main.idr': `module Main

fib : Nat -> Nat
fib 0 = 0
fib 1 = 1
fib (S (S n)) = fib n + fib (S n)

main : IO ()
main = do
  putStrLn "前 10 个斐波那契数："
  printLn (map fib [0 .. 9])
`,
    },
    emit: 'javascript', // 浏览器风格的 JS；需要 Node 专用 FFI 时用 'node'
  })

  console.log('accepted:', result.accepted)
  for (const d of result.diagnostics) console.log(`[${d.phase}]`, d.location, d.message)
  if (result.javascript === undefined) return

  console.log('生成代码大小:', result.javascript.length, '字符')
  console.log('--- 运行生成的代码 ---')
  // 浏览器目标把每次 putStr 交给 console.log，这里直接写到 stdout，避免额外换行。
  runInNewContext(result.javascript, { console: { log: (text) => process.stdout.write(String(text)) } })
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
