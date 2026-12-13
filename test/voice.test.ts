import { describe, expect, test } from "bun:test"
import { createDecipheriv } from "node:crypto"
import { createSocket } from "node:dgram"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DAVE_REQUIRED } from "@/discord/voice"
import { oggPackets, opusSamples } from "@/discord/voice/ogg"
import { discoveryRequest, parseDiscovery, rtpHeader, rtpNonce, sealPacket } from "@/discord/voice/rtp"
import { reply, start, waitFor } from "@/test/harness"

const page = (packets: Uint8Array[], continued = false, partial = false) => {
  const lacing: number[] = []
  for (const p of packets) {
    let n = p.length
    while (n >= 255) {
      lacing.push(255)
      n -= 255
    }
    lacing.push(n)
  }
  if (partial) lacing.pop()
  const header = Buffer.alloc(27)
  header.write("OggS", 0)
  header[5] = continued ? 1 : 0
  header[26] = lacing.length
  return Buffer.concat([header, Buffer.from(lacing), ...packets])
}

const head = Buffer.concat([Buffer.from("OpusHead"), Buffer.alloc(11)])
const tags = Buffer.from("OpusTags\0\0\0\0\0\0\0\0")
const frames = [0, 1, 2].map((i) => Buffer.from([0xf8, i, 0xaa, 0xbb]))
const oggFile = Buffer.concat([page([head]), page([tags]), page(frames)])

async function* chunks(data: Uint8Array, size: number) {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size)
}

const collect = async (source: AsyncIterable<Uint8Array>) => {
  const out: Uint8Array[] = []
  for await (const p of oggPackets(source)) out.push(p)
  return out
}

const open = (key: Uint8Array, data: Uint8Array) => {
  const packet = Buffer.from(data)
  const nonce = Buffer.alloc(12)
  packet.copy(nonce, 0, packet.length - 4)
  const decipher = createDecipheriv("aes-256-gcm", key, nonce)
  decipher.setAAD(packet.subarray(0, 12))
  decipher.setAuthTag(packet.subarray(packet.length - 20, packet.length - 4))
  return Buffer.concat([decipher.update(packet.subarray(12, packet.length - 20)), decipher.final()])
}

describe("ogg", () => {
  test("demuxes Opus packets across arbitrary chunk boundaries", async () => {
    for (const size of [1, 7, 4096]) expect(await collect(chunks(oggFile, size))).toEqual(frames)
  })

  test("joins packets spanning segments and pages", async () => {
    const big = Buffer.alloc(600, 7)
    big[0] = 0xf8
    const file = Buffer.concat([
      page([head]),
      page([tags]),
      page([big.subarray(0, 510)], false, true),
      page([big.subarray(510)], true),
    ])
    expect(await collect(chunks(file, 100))).toEqual([big])
  })

  test("rejects non-Opus and non-Ogg input", async () => {
    expect(collect(chunks(Buffer.from("not ogg at all, definitely not ogg"), 8))).rejects.toThrow("not an Ogg")
    expect(collect(chunks(page([Buffer.from("vorbis")]), 8))).rejects.toThrow("only Ogg Opus")
  })

  test("reads frame duration from the TOC byte", () => {
    expect(opusSamples(Uint8Array.of(0xf8))).toBe(960)
    expect(opusSamples(Uint8Array.of(0xf9))).toBe(1920)
    expect(opusSamples(Uint8Array.of(0x18))).toBe(2880)
    expect(opusSamples(Uint8Array.of(0xfb, 0x03))).toBe(2880)
  })
})

describe("rtp", () => {
  test("builds header and nonce", () => {
    expect(rtpHeader(0x10001, 2 ** 32 + 5, 42).toString("hex")).toBe("80780001000000050000002a")
    expect(rtpNonce(2 ** 32 + 1).toString("hex")).toBe("000000010000000000000000")
  })

  test("aead_aes256_gcm_rtpsize round-trip", () => {
    const key = new Uint8Array(32).fill(9)
    const header = rtpHeader(1, 960, 42)
    const packet = sealPacket(key, header, frames[0] as Buffer, 7)
    expect(packet.subarray(0, 12)).toEqual(header)
    expect(packet.subarray(-4).toString("hex")).toBe("00000007")
    expect(open(key, packet).equals(frames[0] as Buffer)).toBe(true)
    packet[0] = 0x90
    expect(() => open(key, packet)).toThrow()
  })

  test("IP discovery packet", () => {
    expect(discoveryRequest(42).subarray(0, 8).toString("hex")).toBe("000100460000002a")
    const res = discoveryRequest(42)
    res.writeUInt16BE(2, 0)
    res.write("203.0.113.9", 8)
    res.writeUInt16BE(50000, 72)
    expect(parseDiscovery(res)).toEqual({ address: "203.0.113.9", port: 50000 })
  })
})

const fakeVoice = async (onIdentify?: (ws: { close: (code: number) => void }) => boolean) => {
  const key = Array.from({ length: 32 }, (_, i) => i)
  const received: { op: number; d: Record<string, unknown> }[] = []
  const rtp: Buffer[] = []
  const udp = createSocket("udp4")
  udp.on("message", (msg, rinfo) => {
    if (msg.length !== 74) return void rtp.push(msg)
    const res = Buffer.alloc(74)
    res.writeUInt16BE(2, 0)
    res.writeUInt16BE(70, 2)
    res.write(rinfo.address, 8)
    res.writeUInt16BE(rinfo.port, 72)
    udp.send(res, rinfo.port, rinfo.address)
  })
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r))
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      message(ws, raw) {
        const p = JSON.parse(String(raw))
        received.push(p)
        const send = (op: number, d: unknown) => ws.send(JSON.stringify({ op, d, seq: received.length }))
        if (p.op === 0) {
          if (onIdentify?.(ws)) return
          send(8, { heartbeat_interval: 30_000 })
          send(2, { ssrc: 42, ip: "127.0.0.1", port: udp.address().port, modes: ["aead_aes256_gcm_rtpsize"] })
        }
        if (p.op === 1) send(4, { mode: p.d.data.mode, secret_key: key })
      },
    },
  })
  return {
    key: new Uint8Array(key),
    received,
    rtp,
    endpoint: `ws://localhost:${server.port}`,
    stop: () => {
      server.stop(true)
      udp.close()
    },
  }
}

const answerJoin = (discord: Awaited<ReturnType<typeof start>>["discord"], endpoint: string) =>
  waitFor(() => discord.received.some((p) => p.op === 4)).then(() => {
    discord.dispatch("VOICE_STATE_UPDATE", { guild_id: "400", channel_id: "500", user_id: "1", session_id: "vs" })
    discord.dispatch("VOICE_SERVER_UPDATE", { guild_id: "400", token: "vt", endpoint })
  })

describe("voice connection", () => {
  test("joins via gateway op 4, connects, plays an Ogg file and leaves", async () => {
    const voice = await fakeVoice()
    const file = join(mkdtempSync(join(tmpdir(), "voice-")), "a.ogg")
    writeFileSync(file, oggFile)
    try {
      const { discord } = await start(
        [
          { name: "join", code: "$joinVC[500;;false;true]joined $voiceConnected" },
          { name: "play", code: `$playAudio[${file.replaceAll("\\", "/")}]$isPlaying` },
          { name: "leave", code: "$leaveVC[]left $voiceConnected" },
        ],
        { allowUnsafe: true },
      )
      const joined = reply(discord, "!join")
      await answerJoin(discord, voice.endpoint)
      expect((await joined)?.content).toBe("joined true")
      expect(discord.received.find((p) => p.op === 4)?.d).toEqual({
        guild_id: "400",
        channel_id: "500",
        self_mute: false,
        self_deaf: true,
      })
      expect(voice.received[0]).toEqual({
        op: 0,
        d: { server_id: "400", user_id: "1", session_id: "vs", token: "vt", max_dave_protocol_version: 1 },
      })
      expect(voice.received[1]?.d).toEqual({
        protocol: "udp",
        data: { address: "127.0.0.1", port: expect.any(Number), mode: "aead_aes256_gcm_rtpsize" },
      })

      expect((await reply(discord, "!play"))?.content).toBe("true")
      await waitFor(() => voice.rtp.length === 8)
      const opus = voice.rtp.map((p) => open(voice.key, p))
      expect(opus).toEqual([...frames, ...Array(5).fill(Buffer.from([0xf8, 0xff, 0xfe]))])
      expect(voice.rtp.map((p) => p.readUInt16BE(2))).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      expect(voice.rtp.map((p) => p.readUInt32BE(4))).toEqual([0, 960, 1920, 2880, 3840, 4800, 5760, 6720])
      await waitFor(() => voice.received.filter((p) => p.op === 5).length === 2)
      expect(voice.received.filter((p) => p.op === 5).map((p) => p.d.speaking)).toEqual([1, 0])

      expect((await reply(discord, "!leave"))?.content).toBe("left false")
      expect(discord.received.filter((p) => p.op === 4).at(-1)?.d).toMatchObject({ channel_id: null })
    } finally {
      voice.stop()
    }
  })

  test("explains DAVE when the voice server requires it (close 4017)", async () => {
    const voice = await fakeVoice((ws) => {
      ws.close(4017)
      return true
    })
    try {
      const { discord, errors } = await start([{ name: "join", code: "$joinVC[500]joined" }])
      discord.message("!join")
      await answerJoin(discord, voice.endpoint)
      await waitFor(() => errors.length > 0)
      expect(String(errors[0])).toContain(DAVE_REQUIRED)
    } finally {
      voice.stop()
    }
  })
})
