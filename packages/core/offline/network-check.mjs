import assert from 'node:assert/strict'
import { networkInterfaces } from 'node:os'
import { createConnection } from 'node:net'
import { writeFile } from 'node:fs/promises'

let interfaces = networkInterfaces()
assert.equal(
  Object.values(interfaces)
    .flat()
    .some((address) => address !== undefined && address.internal === false),
  false,
  'The container has an external network interface',
)
let failure = await new Promise((resolve, reject) => {
  let socket = createConnection({ host: '1.1.1.1', port: 443 })
  socket.once('connect', () => {
    socket.destroy()
    reject(new Error('External TCP connection unexpectedly succeeded'))
  })
  socket.once('error', (error) => {
    socket.destroy()
    resolve({ code: error.code, message: error.message })
  })
  socket.setTimeout(2000, () => {
    socket.destroy()
    reject(new Error('External connection timed out instead of reporting an absent route'))
  })
})
assert.equal(failure.code, 'ENETUNREACH')
await writeFile('/work/network.json', JSON.stringify({ interfaces, externalConnection: failure }, null, 2))
console.log('Only loopback is present; external TCP connection reports ENETUNREACH')
