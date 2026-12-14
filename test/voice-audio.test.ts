import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { defaultNet } from "@/core"
import { openAudio, transcode } from "@/discord/voice/audio"
import { oggPackets } from "@/discord/voice/ogg"

const wav = (seconds: number): Buffer<ArrayBuffer> => {
  const rate = 8000
  const samples = rate * seconds
  const out = Buffer.alloc(44 + samples * 2) as Buffer<ArrayBuffer>
  out.write("RIFF", 0)
  out.writeUInt32LE(36 + samples * 2, 4)
  out.write("WAVEfmt ", 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(rate, 24)
  out.writeUInt32LE(rate * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write("data", 36)
  out.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++)
    out.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), 44 + i * 2)
  return out
}

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0

test.skipIf(!hasFfmpeg)("non Ogg Opus audio is transcoded through ffmpeg", async () => {
  const body = wav(1)
  const server = Bun.serve({ port: 0, fetch: () => new Response(body) })
  try {
    let packets = 0
    for await (const _ of oggPackets(
      await openAudio(`http://localhost:${server.port}/a.wav`, new AbortController().signal, {
        ...defaultNet,
        allowPrivate: true,
      }),
    ))
      packets++
    expect(packets).toBeGreaterThan(40)
  } finally {
    server.stop(true)
  }
})

test.skipIf(!hasFfmpeg)("undecodable audio reports the ffmpeg error", async () => {
  const run = async () => {
    for await (const _ of transcode(
      (async function* () {
        yield new Uint8Array(100)
      })(),
      new AbortController().signal,
    ));
  }
  await expect(run()).rejects.toThrow("ffmpeg could not decode the audio")
})

test("a missing ffmpeg gives a clear error", async () => {
  const previous = process.env.FFMPEG_PATH
  process.env.FFMPEG_PATH = "definitely-not-ffmpeg-binary"
  try {
    const run = async () => {
      for await (const _ of transcode(
        (async function* () {
          yield wav(1)
        })(),
        new AbortController().signal,
      ));
    }
    await expect(run()).rejects.toThrow("needs ffmpeg on PATH")
  } finally {
    if (previous === undefined) delete process.env.FFMPEG_PATH
    else process.env.FFMPEG_PATH = previous
  }
})
