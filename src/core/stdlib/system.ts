import os from "node:os"
import { arg, defineFunction, defineModule } from "@/core/define"

const cards = () => Object.entries(os.networkInterfaces())

export default defineModule({
  name: "system",
  functions: [
    defineFunction({ name: "$cpu", run: () => (os.loadavg()[0] ?? 0) * 100 }),
    defineFunction({ name: "$cpuArch", run: () => os.arch() }),
    defineFunction({ name: "$cpuCores", run: () => os.cpus().length }),
    defineFunction({ name: "$cpuModel", run: () => os.cpus()[0]?.model }),
    defineFunction({ name: "$cpuSpeed", run: () => os.cpus()[0]?.speed }),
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
    defineFunction({ name: "$nodeVersion", run: () => process.version }),
    defineFunction({ name: "$os", run: () => os.platform() }),
    defineFunction({ name: "$osUptime", run: () => os.uptime() }),
    defineFunction({ name: "$ram", run: () => process.memoryUsage().heapUsed / 1024 ** 2 }),
    defineFunction({ name: "$ramTotal", run: () => os.totalmem() / 1024 ** 3 }),
  ],
})
