import type { AllowedMentionsTypes, APIEmbed, RESTPostAPIChannelMessageJSONBody } from "discord-api-types/v10"

export class Container {
  content = ""
  embed: APIEmbed = {}
  reply = false
  channel?: string

  payload(replyTo?: string): RESTPostAPIChannelMessageJSONBody | null {
    const embeds = Object.keys(this.embed).length ? [this.embed] : []
    if (!this.content.trim() && embeds.length === 0) return null
    return {
      content: this.content,
      embeds,
      allowed_mentions: { parse: ["users" as AllowedMentionsTypes.User], replied_user: false },
      ...(this.reply && replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {}),
    }
  }
}
