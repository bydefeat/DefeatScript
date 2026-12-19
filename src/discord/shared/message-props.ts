import type { APIEmbed, APIMessage } from "discord-api-types/v10"
import type { Value } from "@/core"
import { emojiText, nameOf } from "@/discord/shared/message"
import { CDN, flagNames, list, plain } from "@/discord/views"

export const MessageType: Record<string, number> = {
  Default: 0,
  RecipientAdd: 1,
  RecipientRemove: 2,
  Call: 3,
  ChannelNameChange: 4,
  ChannelIconChange: 5,
  ChannelPinnedMessage: 6,
  UserJoin: 7,
  GuildBoost: 8,
  GuildBoostTier1: 9,
  GuildBoostTier2: 10,
  GuildBoostTier3: 11,
  ChannelFollowAdd: 12,
  GuildDiscoveryDisqualified: 14,
  GuildDiscoveryRequalified: 15,
  GuildDiscoveryGracePeriodInitialWarning: 16,
  GuildDiscoveryGracePeriodFinalWarning: 17,
  ThreadCreated: 18,
  Reply: 19,
  ChatInputCommand: 20,
  ThreadStarterMessage: 21,
  GuildInviteReminder: 22,
  ContextMenuCommand: 23,
  AutoModerationAction: 24,
  RoleSubscriptionPurchase: 25,
  InteractionPremiumUpsell: 26,
  StageStart: 27,
  StageEnd: 28,
  StageSpeaker: 29,
  StageRaiseHand: 30,
  StageTopic: 31,
  GuildApplicationPremiumSubscription: 32,
  GuildIncidentAlertModeEnabled: 36,
  GuildIncidentAlertModeDisabled: 37,
  GuildIncidentReportRaid: 38,
  GuildIncidentReportFalseAlarm: 39,
  PurchaseNotification: 44,
  PollResult: 46,
}

export const MessageFlags: Record<string, number> = {
  Crossposted: 1,
  IsCrosspost: 2,
  SuppressEmbeds: 4,
  SourceMessageDeleted: 8,
  Urgent: 16,
  HasThread: 32,
  Ephemeral: 64,
  Loading: 128,
  FailedToMentionSomeRolesInThread: 256,
  ShouldShowLinkNotDiscordWarning: 1024,
  SuppressNotifications: 4096,
  IsVoiceMessage: 8192,
  HasSnapshot: 16384,
  IsComponentsV2: 32768,
}

export const AttachmentFlags: Record<string, number> = {
  IsClip: 1,
  IsThumbnail: 2,
  IsRemix: 4,
  IsSpoiler: 8,
  IsAnimated: 32,
}

const InteractionType: Record<string, number> = {
  Ping: 1,
  ApplicationCommand: 2,
  MessageComponent: 3,
  ApplicationCommandAutocomplete: 4,
  ModalSubmit: 5,
}

const ComponentType: Record<string, number> = {
  ActionRow: 1,
  Button: 2,
  StringSelect: 3,
  TextInput: 4,
  UserSelect: 5,
  RoleSelect: 6,
  MentionableSelect: 7,
  ChannelSelect: 8,
  Section: 9,
  TextDisplay: 10,
  Thumbnail: 11,
  MediaGallery: 12,
  File: 13,
  Separator: 14,
  ContentInventoryEntry: 16,
  Container: 17,
  Label: 18,
  FileUpload: 19,
  RadioGroup: 21,
  CheckboxGroup: 22,
  Checkbox: 23,
  Collapsible: 24,
  OverflowMenu: 25,
  MenuActionItem: 26,
  ColorPicker: 28,
}

const ButtonStyle: Record<string, number> = { Primary: 1, Secondary: 2, Success: 3, Danger: 4, Link: 5, Premium: 6 }
const SeparatorSpacing: Record<string, number> = { Small: 1, Large: 2 }
const BaseTheme: Record<string, number> = { Unset: 0, Dark: 1, Light: 2, Darker: 3, Midnight: 4 }

export const stickerURL = (s: { id: string; format_type?: number }) =>
  `${CDN}/stickers/${s.id}.${s.format_type === 3 ? "json" : s.format_type === 4 ? "gif" : "png"}`

const NON_SYSTEM = [0, 19, 20, 23]

type Msg = Partial<APIMessage> & { guild_id?: string }
type Prop<T> = (m: T | undefined, sep: string | undefined, botId: string | undefined) => Value | undefined

export const messageURL = (m: Msg) => `https://discord.com/channels/${m.guild_id ?? "@me"}/${m.channel_id}/${m.id}`

export const messageProps: Record<string, Prop<Msg>> = {
  id: (m) => m?.id,
  content: (m) => m?.content,
  type: (m) => nameOf(MessageType, m?.type),
  flags: (m, sep) => list(flagNames(MessageFlags, m?.flags), sep),
  username: (m) => m?.author?.username,
  authorID: (m) => m?.author?.id,
  channelID: (m) => m?.channel_id,
  threadID: (m) => m?.thread?.id,
  guildID: (m) => m?.guild_id,
  webhookID: (m) => m?.webhook_id,
  interactionID: (m) => m?.interaction_metadata?.id,
  interactionType: (m) => (m?.interaction_metadata ? nameOf(InteractionType, m.interaction_metadata.type) : null),
  timestamp: (m) => (m?.timestamp ? Date.parse(m.timestamp) : undefined),
  editTimestamp: (m) => (m?.edited_timestamp ? Date.parse(m.edited_timestamp) : null),
  hasSnapshots: (m) => !!m?.message_snapshots?.length,
  hasThread: (m) => !!m?.thread || !!((m?.flags ?? 0) & 32),
  hasPoll: (m) => !!m?.poll,
  system: (m) => (m?.type === undefined ? undefined : !NON_SYSTEM.includes(m.type)),
  pinned: (m) => m?.pinned,
  tts: (m) => m?.tts,
  url: (m) => (m?.id ? messageURL(m) : undefined),
  attachments: (m, sep) =>
    list(
      (m?.attachments ?? []).map((a) => a.url),
      sep,
    ),
  stickers: (m, sep) => list((m?.sticker_items ?? []).map(stickerURL), sep),
  embeds: (m) => plain(m?.embeds ?? null),
  crosspostable: (m, _, bot) => !!m && m.author?.id === bot && !((m.flags ?? 0) & 1),
  deletable: (m, _, bot) => !!m && (m.author?.id === bot || (m.type !== undefined && NON_SYSTEM.includes(m.type))),
  editable: (m, _, bot) => !!m && m.author?.id === bot,
  pinnable: (m) => !!m && m.type !== undefined && NON_SYSTEM.includes(m.type),
}

const field = (e: APIEmbed | undefined, i: number | undefined) => e?.fields?.[i ?? 0]

export const embedProps: Record<string, (e: APIEmbed | undefined, field?: number) => Value | undefined> = {
  title: (e) => e?.title,
  titleURL: (e) => e?.url,
  authorName: (e) => e?.author?.name,
  authorIcon: (e) => e?.author?.icon_url,
  authorURL: (e) => e?.author?.url,
  footerText: (e) => e?.footer?.text,
  footerIcon: (e) => e?.footer?.icon_url,
  image: (e) => e?.image?.url,
  thumbnail: (e) => e?.thumbnail?.url,
  description: (e) => e?.description,
  timestamp: (e) => e?.timestamp,
  color: (e) => e?.color,
  fieldName: (e, i) => field(e, i)?.name,
  fieldValue: (e, i) => field(e, i)?.value,
  fieldInline: (e, i) => field(e, i)?.inline,
}

type Reaction = NonNullable<APIMessage["reactions"]>[number]

export const reactionProps: Record<string, Prop<Reaction>> = {
  emoji: (r) => emojiText(r?.emoji),
  count: (r) => r?.count,
  burstCount: (r) => r?.count_details.burst,
  normalCount: (r) => r?.count_details.normal,
  me: (r) => r?.me,
  meBurst: (r) => r?.me_burst,
  burstColors: (r, sep) => list(r?.burst_colors ?? [], sep),
}

type Poll = NonNullable<APIMessage["poll"]>

export const pollProps: Record<string, (p: Poll) => Value | undefined> = {
  question: (p) => p.question.text,
  layoutType: (p) => (p.layout_type === 1 ? "Default" : null),
  answers: (p) => plain(p.answers),
  answerCount: (p) => p.answers.length,
  totalVotes: (p) => (p.results?.answer_counts ?? []).reduce((n, a) => n + a.count, 0),
  expiresTimestamp: (p) => (p.expiry ? Date.parse(p.expiry) : null),
  allowMultiselect: (p) => p.allow_multiselect,
  resultsFinalized: (p) => p.results?.is_finalized ?? false,
}

export type Theme = { colors: string[]; gradient_angle: number; base_mix: number; base_theme?: number | null }

export const themeProps: Record<string, (t: Theme | undefined, sep?: string) => Value | undefined> = {
  baseMix: (t) => t?.base_mix,
  baseTheme: (t) => (t?.base_theme ? nameOf(BaseTheme, t.base_theme) : null),
  gradientAngle: (t) => t?.gradient_angle,
  colors: (t, sep) => list(t?.colors ?? [], sep),
}

type C = Record<string, unknown> | undefined
const opts = (c: C) => (Array.isArray(c?.options) ? (c.options as Record<string, Value>[]) : undefined)
const optList = (c: C, key: string, sep?: string) => {
  const o = opts(c)
  return o
    ? list(
        o.map((x) => x[key] ?? null),
        sep,
      )
    : null
}

export const componentProps: Record<string, (c: C, sep?: string) => Value | undefined> = {
  id: (c) => plain(c?.id),
  type: (c) => nameOf(ComponentType, c?.type as number),
  customID: (c) => plain(c?.custom_id ?? null),
  label: (c) => plain(c?.label ?? null),
  style: (c) => (c?.type === 2 ? nameOf(ButtonStyle, c.style as number) : null),
  url: (c) => plain(c?.url ?? null),
  disabled: (c) => plain(c?.disabled ?? null),
  maxValues: (c) => plain(c?.max_values ?? null),
  minValues: (c) => plain(c?.min_values ?? null),
  optionCount: (c) => opts(c)?.length ?? null,
  options: (c) => plain(opts(c) ?? null),
  optionNames: (c, sep) => optList(c, "label", sep),
  optionDescriptions: (c, sep) => optList(c, "description", sep),
  optionValues: (c, sep) => optList(c, "value", sep),
  emoji: (c) => emojiText(c?.emoji as Parameters<typeof emojiText>[0]),
  content: (c) => plain(c?.content ?? null),
  accentColor: (c) => (typeof c?.accent_color === "number" ? `#${c.accent_color.toString(16).padStart(6, "0")}` : null),
  spoiler: (c) => plain(c?.spoiler ?? null),
  divider: (c) => plain(c?.divider ?? null),
  spacing: (c) => (c?.type === 14 ? nameOf(SeparatorSpacing, c.spacing as number) : null),
  items: (c) => plain(c?.items ?? null),
  itemUrls: (c, sep) =>
    Array.isArray(c?.items)
      ? list(
          (c.items as { media: { url: string } }[]).map((x) => x.media.url),
          sep,
        )
      : null,
  fileUrl: (c) => plain((c?.file as { url?: string } | undefined)?.url ?? null),
  accessory: (c) => plain(c?.accessory ?? null),
  components: (c) => plain(c?.components ?? null),
  thumbnailUrl: (c) => (c?.type === 11 ? plain((c.media as { url?: string } | undefined)?.url ?? null) : null),
}
