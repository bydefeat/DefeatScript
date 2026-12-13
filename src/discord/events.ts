export const Intents = {
  Guilds: 1 << 0,
  GuildMessages: 1 << 9,
  DirectMessages: 1 << 12,
  MessageContent: 1 << 15,
} as const

export const events = {
  ready: { dispatch: "READY", intents: 0 },
  messageCreate: {
    dispatch: "MESSAGE_CREATE",
    intents: Intents.GuildMessages | Intents.DirectMessages | Intents.MessageContent,
  },
} as const

export type EventName = keyof typeof events
