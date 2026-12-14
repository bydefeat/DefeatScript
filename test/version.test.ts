import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { VERSION } from "@/core"

test("VERSION is the package's version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
  expect(VERSION).toBe(pkg.version)
})
