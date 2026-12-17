import { compile, Registry, run, stdlib } from "@/core"

const program = compile("$loop[250000;$let[x;$sum[$sum[$sum[1;1];1];1]]]", new Registry(...stdlib))
const traced = process.argv.includes("--traced")
const time = () => {
  const started = performance.now()
  run(program, { maxSteps: 1e8, ...(traced ? { trace: { emit: () => {} } } : {}) })
  return performance.now() - started
}

for (let i = 0; i < 5; i++) time()
const samples = Array.from({ length: 21 }, time).sort((a, b) => a - b)
const median = samples[10] as number
console.log(
  `${traced ? "traced" : "disabled"}: median ${median.toFixed(1)} ms for 1M calls, min ${samples[0]?.toFixed(1)} ms`,
)
