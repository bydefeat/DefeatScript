import type { APIMessage, APIWebhook } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { forEdit } from "@/discord/container"
import { contextChannel, discord } from "@/discord/data"
import { enumOf, isId, maybe, ok, resetContainer, toDataURI, webhookProp } from "@/discord/shared/channel"
import { request } from "@/discord/shared/guild"
import { plain } from "@/discord/views"

const fetchWebhook = (ctx: Ctx, id: string) => discord(ctx).client.rest.request<APIWebhook>("GET", `/webhooks/${id}`)

const webhookPath = (url: string) => {
  const m = url.match(/webhooks\/(\d+)\/([\w-]+)/)
  if (!m) throw new DefeatError(`Invalid webhook URL "${url}"`)
  return `/webhooks/${m[1]}/${m[2]}`
}

const query = (params: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString()
  return q ? `?${q}` : ""
}

const takeContainer = (ctx: Ctx, content: string | undefined) => {
  const { container } = discord(ctx)
  container.content = content ?? ""
  const payload = container.payload()
  const files = container.files
  resetContainer(ctx)
  if (payload) delete payload.message_reference
  return { payload, files }
}

export default defineModule({
  name: "webhook",
  functions: [
    defineFunction({
      name: "$getWebhook",
      args: [arg.string(), arg.enum(enumOf("WebhookProperty")).optional()],
      run: async (ctx, id, prop) => {
        const w = await fetchWebhook(ctx, id)
        return prop ? webhookProp(w, prop) : plain(w)
      },
    }),
    defineFunction({
      name: "$webhookCreate",
      args: [arg.string(), arg.string(), arg.string().optional()],
      run: async (ctx, id, name, avatar) => {
        const w = await maybe(
          request<APIWebhook>(ctx, "POST", `/channels/${contextChannel(ctx, "$webhookCreate", id)}/webhooks`, {
            name,
            avatar: await toDataURI(ctx, avatar),
          }),
        )
        return w?.id
      },
    }),
    defineFunction({
      name: "$webhookDelete",
      args: [arg.string()],
      run: async (ctx, id) => {
        await maybe(request(ctx, "DELETE", `/webhooks/${id}`))
      },
    }),
    defineFunction({
      name: "$webhookEdit",
      args: [arg.string(), arg.string().optional(), arg.string().optional()],
      run: async (ctx, id, name, avatar) =>
        ok(
          request(ctx, "PATCH", `/webhooks/${id}`, {
            name: name || undefined,
            avatar: await toDataURI(ctx, avatar),
          }),
        ),
    }),
    defineFunction({
      name: "$webhookEditMessage",
      args: [arg.string(), arg.string(), arg.string().optional(), arg.string().optional()],
      run: (ctx, url, message, content, thread) => {
        const { payload, files } = takeContainer(ctx, content)
        return ok(
          discord(ctx).client.rest.request(
            "PATCH",
            `${webhookPath(url)}/messages/${message}${query({ thread_id: thread, with_components: "true" })}`,
            payload ? forEdit(payload) : { content: content ?? "" },
            undefined,
            files,
          ),
        )
      },
    }),
    defineFunction({
      name: "$webhookExists",
      args: [arg.string()],
      run: async (ctx, id) => isId(id) && ok(fetchWebhook(ctx, id)),
    }),
    defineFunction({
      name: "$webhookIsUserCreated",
      args: [arg.string()],
      run: async (ctx, id) => {
        const w = await fetchWebhook(ctx, id)
        return w.type === 1 && !!w.user && !w.user.bot
      },
    }),
    defineFunction({
      name: "$webhookSend",
      args: [
        arg.string(),
        arg.string().optional(),
        arg.bool().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional().rest(),
      ],
      run: async (ctx, url, content, returnId, username, avatar, thread, postName, tags) => {
        const { payload, files } = takeContainer(ctx, content)
        if (!payload) return undefined
        const sent = await discord(ctx).client.rest.request<APIMessage>(
          "POST",
          `${webhookPath(url)}${query({ wait: "true", thread_id: thread, with_components: "true" })}`,
          {
            ...payload,
            username: username || undefined,
            avatar_url: avatar || undefined,
            thread_name: postName || undefined,
            applied_tags: tags.length ? tags : undefined,
          },
          undefined,
          files,
        )
        return returnId ? sent.id : undefined
      },
    }),
    defineFunction({
      name: "$webhookToken",
      args: [arg.string()],
      run: async (ctx, id) => (await fetchWebhook(ctx, id)).token,
    }),
    defineFunction({
      name: "$webhookType",
      args: [arg.string()],
      run: async (ctx, id) => webhookProp(await fetchWebhook(ctx, id), "type"),
    }),
    defineFunction({
      name: "$webhookURL",
      args: [arg.string()],
      run: async (ctx, id) => webhookProp(await fetchWebhook(ctx, id), "url"),
    }),
  ],
})
