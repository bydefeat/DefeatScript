import type { APIGuildScheduledEvent } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { contextGuild, discord } from "@/discord/data"
import { failed } from "@/discord/failures"
import { image, indexOf, ok, parseDate, pick, request, ScheduledEventProps, values } from "@/discord/shared/guild"

type Draft = { channel_id?: string; entity_metadata?: { location: string } }

const draft = (ctx: Ctx): Draft => {
  ctx.data.scheduledEvent ??= {}
  return ctx.data.scheduledEvent as Draft
}
const take = (ctx: Ctx) => {
  const d = draft(ctx)
  delete ctx.data.scheduledEvent
  return d
}
const entity = (type: string | undefined) => (type ? indexOf("GuildScheduledEventEntityType", type, 1) : undefined)

export default defineModule({
  name: "event",
  functions: [
    defineFunction({
      name: "$createScheduledEvent",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.enum(values("GuildScheduledEventEntityType")),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
      ],
      run: async (ctx, guild, name, description, type, start, end, cover) => {
        const body = {
          ...take(ctx),
          name,
          description: description || undefined,
          entity_type: entity(type),
          privacy_level: 2,
          scheduled_start_time: parseDate(start),
          scheduled_end_time: parseDate(end),
          image: (await image(ctx, cover)) ?? undefined,
        }
        const res = await request<APIGuildScheduledEvent>(
          ctx,
          "POST",
          `/guilds/${contextGuild(ctx, "$createScheduledEvent", guild)}/scheduled-events`,
          body,
        ).catch(failed(null))
        return res?.id ?? null
      },
    }),
    defineFunction({
      name: "$editScheduledEvent",
      args: [
        arg.string(),
        arg.string(),
        arg.string().optional(),
        arg.string().optional(),
        arg.enum(values("GuildScheduledEventEntityType")).optional(),
        arg.string().optional(),
        arg.string().optional(),
        arg.string().optional(),
      ],
      run: async (ctx, guild, id, name, description, type, start, end, cover) => {
        const body = {
          ...take(ctx),
          name: name || undefined,
          description: description || undefined,
          entity_type: entity(type),
          scheduled_start_time: parseDate(start),
          scheduled_end_time: parseDate(end),
          image: (await image(ctx, cover)) ?? undefined,
        }
        return ok(
          request(
            ctx,
            "PATCH",
            `/guilds/${contextGuild(ctx, "$editScheduledEvent", guild)}/scheduled-events/${id}`,
            body,
          ),
        )
      },
    }),
    defineFunction({
      name: "$deleteScheduledEvent",
      args: [arg.string(), arg.string()],
      run: (ctx, guild, id) =>
        ok(
          request(ctx, "DELETE", `/guilds/${contextGuild(ctx, "$deleteScheduledEvent", guild)}/scheduled-events/${id}`),
        ),
    }),
    defineFunction({
      name: "$getScheduledEvent",
      brackets: false,
      args: [arg.string().optional(), arg.string().optional(), arg.enum(values("ScheduledEventProperty")).optional()],
      run: async (ctx, guild, id, prop) => {
        if (!id) return pick(ScheduledEventProps, discord(ctx).event as APIGuildScheduledEvent | undefined, prop)
        const path = `/guilds/${contextGuild(ctx, "$getScheduledEvent", guild)}/scheduled-events/${id}?with_user_count=true`
        return pick(ScheduledEventProps, await request<APIGuildScheduledEvent>(ctx, "GET", path), prop)
      },
    }),
    defineFunction({
      name: "$setScheduledEventChannel",
      args: [arg.string()],
      run: (ctx, channel) => {
        draft(ctx).channel_id = channel
      },
    }),
    defineFunction({
      name: "$setScheduledEventLocation",
      args: [arg.string()],
      run: (ctx, location) => {
        draft(ctx).entity_metadata = { location }
      },
    }),
  ],
})
