import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MIGRATIONS } from './migrations.js'

type Params = Record<string, SQLInputValue> | SQLInputValue[]

/**
 * Thin wrapper over Node's built-in SQLite (single-process, WAL, durable on disk).
 * Chosen over a native module to avoid build tooling; see docs/ARCHITECTURE.md.
 */
export class Db {
  readonly raw: DatabaseSync
  private txDepth = 0

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.raw = new DatabaseSync(file)
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  private migrate() {
    this.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)')
    const done = new Set((this.raw.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map(r => r.id))
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue
      this.tx(() => {
        this.raw.exec(m.sql)
        this.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)', [m.id, m.name, new Date().toISOString()])
      })
    }
  }

  private bind(params?: Params): SQLInputValue[] | [Record<string, SQLInputValue>] {
    if (!params) return []
    return Array.isArray(params) ? params : [params]
  }

  get<T>(sql: string, params?: Params): T | undefined {
    return this.raw.prepare(sql).get(...(this.bind(params) as SQLInputValue[])) as T | undefined
  }

  all<T>(sql: string, params?: Params): T[] {
    return this.raw.prepare(sql).all(...(this.bind(params) as SQLInputValue[])) as T[]
  }

  run(sql: string, params?: Params): { changes: number } {
    const r = this.raw.prepare(sql).run(...(this.bind(params) as SQLInputValue[]))
    return { changes: Number(r.changes) }
  }

  /** Re-entrant immediate transaction (nested calls join the outer one). */
  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      this.txDepth++
      try { return fn() } finally { this.txDepth-- }
    }
    this.raw.exec('BEGIN IMMEDIATE')
    this.txDepth = 1
    try {
      const out = fn()
      this.raw.exec('COMMIT')
      return out
    } catch (e) {
      this.raw.exec('ROLLBACK')
      throw e
    } finally {
      this.txDepth = 0
    }
  }

  close() { this.raw.close() }
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(10).toString('base64url')}`
}

export const nowIso = () => new Date().toISOString()

export const parseJsonArray = (s: string | null | undefined): string[] => {
  if (!s) return []
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.map(String) : [] } catch { return [] }
}
