import { arg, defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"
import type { QuotaKind } from "@/discord/quota"
import { currentTenant, tenantKey } from "@/discord/sandbox"
import { schedulesOf } from "@/discord/schedule"

const KINDS = [
  "requests",
  "gatewayCommands",
  "runs",
  "storeKeys",
  "storeBytes",
  "schedules",
  "invalidRequests",
  "timerTicks",
] as const

export default defineModule({
  name: "quota",
  functions: [
    defineFunction({
      name: "$sandboxUsage",
      args: [arg.enum(KINDS)],
      run: (ctx, kind) => {
        const { client } = discord(ctx)
        const tenant = client.options.sandbox ? currentTenant() : undefined
        if (!tenant) return undefined
        return kind === "schedules"
          ? schedulesOf(client, tenantKey(tenant))
          : client.quotas.used(tenant, kind as QuotaKind)
      },
    }),
    defineFunction({
      name: "$sandboxLimit",
      args: [arg.enum(KINDS)],
      run: (ctx, kind) => {
        const { client } = discord(ctx)
        if (!client.options.sandbox) return undefined
        const limit = client.quotas.limits[kind as QuotaKind]
        return Number.isFinite(limit) ? limit : undefined
      },
    }),
  ],
})
