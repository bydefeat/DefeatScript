import os from "node:os"
import { arg, defineFunction, defineModule } from "@/core/define"

const cards = () => Object.entries(os.networkInterfaces())

export default defineModule({
  name: "system",
  functions: [
    defineFunction({ name: "$cpu", tier: "admin", run: () => (os.loadavg()[0] ?? 0) * 100 }),
    defineFunction({ name: "$cpuArch", tier: "admin", run: () => os.arch() }),
    defineFunction({ name: "$cpuCores", tier: "admin", run: () => os.cpus().length }),
    defineFunction({ name: "$cpuModel", tier: "admin", run: () => os.cpus()[0]?.model }),
    defineFunction({ name: "$cpuSpeed", tier: "admin", run: () => os.cpus()[0]?.speed }),
    defineFunction({
      name: "$networkCardIPs",
      tier: "admin",
      brackets: false,
      args: [arg.string()],
      run: (_ctx, sep) =>
        cards()
          .flatMap(([, list]) => (list ?? []).map((x) => x.address))
          .join(sep ?? ", "),
    }),
    defineFunction({
      name: "$networkCardNames",
      tier: "admin",
      brackets: false,
      args: [arg.string()],
      run: (_ctx, sep) =>
        cards()
          .map(([name]) => name)
          .join(sep ?? ", "),
    }),
    defineFunction({ name: "$nodeVersion", tier: "admin", run: () => process.version }),
    defineFunction({ name: "$os", tier: "admin", run: () => os.platform() }),
    defineFunction({ name: "$osUptime", tier: "admin", run: () => os.uptime() }),
    defineFunction({ name: "$ram", tier: "admin", run: () => process.memoryUsage().heapUsed / 1024 ** 2 }),
    defineFunction({ name: "$ramTotal", tier: "admin", run: () => os.totalmem() / 1024 ** 3 }),
  ],
})
