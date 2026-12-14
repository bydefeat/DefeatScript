import { arg, defineFunction, defineModule } from "@/core"
import { discord } from "@/discord/data"
import type { QuotaKind } from "@/discord/quota"
import { currentTenant } from "@/discord/sandbox"

const KINDS = ["requests", "runs", "storeKeys", "storeBytes"] as const

export default defineModule({
  name: "quota",
  functions: [
    defineFunction({
      name: "$sandboxUsage",
      args: [arg.enum(KINDS)],
      // outside the sandbox nothing is counted
      run: (ctx, kind) => {
        const tenant = discord(ctx).client.options.sandbox ? currentTenant() : undefined
        return tenant ? discord(ctx).client.quotas.used(tenant, kind as QuotaKind) : undefined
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
