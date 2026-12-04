import { check } from '@lsby/idris2-wasm'

async function main() {
  const result = await check({
    entry: 'Mismatch.idr',
    files: {
      'Mismatch.idr': `module Mismatch
import Data.Vect

value : Vect 3 Integer
value = [1, 2]
`,
    },
  })

  console.log('accepted:', result.accepted)
  console.log('exitCode:', result.exitCode)
  // 结构化诊断：行列号从 1 开始，与 Idris 自身输出一致。
  for (const d of result.diagnostics) {
    const loc = d.location
    const where = loc ? `${loc.file}:${loc.line}:${loc.column}` : '(无位置)'
    console.log(`[${d.phase}] ${where}\n${d.message}\n`)
  }
  if (result.stdout) console.log('stdout:\n' + result.stdout)
  if (result.stderr) console.log('stderr:', result.stderr)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
