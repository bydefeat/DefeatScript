import { DatabaseSync } from "node:sqlite"
import type { SqliteDatabase } from "@/store/types"

export const open = (path: string): SqliteDatabase => new DatabaseSync(path) as unknown as SqliteDatabase
