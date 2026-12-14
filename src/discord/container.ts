import type { AllowedMentionsTypes, APIEmbed, RESTPostAPIChannelMessageJSONBody } from "discord-api-types/v10"
import { checkMessage } from "@/discord/limits"

export interface FileUpload {
  name: string
  data: Uint8Array | string
  description?: string
}

export class Container {
  content = ""
  embeds: APIEmbed[] = []
  components: unknown[] = []
  files: FileUpload[] = []
  flags = 0
  deleteIn?: number
  reply = false
  replyPing = false
  replyTo?: string
  /** The channel of the message replyTo names ($reply): a reply sent elsewhere drops the reference */
  replyChannel?: string
  channel?: string
  allowedMentions: { parse: AllowedMentionsTypes[]; users?: string[]; roles?: string[] } = {
    parse: ["users" as AllowedMentionsTypes.User],
  }
  extra: Record<string, unknown> = {}

  embed(index = 0): APIEmbed {
    while (this.embeds.length <= index) this.embeds.push({})
    return this.embeds[index] as APIEmbed
  }

  isEmpty(): boolean {
    return (
      !this.content.trim() &&
      this.liveEmbeds().length === 0 &&
      this.components.length === 0 &&
      this.files.length === 0 &&
      !this.extra.poll &&
      !this.extra.sticker_ids
    )
  }

  liveEmbeds() {
    return this.embeds.filter((e) => Object.values(e).some((v) => v !== undefined))
  }

  /** The body to send; `to` is the channel it goes to, when known ($useChannel's otherwise). */
  payload(replyTo?: string, to?: string): (RESTPostAPIChannelMessageJSONBody & Record<string, unknown>) | null {
    if (this.isEmpty()) return null
    const dest = to ?? this.channel
    // a message can only reply to one in its own channel
    const own = this.replyChannel && dest && dest !== this.replyChannel ? undefined : this.replyTo
    const target = own ?? (this.reply ? replyTo : undefined)
    const body = {
      ...(this.flags & 32768 ? {} : { content: this.content, embeds: this.liveEmbeds() }),
      components: this.components as RESTPostAPIChannelMessageJSONBody["components"],
      ...(this.flags ? { flags: this.flags } : {}),
      ...(this.files.length
        ? { attachments: this.files.map((f, id) => ({ id, filename: f.name, description: f.description })) }
        : {}),
      allowed_mentions: { ...this.allowedMentions, replied_user: this.replyPing },
      ...(target ? { message_reference: { message_id: target, fail_if_not_exists: false } } : {}),
      ...this.extra,
    }
    checkMessage(body)
    return body
  }
}

/** Flags an edit may carry: SuppressEmbeds and IS_COMPONENTS_V2. Ephemeral and silent belong to a new message only. */
const EDIT_FLAGS = 4 | 32768

/** A message body made fit for an edit: flags Discord refuses on edits (ephemeral, silent) are dropped. */
export const forEdit = <T extends { flags?: number }>(body: T): T => {
  if (body.flags === undefined) return body
  const flags = body.flags & EDIT_FLAGS
  const { flags: _, ...rest } = body
  return (flags ? { ...rest, flags } : rest) as T
}
