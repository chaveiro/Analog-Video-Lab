export type IntelHex = { bytes: Uint8Array; segments: number[] }

export function parseIntelHex(text: string): IntelHex {
  const segments: number[] = []
  const map = new Map<number, number>()
  let upper = 0

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (!line.startsWith(':')) throw new Error('Intel HEX line must begin with :')
    const h = line.slice(1)
    if (h.length % 2) throw new Error('Intel HEX contains an incomplete byte')
    const b = new Uint8Array(h.match(/.{2}/g)!.map((v) => Number.parseInt(v, 16)))
    if (b.length < 5) throw new Error('Intel HEX record is too short')

    const count = b[0]
    const address = (b[1] << 8) | b[2]
    const type = b[3]
    if (b.length !== count + 5) throw new Error('Intel HEX record length mismatch')

    let sum = 0
    for (const value of b) sum = (sum + value) & 0xff
    if (sum !== 0) throw new Error('Intel HEX checksum error')

    if (type === 0) {
      const base = upper + address
      for (let i = 0; i < count; i++) map.set(base + i, b[4 + i])
      segments.push(base)
    } else if (type === 2) {
      upper = ((b[4] << 8) | b[5]) * 16
    } else if (type === 4) {
      upper = ((b[4] << 8) | b[5]) << 16
    } else if (type === 1) {
      if (map.size === 0) throw new Error('Intel HEX contains no data')
      break
    }
  }

  if (map.size === 0) throw new Error('Intel HEX contains no data records')
  const addrs = [...map.keys()]
  const start = Math.min(...addrs)
  const end = Math.max(...addrs)
  const bytes = new Uint8Array(end - start + 1)
  bytes.fill(0xff)
  map.forEach((value, address) => { bytes[address - start] = value })
  return { bytes, segments: [...new Set(segments)] }
}

export function parseEepromHex(text: string, size = 64): Uint8Array {
  const parsed = parseIntelHex(text)
  return parsed.bytes.slice(0, size)
}

export function createEepromHex(bytes: Uint8Array): string {
  const lines: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const block = bytes.slice(offset, offset + 16)
    let sum = block.length + ((offset >> 8) & 0xff) + (offset & 0xff)
    const data = [...block].map((value) => {
      sum += value
      return value.toString(16).padStart(2, '0')
    })
    const checksum = ((-sum) & 0xff).toString(16).padStart(2, '0')
    lines.push(`:${block.length.toString(16).padStart(2, '0')}${offset.toString(16).padStart(4, '0')}00${data.join('')}${checksum}`.toUpperCase())
  }
  lines.push(':00000001FF')
  return lines.join('\n')
}
