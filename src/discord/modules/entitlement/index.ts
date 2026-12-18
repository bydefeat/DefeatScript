import { type APIEntitlement, type APISKU, type APISubscription, SKUFlags, SKUType } from "discord-api-types/v10"
import { arg, type Ctx, DefeatError, defineFunction, defineModule } from "@/core"
import { contextUser, discord } from "@/discord/data"
import { failed, ok } from "@/discord/failures"
import { type Props, pick, pickAll, values } from "@/discord/shared/guild"
import { entitlement, named, readProp, subscription } from "@/discord/shared/state"
import { flagNames } from "@/discord/views"

const SKUProps: Props<APISKU> = {
  id: (s) => s.id,
  name: (s) => s.name,
  slug: (s) => s.slug,
  type: (s) => named(SKUType, s.type),
  flags: (s) => flagNames(SKUFlags, s.flags),
}

const app = (ctx: Ctx) => {
  const id = discord(ctx).client.user?.id
  if (!id) throw new DefeatError("The bot is not logged in")
  return id
}

const owned = (ctx: Ctx) =>
  (discord(ctx).interaction as { entitlements?: APIEntitlement[] } | undefined)?.entitlements ?? []

const has = (ctx: Ctx, id: string) => owned(ctx).some((e) => e.id === id || e.sku_id === id)

const getter = (name: string, prop: keyof typeof entitlement) =>
  defineFunction({ name, run: (ctx) => readProp(ctx, entitlement, prop, discord(ctx).event) })

export default defineModule({
  name: "entitlement",
  functions: [
    defineFunction({
      name: "$createTestEntitlement",
      tier: "admin",
      args: [arg.string(), arg.string(), arg.enum(values("EntitlementOwnerType")).optional()],
      run: async (ctx, sku, owner, type) => {
        const made = await discord(ctx)
          .client.rest.request<APIEntitlement>("POST", `/applications/${app(ctx)}/entitlements`, {
            sku_id: sku,
            owner_id: owner,
            owner_type: type === "Guild" ? 1 : 2,
          })
          .catch(failed(undefined))
        return made?.id
      },
    }),
    defineFunction({
      name: "$deleteTestEntitlement",
      tier: "admin",
      args: [arg.string()],
      run: (ctx, id) => ok(discord(ctx).client.rest.request("DELETE", `/applications/${app(ctx)}/entitlements/${id}`)),
    }),
    defineFunction({
      name: "$entitlementConsume",
      args: [arg.string()],
      run: async (ctx, id) => {
        const { client } = discord(ctx)
        const found = owned(ctx).find((e) => e.id === id || e.sku_id === id)
        if (!found) return false
        return ok(client.rest.request("POST", `/applications/${found.application_id}/entitlements/${found.id}/consume`))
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
      name: "$getSKUs",
      tier: "admin",
      brackets: false,
      args: [arg.enum(values("SKUProperty")).optional(), arg.string().optional()],
      run: async (ctx, prop, sep) => {
        const skus = await discord(ctx).client.rest.request<APISKU[]>("GET", `/applications/${app(ctx)}/skus`)
        return pickAll(SKUProps, skus, prop, sep)
      },
    }),
    defineFunction({
      name: "$getSKUSubscription",
      tier: "admin",
      args: [arg.string(), arg.string(), arg.enum(values("SubscriptionProperty")).optional()],
      run: async (ctx, sku, id, prop) =>
        pick(
          subscription,
          await discord(ctx)
            .client.rest.request<APISubscription>("GET", `/skus/${sku}/subscriptions/${id}`)
            .catch(failed(undefined)),
          prop,
        ),
    }),
    defineFunction({
      name: "$getSKUSubscriptions",
      tier: "admin",
      args: [
        arg.string(),
        arg.string().optional(),
        arg.enum(values("SubscriptionProperty")).optional(),
        arg.string().optional(),
      ],
      run: async (ctx, sku, user, prop, sep) => {
        const path = `/skus/${sku}/subscriptions?user_id=${contextUser(ctx, "$getSKUSubscriptions", user)}&limit=100`
        return pickAll(subscription, await discord(ctx).client.rest.request<APISubscription[]>("GET", path), prop, sep)
      },
    }),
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
