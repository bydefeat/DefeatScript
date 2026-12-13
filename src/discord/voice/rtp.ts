import { Buffer } from "node:buffer"
import { createCipheriv } from "node:crypto"

export const ENCRYPTION_MODE = "aead_aes256_gcm_rtpsize"

export const SILENCE = Buffer.from([0xf8, 0xff, 0xfe])

export const rtpHeader = (sequence: number, timestamp: number, ssrc: number): Buffer => {
  const header = Buffer.alloc(12)
  header[0] = 0x80
  header[1] = 0x78
  header.writeUInt16BE(sequence & 0xffff, 2)
  header.writeUInt32BE(timestamp >>> 0, 4)
  header.writeUInt32BE(ssrc >>> 0, 8)
  return header
}

export const rtpNonce = (counter: number): Buffer => {
  const nonce = Buffer.alloc(12)
  nonce.writeUInt32BE(counter >>> 0, 0)
  return nonce
}

export const sealPacket = (key: Uint8Array, header: Buffer, opus: Uint8Array, counter: number): Buffer => {
  const nonce = rtpNonce(counter)
  const cipher = createCipheriv("aes-256-gcm", key, nonce)
  cipher.setAAD(header)
  return Buffer.concat([header, cipher.update(opus), cipher.final(), cipher.getAuthTag(), nonce.subarray(0, 4)])
}

export const discoveryRequest = (ssrc: number): Buffer => {
  const packet = Buffer.alloc(74)
  packet.writeUInt16BE(1, 0)
  packet.writeUInt16BE(70, 2)
  packet.writeUInt32BE(ssrc >>> 0, 4)
  return packet
}

export const parseDiscovery = (packet: Buffer): { address: string; port: number } => {
  const address = packet.subarray(8, 72).toString("utf8").split("\0")[0] as string
  return { address, port: packet.readUInt16BE(72) }
}
