import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compile, Registry, run, Scope, stdlib } from "@/core"
import { enums } from "@/discord/enums"
import { reply, start, waitFor } from "@/test/harness"

const registry = new Registry(...stdlib)
// the test servers run on localhost, which scripts may only reach when private addresses are allowed
const local = { allowPrivate: true }
const exec = (code: string) => run(compile(code, registry, { allowUnsafe: true }), { net: local })

test("system functions return typed values", async () => {
  expect(Number(await exec("$cpuCores"))).toBeGreaterThan(0)
  expect(await exec("$os")).toBe(process.platform)
  expect(await exec("$networkCardNames")).toContain(", ")
})

test("file functions are unsafe and round-trip", async () => {
  expect(() => compile("$readFile[x]", registry)).toThrow(/unsafe/)
  const dir = (await mkdtemp(join(tmpdir(), "sys-"))).replaceAll("\\", "/")
  const file = `${dir}/a.txt`
  expect(
    await exec(
      `$writeFile[${file};hi]$appendFile[${file}; there]$readFile[${file}]|$fileSize[${file}]|$isFile[${file}]|$isDirectory[${file}]|$pathExtensionName[${file}]`,
    ),
  ).toBe("hi there|8|true|false|.txt")
  await exec(`$moveFile[${file};${dir}/b.txt]`)
  expect(await exec(`$fileExists[${file}]|$readDir[${dir};,]`)).toBe("false|b.txt")
  await exec(`$deleteFile[${dir}]`)
  expect(await exec(`$fileExists[${dir}]`)).toBe("false")
})

test("http request keeps headers and decodes json", async () => {
  using server = Bun.serve({
    port: 0,
    fetch: async (req) => Response.json({ auth: req.headers.get("x-key"), body: await req.text() }),
  })
  expect(
    await exec(
      `$httpAddHeader[x-key;a;b]$httpSetBody[ping]$httpRequest[${server.url};POST]|$httpResult[auth]|$httpResult[body]|$httpGetHeader[content-type]`,
    ),
  ).toBe("200|a;b|ping|application/json;charset=utf-8")
  expect(await exec(`$httpSetContentType[Text]$httpRequest[${server.url};GET;r]$get[r]`)).toBe(
    '200{"auth":null,"body":""}',
  )
})

test("websocket send and receive", async () => {
  using server = Bun.serve({
    port: 0,
    fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no")),
    websocket: {
      message: (ws, msg) => {
        ws.send(msg)
      },
    },
  })
  const scope = new Scope()
  const code = `$let[id;$ws[ws://localhost:${server.port}]]$wsOn[$get[id];message;$let[got;$get[data]];data]$wsOn[$get[id];open;$wsSend[$get[id];{"a":1}];_]`
  await run(compile(code, registry), { scope, net: local })
  await waitFor(() => scope.get("got") !== undefined)
  expect(scope.get("got")).toEqual({ a: 1 })
  expect(await run(compile(`$wsState[${scope.get("id")}]$wsClose[${scope.get("id")}]`, registry))).toBe("Open")
})

test("enums export every value", () => {
  expect(enums.HTTPContentType).toEqual(["Json", "Text"])
  expect(Object.keys(enums).length).toBeGreaterThan(90)
})

test("unsafe functions: eval, function, load contexts", async () => {
  const { discord } = await start(
    [
      { name: "e", code: "$eval[$sum[1;2]]-$function[a;$return[x];b]" },
      { name: "u", code: "$instanceName,$loadUserContext[301]$instanceName" },
      { name: "x", code: "$try[$eval[$message];$error]" },
    ],
    { allowUnsafe: true },
  )
  discord.routes.set("GET /users/301", { id: "301", username: "other" })
  expect((await reply(discord, "!e"))?.content).toBe("3-x")
  expect((await reply(discord, "!u"))?.content).toBe("Message,User")
  expect((await reply(discord, "!x $exec[whoami]"))?.content).toContain("unsafe")
})
