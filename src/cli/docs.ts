import { stdlib } from "@/core"
import { enums } from "@/discord/enums"
import { events } from "@/discord/events"
import { builtinModules } from "@/discord/modules"

export function docs() {
  const functions = [
    ...stdlib.map((m) => ({ m, source: "core" })),
    ...builtinModules.map((m) => ({ m, source: "discord" })),
  ].flatMap(({ m, source }) =>
    m.functions.map((f) => {
      const args = f.args ?? []
      return {
        name: f.name,
        module: m.name,
        source,
        description: f.description,
        tier: f.tier ?? "safe",
        brackets:
          args.length === 0 && !f.ignoreArgs
            ? "none"
            : f.brackets === false || args.every((a) => a.isOptional)
              ? "optional"
              : "required",
        ignoreArgs: f.ignoreArgs ?? false,
        args: args.map((a) => ({ kind: a.kind, optional: a.isOptional, rest: a.isRest, values: a.values })),
      }
    }),
  )
  return {
    functions,
    events: Object.entries(events).map(([name, e]) => ({ name, dispatch: e.dispatch, intents: e.intents })),
    enums,
  }
}
