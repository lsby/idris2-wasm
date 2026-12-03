import { check } from '../lib/index.js'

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
  if (result.stdout) console.log('stdout:\n' + result.stdout)
  if (result.stderr) console.log('stderr:', result.stderr)
}

main().catch((err) => {
  console.error('运行示例失败:', err)
  process.exitCode = 1
})
