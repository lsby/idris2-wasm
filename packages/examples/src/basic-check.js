import { check } from '@lsby/idris2-wasm'

async function main() {
  const result = await check({
    entry: 'Example.idr',
    files: {
      'Example.idr': `module Example
import Data.Vect

value : Vect 2 Integer
value = [1, 2]
`,
    },
  })

  console.log('accepted:', result.accepted)
  console.log('exitCode:', result.exitCode)
  if (result.stdout) console.log('stdout:', result.stdout)
  if (result.stderr) console.log('stderr:', result.stderr)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
