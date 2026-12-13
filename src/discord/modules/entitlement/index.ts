import type { APIEntitlement } from "discord-api-types/v10"
import { arg, type Ctx, defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"
import { entitlement, readProp } from "@/discord/modules/state"

const owned = (ctx: Ctx) =>
  (discord(ctx).interaction as { entitlements?: APIEntitlement[] } | undefined)?.entitlements ?? []

const has = (ctx: Ctx, id: string) => owned(ctx).some((e) => e.id === id || e.sku_id === id)

const getter = (name: string, prop: keyof typeof entitlement) =>
  defineFunction({ name, run: (ctx) => readProp(ctx, entitlement, prop, discord(ctx).event) })

export default defineModule({
  name: "entitlement",
  functions: [
    defineFunction({
      name: "$entitlementConsume",
      args: [arg.string()],
      run: async (ctx, id) => {
        const { client } = discord(ctx)
        const found = owned(ctx).find((e) => e.id === id || e.sku_id === id)
        if (!found) return false
        return client.rest
          .request("POST", `/applications/${found.application_id}/entitlements/${found.id}/consume`)
          .then(
            () => true,
            () => false,
          )
      },
    }),
    getter("$entitlementEndTimestamp", "endTimestamp"),
    getter("$entitlementGuildID", "guildId"),
    getter("$entitlementID", "id"),
    getter("$entitlementIsActive", "active"),
    getter("$entitlementIsConsumed", "consumed"),
    defineFunction({
      name: "$entitlementIsDeleted",
      run: (ctx) => (discord(ctx).event as APIEntitlement | undefined)?.deleted ?? null,
    }),
    getter("$entitlementIsGuildSubscription", "guildSubscription"),
    getter("$entitlementIsUserSubscription", "userSubscription"),
    getter("$entitlementSkuID", "skuID"),
    getter("$entitlementStartTimestamp", "startTimestamp"),
    getter("$entitlementType", "type"),
    getter("$entitlementUserID", "userID"),
    defineFunction({
      name: "$hasAllEntitlements",
      args: [arg.string().rest()],
      run: (ctx, ids) => ids.every((id) => has(ctx, id)),
    }),
    defineFunction({
      name: "$hasAnyEntitlement",
      args: [arg.string().rest()],
      run: (ctx, ids) => ids.some((id) => has(ctx, id)),
    }),
    defineFunction({ name: "$hasEntitlement", args: [arg.string()], run: (ctx, id) => has(ctx, id) }),
  ],
})
