import { compile, Registry, run, stdlib } from "@/core"
const registry = new Registry(...stdlib)
for (const src of process.argv.slice(2)) {
  try {
    const out = await run(compile(src, registry))
    console.log(JSON.stringify(src), "=>", JSON.stringify(out))
  } catch (e: any) {
    console.log(JSON.stringify(src), "THROWS", e?.constructor?.name, e?.code ?? "", JSON.stringify(e?.message))
  }
}
