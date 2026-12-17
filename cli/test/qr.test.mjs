import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { encodeQr, renderQrLines } from '../lib/qr.mjs'

const fingerprint = modules =>
  createHash('sha256')
    .update(modules.map(row => row.map(dark => (dark ? 1 : 0)).join('')).join('\n'))
    .digest('hex')

// Both matrices were rendered to images and read back correctly by macOS's CoreImage QR detector
// when this encoder was written; the fingerprints pin that output so a later edit can't quietly
// break it. The second one is version 8: several error correction blocks and the version info.
test('encodeQr output matches symbols a real QR reader decoded', () => {
  const steamUrl = encodeQr('https://s.team/q/1/2884537264287464523')
  assert.equal(steamUrl.length, 29)
  assert.equal(
    fingerprint(steamUrl),
    'b6f31dd919171001b25cd1165745ca17a20de0cb7101f4a957e0b077403be66f',
  )

  const longer = encodeQr('q'.repeat(150))
  assert.equal(longer.length, 49)
  assert.equal(
    fingerprint(longer),
    '78ecc93f0397750edc7e0168e92a051b3623cf01ecadcf8f263111608a2952d9',
  )
})

test('encodeQr picks the smallest version that fits', () => {
  assert.equal(encodeQr('x'.repeat(14)).length, 21) // version 1 holds 14 bytes at level M
  assert.equal(encodeQr('x'.repeat(15)).length, 25)
  assert.throws(() => encodeQr('x'.repeat(3000)), /terlalu panjang/)
})

test('renderQrLines draws every module, two rows per line, inside a light border', () => {
  const text = 'https://s.team/q/1/2884537264287464523'
  const modules = encodeQr(text)
  const lines = renderQrLines(text).map(line => line.replace(/\x1b\[[0-9;]*m/g, ''))
  const border = 4
  const size = modules.length + border * 2
  assert.equal(lines.length, Math.ceil(size / 2))

  const decoded = []
  for (const line of lines) {
    assert.equal([...line].length, size)
    const top = []
    const bottom = []
    for (const char of line) {
      top.push(char === '█' || char === '▀')
      bottom.push(char === '█' || char === '▄')
    }
    decoded.push(top, bottom)
  }
  const inner = decoded
    .slice(border, border + modules.length)
    .map(row => row.slice(border, border + modules.length))
  assert.deepEqual(inner, modules)
  assert.ok(decoded.slice(0, border).every(row => row.every(dark => !dark)))
})
