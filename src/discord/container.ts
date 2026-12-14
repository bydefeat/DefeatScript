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

  payload(replyTo?: string): (RESTPostAPIChannelMessageJSONBody & Record<string, unknown>) | null {
    if (this.isEmpty()) return null
    const target = this.replyTo ?? (this.reply ? replyTo : undefined)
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
