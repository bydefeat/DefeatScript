import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type ClientOptions, DefeatClient } from "@/discord"
import { notify } from "@/discord/interactions"
import { fakeDiscord, reply, start, waitFor } from "@/test/harness"

type Fake = Awaited<ReturnType<typeof start>>["discord"]

const interact = (discord: Fake, data: Record<string, unknown>, type = 3, extra: Record<string, unknown> = {}) => {
  discord.routes.set("POST /interactions/9/tok/callback", null)
  discord.dispatch("INTERACTION_CREATE", {
    id: "9",
    application_id: "1",
    token: "tok",
    type,
    guild_id: "400",
    channel_id: "200",
    member: { user: { id: "300", username: "vani" } },
    data,
    ...extra,
  })
}

const callbacks = async (discord: Fake, count = 1) => {
  await waitFor(() => discord.requests.filter((r) => r.path.startsWith("/interactions/")).length >= count)
  return discord.requests
    .filter((r) => r.path.startsWith("/interactions/"))
    .map((r) => r.body as { type: number; data: Record<string, unknown> })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe("interaction pipeline", () => {
  test("routes components by custom ID and replies through the callback", async () => {
    const { discord } = await start([
      {
        type: "interactionCreate",
        name: "btn",
        code: "$ephemeral$addActionRow$addButton[ok;OK;Success]clicked $customID $isButton",
      },
      { type: "interactionCreate", name: "other", code: "never" },
    ])
    interact(discord, { custom_id: "btn", component_type: 2 })
    const [body] = await callbacks(discord)
    expect(body?.type).toBe(4)
    expect(body?.data.content).toBe("clicked btn true")
    expect(body?.data.flags).toBe(64)
    expect(body?.data.components).toEqual([
      { type: 1, components: [{ type: 2, style: 3, disabled: false, custom_id: "ok", label: "OK" }] },
    ])
    await sleep(30)
    expect(await callbacks(discord)).toHaveLength(1)
  })

  test("shows modals and reads submitted fields", async () => {
    const { discord } = await start([
      { type: "interactionCreate", name: "open", code: "$modal[form;Title]$addTextInput[name;Your name;Short;true]" },
      { type: "interactionCreate", name: "form", code: "$deferUpdate$interactionFollowUp[hi $input[name]]" },
    ])
    interact(discord, { custom_id: "open", component_type: 2 })
    const [modal] = await callbacks(discord)
    expect(modal).toEqual({
      type: 9,
      data: {
        custom_id: "form",
        title: "Title",
        components: [
          { type: 18, label: "Your name", component: { type: 4, custom_id: "name", style: 1, required: true } },
        ],
      },
    })
    discord.routes.set("POST /webhooks/1/tok", { id: "77" })
    interact(
      discord,
      { custom_id: "form", components: [{ type: 18, component: { type: 4, custom_id: "name", value: "vani" } }] },
      5,
    )
    await waitFor(() => discord.requests.some((r) => r.path === "/webhooks/1/tok"))
    expect((await callbacks(discord, 2))[1]?.type).toBe(6)
    expect(discord.requests.find((r) => r.path === "/webhooks/1/tok")?.body).toMatchObject({ content: "hi vani" })
  })

  test("loads, syncs and runs slash commands from a folder tree", async () => {
    const dir = mkdtempSync(join(tmpdir(), "slash-"))
    mkdirSync(join(dir, "admin"))
    writeFileSync(
      join(dir, "add.ts"),
      `export default { data: { name: "add", description: "adds", options: [{ name: "n", description: "n", type: 4 }] }, code: "$math[$option[n]+1] $applicationCommandDisplay" }`,
    )
    writeFileSync(join(dir, "admin", "config.json"), JSON.stringify({ description: "admin tools" }))
    writeFileSync(
      join(dir, "admin", "ban.ts"),
      `export default { data: { name: "ban", description: "bans" }, code: "banned $applicationSubCommandName $isSlashCommand" }`,
    )
    const discord = fakeDiscord()
    discord.routes.set("PUT /applications/1/commands", [])
    const client = new DefeatClient({ token: "t", api: discord.api, applicationCommands: dir } as ClientOptions)
    await client.login()
    const sync = discord.requests.find((r) => r.method === "PUT")
    expect(sync?.path).toBe("/applications/1/commands")
    expect(sync?.body).toEqual([
      { name: "add", description: "adds", options: [{ name: "n", description: "n", type: 4 }] },
      {
        description: "admin tools",
        name: "admin",
        type: 1,
        options: [{ name: "ban", description: "bans", type: 1 }],
      },
    ])
    interact(discord, { id: "5", name: "add", type: 1, options: [{ name: "n", type: 4, value: 41 }] }, 2)
    expect((await callbacks(discord))[0]?.data.content).toBe("42 /add n: 41")
    interact(discord, { id: "6", name: "admin", type: 1, options: [{ name: "ban", type: 1, options: [] }] }, 2)
    expect((await callbacks(discord, 2))[1]?.data.content).toBe("banned ban true")
    client.destroy()
    discord.stop()
  })

  test("awaits a component on a message", async () => {
    const { discord } = await start([
      { name: "wait", code: "$awaitComponent[200;55;$customID==yes;$interactionUpdate[got it];1s]" },
    ])
    discord.message("!wait")
    await sleep(50)
    interact(discord, { custom_id: "no", component_type: 2 }, 3, { message: { id: "55" } })
    interact(discord, { custom_id: "yes", component_type: 2 }, 3, { message: { id: "55" } })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("true")
    expect(await callbacks(discord)).toEqual([{ type: 7, data: expect.objectContaining({ content: "got it" }) }])
  })

  test("awaits a message", async () => {
    const { discord, client } = await start([{ name: "ask", code: "$awaitMessage[200;m;$env[m]==8;1s]" }])
    discord.message("!ask")
    await sleep(50)
    notify(client, "MESSAGE_CREATE", { id: "7", channel_id: "200" })
    notify(client, "MESSAGE_CREATE", { id: "8", channel_id: "200" })
    await waitFor(() => discord.posts.length === 1)
    expect(discord.posts[0]?.body.content).toBe("8")
  })
})

describe("components", () => {
  test("builds components v2 containers and sections", async () => {
    const { discord } = await start([
      {
        name: "v2",
        code: "$addContainer[$addTextDisplay[hi]$addSection[$addTextDisplay[x]$addThumbnail[https://i.png]];Red]$addActionRow$addButton[a;A;Primary]$addButton[b;B;Danger]$disableButtons$deleteComponent[b]",
      },
    ])
    const body = await reply(discord, "!v2")
    expect(body?.flags).toBe(1 << 15)
    expect(body?.components).toEqual([
      {
        type: 17,
        spoiler: false,
        accent_color: 0xed4245,
        components: [
          { type: 10, content: "hi" },
          {
            type: 9,
            components: [{ type: 10, content: "x" }],
            accessory: { type: 11, media: { url: "https://i.png" }, spoiler: false },
          },
        ],
      },
      { type: 1, components: [{ type: 2, style: 1, disabled: true, custom_id: "a", label: "A" }] },
    ])
  })

  test("edits components of an existing message", async () => {
    const { discord } = await start([{ name: "off", code: "$disableButtonsOf[200;55]" }])
    discord.routes.set("GET /channels/200/messages/55", {
      components: [
        {
          type: 1,
          components: [
            { type: 2, custom_id: "a", style: 1 },
            { type: 3, custom_id: "s" },
          ],
        },
      ],
    })
    discord.routes.set("PATCH /channels/200/messages/55", {})
    expect((await reply(discord, "!off"))?.content).toBe("true")
    expect(discord.requests.find((r) => r.method === "PATCH")?.body).toEqual({
      components: [
        {
          type: 1,
          components: [
            { type: 2, custom_id: "a", style: 1, disabled: true },
            { type: 3, custom_id: "s" },
          ],
        },
      ],
    })
  })

  test("select menus with options", async () => {
    const { discord } = await start([
      {
        name: "menu",
        code: "$addActionRow$addStringSelectMenu[pick;Choose]$addOption[One;first;1;🔥]$editOption[One;Uno]",
      },
    ])
    const body = await reply(discord, "!menu")
    expect(body?.components).toEqual([
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: "pick",
            disabled: false,
            placeholder: "Choose",
            options: [{ label: "Uno", value: "1", default: false, description: "first", emoji: { name: "🔥" } }],
          },
        ],
      },
    ])
  })

  test("collapsibles, overflow menus and thumbnail sizes", async () => {
    const { discord } = await start([
      {
        name: "news",
        code: "$addCollapsible[$addCollapsibleItem[Patch 1.2;Fixes;true;$addTextDisplay[a]$addActionRow$addButton[x;X;Primary]]$addCollapsibleItem[Patch 1.1;;;$addTextDisplay[b]]]$addSection[$addTextDisplay[s]$addThumbnail[https://i.png;;;Small]]$addActionRow$addButton[mute;Mute;Primary]$addOverflowMenu$addMenuGroup[More]$addMenuItem[kick;Kick]$addMenuItem[ban;Ban;Danger;Bans them]$addMenuGroup$addMenuItem[https://x.y;History;Link]$disableComponents$deleteComponent[x]",
      },
    ])
    const body = await reply(discord, "!news")
    expect(body?.flags).toBe(1 << 15)
    expect(body?.components).toEqual([
      {
        type: 24,
        items: [
          { label: "Patch 1.2", description: "Fixes", expanded: true, components: [{ type: 10, content: "a" }] },
          { label: "Patch 1.1", components: [{ type: 10, content: "b" }] },
        ],
      },
      {
        type: 9,
        components: [{ type: 10, content: "s" }],
        accessory: { type: 11, media: { url: "https://i.png" }, spoiler: false, size: 4 },
      },
      {
        type: 1,
        components: [
          { type: 2, style: 1, disabled: true, custom_id: "mute", label: "Mute" },
          {
            type: 25,
            groups: [
              {
                label: "More",
                components: [
                  { type: 26, label: "Kick", style: 1, custom_id: "kick", disabled: true },
                  { type: 26, label: "Ban", style: 2, custom_id: "ban", description: "Bans them", disabled: true },
                ],
              },
              { components: [{ type: 26, label: "History", style: 3, url: "https://x.y", disabled: true }] },
            ],
          },
        ],
      },
    ])
  })

  test("rejects an empty collapsible item, a full overflow menu and an item outside a collapsible", async () => {
    const { discord, errors } = await start([
      { name: "empty", code: "$addCollapsible[$addCollapsibleItem[A;;;]]" },
      {
        name: "full",
        code: "$addActionRow$addOverflowMenu$addMenuItem[1;1]$addMenuItem[2;2]$addMenuItem[3;3]$addMenuItem[4;4]$addMenuItem[5;5]$addMenuItem[6;6]$addMenuItem[7;7]$addMenuItem[8;8]$addMenuItem[9;9]",
      },
      { name: "orphan", code: "$addCollapsibleItem[A;;;$addTextDisplay[a]]" },
    ])
    for (const cmd of ["!empty", "!full", "!orphan"]) discord.message(cmd)
    await waitFor(() => errors.length >= 3)
    const text = errors.map(String).join("\n")
    expect(text).toContain("item 1 is empty")
    expect(text).toContain("item list is 9 long, the limit is 8")
    expect(text).toContain("$addCollapsibleItem: use it inside $addCollapsible")
    expect(discord.posts).toHaveLength(0)
  })

  test("color pickers in modals", async () => {
    const { discord } = await start([
      {
        type: "interactionCreate",
        name: "open",
        code: "$modal[form;Pick]$addLabel[Color;;$addColorPicker[c;true;#5865F2]]",
      },
      { type: "interactionCreate", name: "form", code: "$deferUpdate$interactionFollowUp[got $input[c]|$input[d]|]" },
    ])
    interact(discord, { custom_id: "open", component_type: 2 })
    const [modal] = await callbacks(discord)
    expect(modal?.data.components).toEqual([
      { type: 18, label: "Color", component: { type: 28, custom_id: "c", required: true, default: 0x5865f2 } },
    ])
    discord.routes.set("POST /webhooks/1/tok", { id: "77" })
    interact(
      discord,
      {
        custom_id: "form",
        components: [
          { type: 18, component: { type: 28, custom_id: "c", value: 0x00ff7f } },
          { type: 18, component: { type: 28, custom_id: "d", value: null } },
        ],
      },
      5,
    )
    await waitFor(() => discord.requests.some((r) => r.path === "/webhooks/1/tok"))
    expect(discord.requests.find((r) => r.path === "/webhooks/1/tok")?.body).toMatchObject({ content: "got #00ff7f||" })
  })
})

describe("commands", () => {
  test("counts and lists commands", async () => {
    const { discord } = await start([
      { name: "a", code: "$commandCount $commandCount[messageCreate] $commandNames[messageCreate;|]" },
      { name: "b", code: "" },
      { type: "interactionCreate", code: "" },
    ])
    expect((await reply(discord, "!a"))?.content).toBe("3 2 a|b")
  })
})
