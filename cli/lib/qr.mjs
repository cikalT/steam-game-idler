// A small QR Code encoder (byte mode, error correction level M) so the terminal idler can show
// Steam's sign-in QR code without a dependency. Follows ISO/IEC 18004; the structure mirrors
// Project Nayuki's reference QR Code generator.

// Indexed by version (1-40); index 0 is unused.
const ECC_CODEWORDS_PER_BLOCK = [
  -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
]
const NUM_ERROR_CORRECTION_BLOCKS = [
  -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25,
  26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
]
// The two format bits that stand for error correction level M.
const ECL_FORMAT_BITS = 0

const getBit = (value, index) => ((value >>> index) & 1) !== 0

// Returns the symbol as rows of booleans (true = dark), without the quiet zone.
export function encodeQr(text) {
  const bytes = [...Buffer.from(text, 'utf8')]
  const version = pickVersion(bytes.length)
  const codewords = addEccAndInterleave(dataCodewords(bytes, version), version)
  const qr = new Matrix(version)
  qr.drawFunctionPatterns()
  qr.drawCodewords(codewords)

  let bestMask = 0
  let bestPenalty = Infinity
  for (let mask = 0; mask < 8; mask++) {
    qr.applyMask(mask)
    qr.drawFormatBits(mask)
    const penalty = qr.penaltyScore()
    if (penalty < bestPenalty) {
      bestMask = mask
      bestPenalty = penalty
    }
    qr.applyMask(mask) // XOR again to undo
  }
  qr.applyMask(bestMask)
  qr.drawFormatBits(bestMask)
  return qr.modules
}

// Two module rows per text line with half-block characters, black on white whatever the
// terminal's own colours are, inside the 4-module light border scanners expect.
export function renderQrLines(text) {
  const modules = encodeQr(text)
  const border = 4
  const size = modules.length + border * 2
  const dark = (x, y) => {
    const mx = x - border
    const my = y - border
    return mx >= 0 && my >= 0 && my < modules.length && mx < modules.length && modules[my][mx]
  }
  const lines = []
  for (let y = 0; y < size; y += 2) {
    let line = ''
    for (let x = 0; x < size; x++) {
      const top = dark(x, y)
      const bottom = y + 1 < size && dark(x, y + 1)
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
    }
    lines.push(`\x1b[30;107m${line}\x1b[0m`)
  }
  return lines
}

function numRawDataModules(version) {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (version >= 7) result -= 36
  }
  return result
}

function numDataCodewords(version) {
  return (
    Math.floor(numRawDataModules(version) / 8) -
    ECC_CODEWORDS_PER_BLOCK[version] * NUM_ERROR_CORRECTION_BLOCKS[version]
  )
}

const charCountBits = version => (version <= 9 ? 8 : 16)

function pickVersion(byteLength) {
  for (let version = 1; version <= 40; version++) {
    const needed = 4 + charCountBits(version) + byteLength * 8
    if (needed <= numDataCodewords(version) * 8) return version
  }
  throw new Error('Teks terlalu panjang untuk kode QR')
}

function dataCodewords(bytes, version) {
  const bits = []
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  push(0b0100, 4) // byte mode
  push(bytes.length, charCountBits(version))
  for (const byte of bytes) push(byte, 8)

  const capacity = numDataCodewords(version) * 8
  push(0, Math.min(4, capacity - bits.length)) // terminator
  push(0, (8 - (bits.length % 8)) % 8)
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8)

  const result = []
  for (let i = 0; i < bits.length; i += 8) {
    result.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0))
  }
  return result
}

function addEccAndInterleave(data, version) {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[version]
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[version]
  const rawCodewords = Math.floor(numRawDataModules(version) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)

  const divisor = reedSolomonDivisor(blockEccLen)
  const blocks = []
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const block = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1))
    k += block.length
    const ecc = reedSolomonRemainder(block, divisor)
    if (i < numShortBlocks) block.push(0) // placeholder, skipped when interleaving
    blocks.push(block.concat(ecc))
  }

  const result = []
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i])
    })
  }
  return result
}

function reedSolomonDivisor(degree) {
  const result = new Array(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root)
      if (j + 1 < result.length) result[j] ^= result[j + 1]
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

function reedSolomonRemainder(data, divisor) {
  const result = divisor.map(() => 0)
  for (const byte of data) {
    const factor = byte ^ result.shift()
    result.push(0)
    divisor.forEach((coefficient, i) => {
      result[i] ^= gfMultiply(coefficient, factor)
    })
  }
  return result
}

// Multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1.
function gfMultiply(x, y) {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z
}

class Matrix {
  constructor(version) {
    this.version = version
    this.size = version * 4 + 17
    this.modules = Array.from({ length: this.size }, () => new Array(this.size).fill(false))
    this.isFunction = Array.from({ length: this.size }, () => new Array(this.size).fill(false))
  }

  setFunction(x, y, dark) {
    this.modules[y][x] = dark
    this.isFunction[y][x] = true
  }

  drawFunctionPatterns() {
    const { size } = this
    for (let i = 0; i < size; i++) {
      this.setFunction(6, i, i % 2 === 0)
      this.setFunction(i, 6, i % 2 === 0)
    }

    for (const [x, y] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const distance = Math.max(Math.abs(dx), Math.abs(dy))
          const xx = x + dx
          const yy = y + dy
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
            this.setFunction(xx, yy, distance !== 2 && distance !== 4)
          }
        }
      }
    }

    const positions = this.alignmentPatternPositions()
    const last = positions.length - 1
    positions.forEach((x, i) => {
      positions.forEach((y, j) => {
        // The three corners already hold finder patterns.
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            this.setFunction(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
          }
        }
      })
    })

    this.drawFormatBits(0) // reserves the area; redrawn once the mask is chosen
    this.drawVersion()
  }

  alignmentPatternPositions() {
    if (this.version === 1) return []
    const numAlign = Math.floor(this.version / 7) + 2
    const step = Math.floor((this.version * 8 + numAlign * 3 + 5) / (numAlign * 4 - 4)) * 2
    const result = [6]
    for (let pos = this.size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos)
    return result
  }

  drawFormatBits(mask) {
    const data = (ECL_FORMAT_BITS << 3) | mask
    let rem = data
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
    const bits = ((data << 10) | rem) ^ 0x5412
    const { size } = this

    for (let i = 0; i <= 5; i++) this.setFunction(8, i, getBit(bits, i))
    this.setFunction(8, 7, getBit(bits, 6))
    this.setFunction(8, 8, getBit(bits, 7))
    this.setFunction(7, 8, getBit(bits, 8))
    for (let i = 9; i < 15; i++) this.setFunction(14 - i, 8, getBit(bits, i))

    for (let i = 0; i < 8; i++) this.setFunction(size - 1 - i, 8, getBit(bits, i))
    for (let i = 8; i < 15; i++) this.setFunction(8, size - 15 + i, getBit(bits, i))
    this.setFunction(8, size - 8, true) // always dark
  }

  drawVersion() {
    if (this.version < 7) return
    let rem = this.version
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const bits = (this.version << 12) | rem
    for (let i = 0; i < 18; i++) {
      const dark = getBit(bits, i)
      const a = this.size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      this.setFunction(a, b, dark)
      this.setFunction(b, a, dark)
    }
  }

  drawCodewords(data) {
    const { size } = this
    let i = 0
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5 // skip the vertical timing pattern
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j
          const upward = ((right + 1) & 2) === 0
          const y = upward ? size - 1 - vert : vert
          if (!this.isFunction[y][x] && i < data.length * 8) {
            this.modules[y][x] = getBit(data[i >>> 3], 7 - (i & 7))
            i++
          }
        }
      }
    }
  }

  applyMask(mask) {
    const conditions = [
      (x, y) => (x + y) % 2 === 0,
      (x, y) => y % 2 === 0,
      x => x % 3 === 0,
      (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
      (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
      (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ]
    const invert = conditions[mask]
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (!this.isFunction[y][x] && invert(x, y)) this.modules[y][x] = !this.modules[y][x]
      }
    }
  }

  // The standard's four penalty rules; the mask with the lowest score scans most reliably.
  penaltyScore() {
    const { size, modules } = this
    let result = 0

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < size; i++) {
        const line = Array.from({ length: size }, (_, j) =>
          pass === 0 ? modules[i][j] : modules[j][i],
        )

        let runLength = 1
        for (let j = 1; j < size; j++) {
          if (line[j] === line[j - 1]) {
            runLength++
            if (runLength === 5) result += 3
            else if (runLength > 5) result++
          } else {
            runLength = 1
          }
        }

        const light = (from, to) => {
          for (let k = from; k < to; k++) if (k >= 0 && k < size && line[k]) return false
          return true
        }
        for (let j = 0; j + 7 <= size; j++) {
          const finderLike =
            line[j] &&
            !line[j + 1] &&
            line[j + 2] &&
            line[j + 3] &&
            line[j + 4] &&
            !line[j + 5] &&
            line[j + 6]
          if (finderLike && (light(j - 4, j) || light(j + 7, j + 11))) result += 40
        }
      }
    }

    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const color = modules[y][x]
        if (
          color === modules[y][x + 1] &&
          color === modules[y + 1][x] &&
          color === modules[y + 1][x + 1]
        ) {
          result += 3
        }
      }
    }

    let dark = 0
    for (const row of modules) for (const module of row) if (module) dark++
    const total = size * size
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
    return result
  }
}
