import { getSession } from '@lsby/idris2-wasm'

// 常驻会话：Idris 实例只启动一次，之后每次改文件、重新加载都复用它。
async function main() {
  const session = getSession()

  await session.setFiles({
    'Lib/Shapes.idr': `module Lib.Shapes

public export
data Shape = Circle Double | Rect Double Double

export
area : Shape -> Double
area (Circle r) = 3.14159 * r * r
area (Rect w h) = w * h
`,
    'Main.idr': `module Main
import Lib.Shapes

sumArea : Double
sumArea = area (Circle 1) + area (Rect 2 3)
`,
  })

  for (const [label, source] of [
    ['第一次加载', null],
    ['原样再加载（依赖不重建）', null],
    ['改出一个类型错误', 'module Main\nimport Lib.Shapes\n\nsumArea : Double\nsumArea = area "circle"\n'],
    ['改回来', 'module Main\nimport Lib.Shapes\n\nsumArea : Double\nsumArea = area (Rect 2 3)\n'],
  ]) {
    if (source !== null) await session.setFiles({ 'Main.idr': source })
    const start = performance.now()
    const result = await session.load('Main.idr')
    const ms = Math.round(performance.now() - start)
    console.log(`--- ${label}：${ms} ms，${result.diagnostics.length} 个错误`)
    for (const d of result.diagnostics) {
      const loc = d.location
      console.log(`  ${loc ? `${loc.file}:${loc.line}:${loc.column}` : '(无位置)'} ${d.message.split('\n')[0]}`)
    }
  }
  // 会话空闲时不会阻止进程退出；也可以显式关闭。
  await session.dispose()
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
