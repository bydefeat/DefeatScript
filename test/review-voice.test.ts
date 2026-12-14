import { describe, expect, test } from "bun:test"
import { createSocket } from "node:dgram"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ServerWebSocket } from "bun"
import { getVoice, joinVoice } from "@/discord/voice"
import { DaveSession } from "@/discord/voice/dave"
import {
  encryptWithLabel,
  expandWithLabel,
  generateKeyPair,
  mac,
  refHash,
  sealAead,
  signWithLabel,
} from "@/discord/voice/dave/crypto"
import {
  createMember,
  Group,
  groupContext,
  keySchedule,
  type Member,
  parseCommit,
  parseTree,
  treeHash,
} from "@/discord/voice/dave/mls"
import { cat, Reader, u8, u16, u32, u64, vec } from "@/discord/voice/dave/tls"
import { oggPackets } from "@/discord/voice/ogg"
import { start, waitFor } from "@/test/harness"

const EMPTY = new Uint8Array(0)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const page = (packets: Uint8Array[]) => {
  const header = Buffer.alloc(27)
  header.write("OggS", 0)
  header[26] = packets.length
  return Buffer.concat([header, Buffer.from(packets.map((p) => p.length)), ...packets])
}
const head = page([Buffer.concat([Buffer.from("OpusHead"), Buffer.alloc(11)])])
const tags = page([Buffer.from("OpusTags\0\0\0\0\0\0\0\0")])
const frame = (i: number) => page([Buffer.from([0xf8, i & 0xff, 0xaa])])
const oggFile = Buffer.concat([head, tags, frame(0), frame(1), frame(2)])

const external = generateKeyPair()
const externalSender = cat(vec(external.pub), u16(1), vec("voice"))
const ext = vec(cat(u16(5), vec(vec(externalSender))))

const welcome = (alice: Member, bot: Member, groupId: Uint8Array, aliceLeaf = alice.leaf) => {
  const tree = vec(cat(u8(1), u8(1), aliceLeaf, u8(0), u8(1), u8(1), bot.leaf))
  const cth = new Uint8Array(32).fill(7)
  const context = groupContext(groupId, 1n, treeHash(parseTree(tree)), cth, ext)
  const joiner = new Uint8Array(32).fill(9)
  const secrets = keySchedule(joiner, context)
  const tag = mac(secrets.confirm, cth)
  const tbs = cat(context, vec(cat(u16(2), vec(tree))), vec(tag), u32(0))
  const info = cat(tbs, vec(signWithLabel(alice.sig.priv, "GroupInfoTBS", tbs)))
  const key = expandWithLabel(secrets.welcome, "key", EMPTY, 16)
  const nonce = expandWithLabel(secrets.welcome, "nonce", EMPTY, 12)
  const encrypted = sealAead(key, nonce, info)
  const sealed = encryptWithLabel(bot.init.pub, "Welcome", encrypted, cat(vec(joiner), u8(0), vec(EMPTY)))
  const ref = refHash("MLS 1.0 KeyPackage Reference", bot.keyPackage)
  return cat(u16(2), vec(cat(vec(ref), vec(sealed.kem), vec(sealed.ciphertext))), vec(encrypted))
}

const commitMessage = (body: Uint8Array) =>
  cat(
    u16(1),
    u16(1),
    vec(u64(500n)),
    u64(1n),
    u8(1),
    u32(0),
    vec(EMPTY),
    u8(3),
    body,
    vec(EMPTY),
    vec(EMPTY),
    vec(EMPTY),
  )

const daveSession = (channel = "500") => {
  const sent: { op: number; d: unknown }[] = []
  const errors: unknown[] = []
  const session = new DaveSession(
    "1",
    "500",
    (op, d) => sent.push({ op, d }),
    () => {},
    (e) => errors.push(e),
  )
  session.onJson(4, { dave_protocol_version: 1 })
  const bot = (session as unknown as { member: Member }).member
  session.onBinary(25, externalSender)
  session.onJson(11, { user_ids: ["2"] })
  session.onBinary(30, cat(u16(5), welcome(createMember("2"), bot, u64(BigInt(channel)))))
  return { session, sent, errors, group: (session as unknown as { group: Group }).group }
}

describe("review: ogg", () => {
  test("a packet that never ends is rejected instead of buffered forever", async () => {
    const endless = page(Array(255).fill(Buffer.alloc(255)))
    async function* source() {
      yield head
      yield tags
      for (let i = 0; i < 1000; i++) yield endless
    }
    const read = async () => {
      for await (const _ of oggPackets(source())) {
      }
    }
    expect(read()).rejects.toThrow("too large")
  })
})

describe("review: mls validation", () => {
  test("add proposals with a bad key package signature are rejected", () => {
    const kp = createMember("3").keyPackage.slice()
    kp[kp.length - 1] = (kp[kp.length - 1] as number) ^ 1
    expect(() => parseCommit(new Reader(cat(vec(cat(u8(1), u16(1), kp)), u8(0))))).toThrow("key package signature")
  })

  test("welcome trees with a bad leaf signature are rejected", () => {
    const alice = createMember("2")
    const bot = createMember("1")
    const leaf = alice.leaf.slice()
    leaf[leaf.length - 1] = (leaf[leaf.length - 1] as number) ^ 1
    expect(() => new Group(bot, welcome(alice, bot, u64(500n), leaf))).toThrow("invalid leaf node signature")
    expect(new Group(bot, welcome(alice, bot, u64(500n))).identities).toEqual(["2", "1"])
  })

  test("commits from the external sender are rejected", () => {
    const bot = createMember("1")
    const group = new Group(bot, welcome(createMember("2"), bot, u64(500n)))
    const content = cat(vec(u64(500n)), u64(1n), u8(2), u32(0), vec(EMPTY), u8(3), vec(EMPTY), u8(0))
    const sig = signWithLabel(external.priv, "FramedContentTBS", cat(u16(1), u16(1), content))
    expect(() => group.commit(cat(u16(1), u16(1), content, vec(sig), vec(EMPTY)))).toThrow("must come from a member")
  })
})

describe("review: dave session", () => {
  test("welcome for another group id than the channel is refused with op 31", () => {
    expect(daveSession().sent).toEqual([{ op: 23, d: { transition_id: 5 } }])
    const { sent, errors } = daveSession("501")
    expect(sent).toEqual([{ op: 31, d: { transition_id: 5 } }])
    expect(String(errors[0])).toContain("another DAVE group")
  })

  test("commits with inline proposals are refused with op 31", () => {
    const { session, sent, group } = daveSession()
    group.commit = () => true
    session.onBinary(29, cat(u16(6), commitMessage(cat(vec(cat(u8(1), u16(3), u32(1))), u8(0)))))
    expect(sent.at(-1)).toEqual({ op: 31, d: { transition_id: 6 } })
  })

  test("commits that do not cover the queued proposals are refused with op 31", () => {
    const { session, sent, group } = daveSession()
    group.commit = () => true
    group.proposals.set("aa", { type: 3, removed: 1 })
    session.onBinary(29, cat(u16(6), commitMessage(cat(vec(EMPTY), u8(0)))))
    expect(sent.at(-1)).toEqual({ op: 31, d: { transition_id: 6 } })
  })
})

type Ws = ServerWebSocket<undefined>

const fakeVoice = async (
  opts: {
    onIdentify?: (ws: Ws, n: number) => boolean
    discovery?: "ignore" | "short"
    afterReady?: (ws: Ws) => void
    heartbeat?: number
    ack?: boolean
  } = {},
) => {
  const key = Array.from({ length: 32 }, (_, i) => i)
  const received: { op: number; d: Record<string, unknown> }[] = []
  const rtp: number[] = []
  const udp = createSocket("udp4")
  udp.on("message", (msg, rinfo) => {
    if (msg.length !== 74) return void rtp.push(performance.now())
    if (opts.discovery === "ignore") return
    if (opts.discovery === "short") return void udp.send(Buffer.alloc(10), rinfo.port, rinfo.address)
    const res = Buffer.alloc(74)
    res.writeUInt16BE(2, 0)
    res.write(rinfo.address, 8)
    res.writeUInt16BE(rinfo.port, 72)
    udp.send(res, rinfo.port, rinfo.address)
  })
  await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r))
  let identifies = 0
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 })),
    websocket: {
      message(ws, raw) {
        const p = JSON.parse(String(raw))
        received.push(p)
        const send = (op: number, d: unknown) => ws.send(JSON.stringify({ op, d }))
        if (p.op === 0) {
          if (opts.onIdentify?.(ws, ++identifies)) return
          send(8, { heartbeat_interval: opts.heartbeat ?? 30_000 })
          send(2, { ssrc: 42, ip: "127.0.0.1", port: udp.address().port, modes: ["aead_aes256_gcm_rtpsize"] })
        }
        if (p.op === 3 && opts.ack) send(6, { t: p.d.t })
        if (p.op === 1) {
          send(4, { mode: p.d.data.mode, secret_key: key })
          opts.afterReady?.(ws)
        }
      },
    },
  })
  return {
    received,
    rtp,
    identifies: () => received.filter((p) => p.op === 0).length,
    endpoint: `ws://localhost:${server.port}`,
    stop: () => {
      server.stop(true)
      udp.close()
    },
  }
}

const connect = async (endpoint: string) => {
  // the audio test servers run on localhost
  const { discord, client, errors } = await start([], { allowPrivateNetwork: true })
  const joined = joinVoice(client, "400", "500")
  await waitFor(() => discord.received.some((p) => p.op === 4))
  discord.dispatch("VOICE_STATE_UPDATE", { guild_id: "400", channel_id: "500", user_id: "1", session_id: "vs" })
  discord.dispatch("VOICE_SERVER_UPDATE", { guild_id: "400", token: "vt", endpoint })
  return { discord, client, errors, joined }
}

describe("review: voice connection", () => {
  test("a malformed gateway frame is reported instead of crashing", async () => {
    const voice = await fakeVoice({ afterReady: (ws) => ws.send("{not json") })
    try {
      const { joined, errors } = await connect(voice.endpoint)
      await joined
      await waitFor(() => errors.length > 0)
      expect(errors[0]).toBeInstanceOf(SyntaxError)
    } finally {
      voice.stop()
    }
  })

  test("a heartbeat without an ACK closes the zombie socket and resumes", async () => {
    const voice = await fakeVoice({ heartbeat: 50 })
    try {
      const { joined } = await connect(voice.endpoint)
      await joined
      await waitFor(() => voice.received.some((p) => p.op === 7), 3000)
      expect(voice.received.find((p) => p.op === 7)?.d).toMatchObject({ server_id: "400", session_id: "vs" })
    } finally {
      voice.stop()
    }
  })

  test("acknowledged heartbeats keep the socket", async () => {
    const voice = await fakeVoice({ heartbeat: 50, ack: true })
    try {
      const { joined } = await connect(voice.endpoint)
      await joined
      await sleep(400)
      expect(voice.received.filter((p) => p.op === 3).length).toBeGreaterThan(3)
      expect(voice.received.some((p) => p.op === 7)).toBe(false)
    } finally {
      voice.stop()
    }
  })

  test("close 4006 identifies again instead of giving up", async () => {
    const voice = await fakeVoice({ afterReady: (ws) => voice.identifies() === 1 && ws.close(4006) })
    try {
      const { joined, client } = await connect(voice.endpoint)
      await joined
      await waitFor(() => voice.identifies() === 2, 3000)
      await waitFor(() => getVoice(client, "400")?.ready === true)
    } finally {
      voice.stop()
    }
  })

  test("close 4014 waits for a new voice server before reconnecting", async () => {
    const voice = await fakeVoice({
      afterReady: (ws) => voice.identifies() === 1 && setTimeout(() => ws.close(4014), 50),
    })
    try {
      const { joined, client, discord } = await connect(voice.endpoint)
      await joined
      await waitFor(() => getVoice(client, "400")?.ready === false)
      discord.dispatch("VOICE_STATE_UPDATE", { guild_id: "400", channel_id: "501", user_id: "1", session_id: "vs" })
      await sleep(300)
      expect(voice.identifies()).toBe(1)
      discord.dispatch("VOICE_SERVER_UPDATE", { guild_id: "400", token: "vt2", endpoint: voice.endpoint })
      await waitFor(() => voice.identifies() === 2)
      expect(voice.received.filter((p) => p.op === 0).at(-1)?.d.token).toBe("vt2")
    } finally {
      voice.stop()
    }
  })

  test("leaving during IP discovery does not crash on the closed UDP socket", async () => {
    const voice = await fakeVoice({ discovery: "ignore" })
    try {
      const { joined, client } = await connect(voice.endpoint)
      await waitFor(() => voice.identifies() === 1)
      await sleep(100)
      getVoice(client, "400")?.destroy()
      expect(joined).rejects.toThrow()
      await sleep(1500)
    } finally {
      voice.stop()
    }
  })

  test("a malformed IP discovery reply fails the join instead of crashing", async () => {
    const voice = await fakeVoice({ discovery: "short" })
    try {
      const { joined } = await connect(voice.endpoint)
      expect(joined).rejects.toThrow()
      await joined.catch(() => {})
    } finally {
      voice.stop()
    }
  })

  test("concurrent enqueues on an idle connection queue instead of replacing each other", async () => {
    const voice = await fakeVoice()
    const dir = mkdtempSync(join(tmpdir(), "voice-"))
    const a = join(dir, "a.ogg")
    const b = join(dir, "b.ogg")
    writeFileSync(a, oggFile)
    writeFileSync(b, oggFile)
    try {
      const { joined, client } = await connect(voice.endpoint)
      const c = await joined
      await Promise.all([c.enqueue(a), c.enqueue(b)])
      expect(c.current).toBe(a)
      expect(c.queue).toEqual([b])
      await waitFor(() => c.current === b)
      c.stop()
      expect(getVoice(client, "400")).toBe(c)
    } finally {
      voice.stop()
    }
  })

  test("stop and destroy cancel a stalled HTTP audio stream", async () => {
    const voice = await fakeVoice()
    let aborted = 0
    let requests = 0
    const http = Bun.serve({
      port: 0,
      fetch(req) {
        requests++
        req.signal.addEventListener("abort", () => aborted++)
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(Buffer.concat([head, tags, frame(0)]))
            },
          }),
        )
      },
    })
    try {
      const { joined } = await connect(voice.endpoint)
      const c = await joined
      await c.play(`http://localhost:${http.port}/a.ogg`)
      await sleep(100)
      c.stop()
      await waitFor(() => aborted === 1)
      const loading = c.play(`http://localhost:${http.port}/b.ogg`)
      c.destroy()
      await loading
      // destroyed before the request went out (the URL is still being checked) or while it streams:
      // either way no request is left open
      await sleep(50)
      await waitFor(() => aborted === requests)
    } finally {
      http.stop(true)
      voice.stop()
    }
  })

  test("pacing does not burst after the source stalls", async () => {
    const voice = await fakeVoice()
    const http = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(c) {
              c.enqueue(Buffer.concat([head, tags, frame(0)]))
              await sleep(600)
              c.enqueue(Buffer.concat(Array.from({ length: 20 }, (_, i) => frame(i + 1))))
              c.close()
            },
          }),
        ),
    })
    try {
      const { joined } = await connect(voice.endpoint)
      const c = await joined
      await c.play(`http://localhost:${http.port}/a.ogg`)
      await waitFor(() => voice.rtp.length >= 21, 3000)
      const after = voice.rtp.slice(1, 21)
      expect((after.at(-1) as number) - (after[0] as number)).toBeGreaterThan(250)
    } finally {
      http.stop(true)
      voice.stop()
    }
  })
})

test("local audio paths need allowUnsafe", async () => {
  const { start, waitFor } = await import("@/test/harness")
  const { discord, errors } = await start([{ name: "p", code: "$playAudio[.env;400]" }])
  discord.message("!p")
  await waitFor(() => errors.length === 1)
  expect(String(errors[0])).toContain("allowUnsafe")
})
