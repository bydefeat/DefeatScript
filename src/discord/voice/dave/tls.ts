import { Buffer } from "node:buffer"

export const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

export const u8 = (n: number) => Uint8Array.of(n)
export const u16 = (n: number) => Uint8Array.of(n >> 8, n & 0xff)
export const u32 = (n: number) => Uint8Array.of(n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff)
export const u64 = (n: bigint) => {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, n)
  return out
}

export const text = (s: string) => new TextEncoder().encode(s)

export const varint = (n: number): Uint8Array => {
  if (n < 0x40) return u8(n)
  if (n < 0x4000) return u16(n | 0x4000)
  if (n < 0x40000000) return u32((n | 0x80000000) >>> 0)
  throw new Error("vector too long")
}

export const vec = (data: Uint8Array | string): Uint8Array => {
  const bytes = typeof data === "string" ? text(data) : data
  return cat(varint(bytes.length), bytes)
}

export const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")

export class Reader {
  readonly data: Uint8Array
  pos: number

  constructor(data: Uint8Array, pos = 0) {
    this.data = data
    this.pos = pos
  }

  get done(): boolean {
    return this.pos >= this.data.length
  }

  bytes(n: number): Uint8Array {
    if (this.pos + n > this.data.length) throw new Error("truncated MLS message")
    const out = this.data.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }

  u8(): number {
    return this.bytes(1)[0] as number
  }

  u16(): number {
    const b = this.bytes(2)
    return ((b[0] as number) << 8) | (b[1] as number)
  }

  u32(): number {
    const b = this.bytes(4)
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0)
  }

  u64(): bigint {
    const b = this.bytes(8)
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0)
  }

  varint(): number {
    const first = this.u8()
    const prefix = first >> 6
    if (prefix === 3) throw new Error("invalid MLS varint")
    let n = first & 0x3f
    for (let i = 1; i < 1 << prefix; i++) n = n * 256 + this.u8()
    if (prefix > 0 && n < 1 << (8 * (1 << (prefix - 1)) - 2)) throw new Error("non-minimal MLS varint")
    return n
  }

  vec(): Uint8Array {
    return this.bytes(this.varint())
  }

  list<T>(item: (r: Reader) => T): T[] {
    const r = new Reader(this.vec())
    const out: T[] = []
    while (!r.done) out.push(item(r))
    return out
  }

  optional<T>(item: (r: Reader) => T): T | undefined {
    const present = this.u8()
    if (present > 1) throw new Error("invalid MLS optional")
    return present ? item(this) : undefined
  }

  since(start: number): Uint8Array {
    return this.data.subarray(start, this.pos)
  }
}

export const unhex = (s: string) => new Uint8Array(Buffer.from(s, "hex"))
