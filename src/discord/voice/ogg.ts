import { Buffer } from "node:buffer"

export async function* oggPackets(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let buf: Uint8Array = new Uint8Array(0)
  let parts: Uint8Array[] = []
  let pending = 0
  let index = 0
  for await (const chunk of source) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (buf.length >= 27) {
      if (buf[0] !== 0x4f || buf[1] !== 0x67 || buf[2] !== 0x67 || buf[3] !== 0x53)
        throw new Error("audio is not an Ogg stream")
      const header = 27 + (buf[26] as number)
      if (buf.length < header) break
      const sizes = buf.subarray(27, header)
      const total = sizes.reduce((a, b) => a + b, 0)
      if (buf.length < header + total) break
      let offset = header
      for (const size of sizes) {
        parts.push(buf.subarray(offset, offset + size))
        offset += size
        pending += size
        if (pending > 16 * 1024 * 1024) throw new Error("Ogg packet is too large")
        if (size === 255) continue
        const packet = Buffer.concat(parts)
        parts = []
        pending = 0
        if (index++ === 0 && packet.subarray(0, 8).toString() !== "OpusHead")
          throw new Error("only Ogg Opus audio is supported")
        if (index > 2 && packet.length) yield packet
      }
      parts = parts.map((p) => Buffer.from(p))
      buf = buf.subarray(offset)
    }
  }
}

const FRAME_MS = [10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 10, 20, 2.5, 5, 10, 20]

export const opusSamples = (packet: Uint8Array): number => {
  const toc = packet[0] ?? 0
  const config = toc >> 3
  const ms = config < 16 ? (FRAME_MS[config] as number) : (FRAME_MS[16 + (config % 4)] as number)
  const code = toc & 3
  const frames = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 0x3f : 2
  return ms * 48 * frames
}
