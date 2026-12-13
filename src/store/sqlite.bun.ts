import { Database } from "bun:sqlite"
import type { SqliteDatabase } from "@/store/types"

export const open = (path: string): SqliteDatabase => new Database(path, { create: true, strict: true })
