// Data files as a database: a file or a folder of CSV / TSV, Excel (.xlsx),
// Parquet and JSON / JSON Lines, queried with SQL through an in-memory DuckDB.
//
// - CSV, TSV, Parquet and JSON become views over the file (read_csv() …), so
//   every query reads the file as it is now; nothing is copied.
// - Excel has no reader built into DuckDB (its extension is a download), so
//   each sheet is read with lib/fileread and loaded into an in-memory table,
//   one per sheet; DuckDB infers the column types from the values.
// - The folder is scanned again whenever the table list is read (the
//   sidebar's refresh): new files appear, removed ones go, and a workbook
//   that changed is loaded again.
// - Brazilian-style CSV (";" between fields, "," for decimals, Latin-1) is
//   recognised; DuckDB's sniffer does the rest (dates, quotes, header).
// - No extension is ever downloaded: autoinstall is off.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open as openData, sniffDelimiter } from '../lib/fileread.cts'
import { t } from '../../shared/i18n.mts'
import type { DuckdbDriver } from './duckdb.cts'
import type { DriverConfig, TableInfo } from './types.cts'

type Ctor = new (config: DriverConfig) => DuckdbDriver
const Base = require('./duckdb.cjs') as Ctor

type Kind = 'csv' | 'tsv' | 'parquet' | 'json' | 'xlsx'
const KINDS: Record<string, Kind> = {
  '.csv': 'csv', '.tsv': 'tsv', '.tab': 'tsv', '.parquet': 'parquet',
  '.json': 'json', '.jsonl': 'json', '.ndjson': 'json', '.xlsx': 'xlsx', '.xlsm': 'xlsx',
}
// One file in the catalog: its stamp (to see it changed) and the names it got;
// or one that couldn't be read, and why (not tried again until it changes).
interface Loaded { stamp: string, names: string[] }
interface Skipped { stamp: string, message: string }

const literal = (s: string) => `'${s.replace(/'/g, "''")}'`

// A CSV's options from its first bytes: the encoding (not UTF-8 → Latin-1)
// and, for ";"-separated files, decimal comma and thousands dot.
function csvOptions(file: string, kind: Kind): string {
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(64 * 1024)
  const n = fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  const head = buf.subarray(0, n)
  let utf8 = true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }) // (a character cut at the end is fine)
  } catch {
    utf8 = false
  }
  const opts: string[] = []
  if (!utf8) opts.push("encoding = 'latin-1'")
  if (kind === 'tsv') opts.push("delim = '\\t'")
  else if (sniffDelimiter(head.toString(utf8 ? 'utf8' : 'latin1')) === ';') opts.push("delim = ';'", "decimal_separator = ','", "thousands = '.'")
  return opts.length ? ', ' + opts.join(', ') : ''
}

// A cell of the CSV an Excel sheet is turned into (DuckDB reads it back with
// its types). Text is always quoted, so an empty text isn't a NULL.
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return `"${String(v).replace(/"/g, '""')}"`
}

class FilesDriver extends Base {
  declare loaded: Map<string, Loaded>
  declare skipped: Map<string, Skipped>
  declare tmp: string | null
  declare syncing: Promise<void> | null

  get root(): string {
    return String(this.config.file || '').trim()
  }

  async connect(): Promise<void> {
    const root = this.root
    if (!root) throw new Error(t('Escolha um arquivo ou uma pasta'))
    let stat: fs.Stats
    try {
      stat = fs.statSync(root)
    } catch {
      throw new Error(t('Arquivo ou pasta não encontrado: {path}', { path: root }))
    }
    if (stat.isFile() && !KINDS[path.extname(root).toLowerCase()]) {
      throw new Error(t('Formato não suportado: {file}. Use CSV, TSV, Excel (.xlsx), Parquet ou JSON.', { file: path.basename(root) }))
    }
    const { DuckDBInstance } = require('@duckdb/node-api') as typeof import('@duckdb/node-api')
    this.instance = await DuckDBInstance.create(':memory:', { autoinstall_known_extensions: 'false', autoload_known_extensions: 'false' })
    this.conn = await this.instance.connect()
    this.loaded = new Map()
    this.skipped = new Map()
    this.tmp = null
    this.syncing = null
    await this.sync()
    // A single file that can't be read is the connection failing.
    if (stat.isFile() && this.skipped.size) throw new Error([...this.skipped.values()][0].message)
  }

  async disconnect(): Promise<void> {
    await super.disconnect()
    if (this.tmp) fs.rmSync(this.tmp, { recursive: true, force: true })
    this.tmp = null
  }

  async database(): Promise<string> {
    return path.basename(this.root) || this.root
  }

  async version(): Promise<string> {
    const v = await super.version()
    return this.skipped?.size ? `${v} · ${t('{n} arquivo não lido|{n} arquivos não lidos', { n: this.skipped.size })}` : v
  }

  // Every file is a table to the user, whether it's a view over the file
  // (CSV, Parquet, JSON) or a sheet loaded into memory.
  async listTables(schema?: string | null): Promise<TableInfo[]> {
    await this.sync()
    return (await super.listTables(schema)).map((t) => ({ ...t, type: 'table' as const })).sort((a, b) => a.name.localeCompare(b.name))
  }

  // The files to show: the one file, or the folder's (not its subfolders').
  scan(): string[] {
    const root = this.root
    if (!fs.statSync(root).isDirectory()) return [root]
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.') && !e.name.startsWith('~$') && KINDS[path.extname(e.name).toLowerCase()])
      .map((e) => path.join(root, e.name))
      .sort((a, b) => a.localeCompare(b))
  }

  // One sync at a time (the sidebar can ask twice).
  sync(): Promise<void> {
    this.syncing ||= this.syncNow().finally(() => { this.syncing = null })
    return this.syncing
  }

  async syncNow(): Promise<void> {
    const files = this.scan()
    const present = new Set(files)
    for (const [file, l] of this.loaded) {
      if (present.has(file)) continue
      await this.drop(l.names)
      this.loaded.delete(file)
    }
    for (const file of this.skipped.keys()) if (!present.has(file)) this.skipped.delete(file)
    const taken = new Set([...this.loaded.values()].flatMap((l) => l.names.map((n) => n.toLowerCase())))
    for (const file of files) {
      let stamp: string
      try {
        const st = fs.statSync(file)
        stamp = `${st.mtimeMs}:${st.size}`
      } catch {
        continue // gone between the listing and now
      }
      const before = this.loaded.get(file)
      if (before?.stamp === stamp || this.skipped.get(file)?.stamp === stamp) continue
      if (before) {
        await this.drop(before.names)
        for (const n of before.names) taken.delete(n.toLowerCase())
        this.loaded.delete(file)
      }
      try {
        this.loaded.set(file, { stamp, names: await this.load(file, taken) })
        this.skipped.delete(file)
      } catch (e) {
        this.skipped.set(file, { stamp, message: `${path.basename(file)}: ${(e as Error).message.split('\n')[0]}` })
      }
    }
  }

  async drop(names: string[]) {
    for (const n of names) await this.execute(`drop view if exists ${this.quote(n)}`).catch(() => this.execute(`drop table if exists ${this.quote(n)}`)).catch(() => {})
  }

  // A name not used yet: the file's name, then with its extension, then numbered.
  unique(want: string, ext: string, taken: Set<string>): string {
    const tries = [want, `${want}_${ext}`]
    for (let i = 2; ; i++) {
      const name = tries.shift() ?? `${want}_${i}`
      if (!taken.has(name.toLowerCase())) {
        taken.add(name.toLowerCase())
        return name
      }
    }
  }

  async load(file: string, taken: Set<string>): Promise<string[]> {
    const ext = path.extname(file).toLowerCase()
    const kind = KINDS[ext]
    const base = path.basename(file, path.extname(file))
    if (kind === 'xlsx') return this.loadWorkbook(file, base, taken)
    const reader = kind === 'parquet' ? `read_parquet(${literal(file)})`
      : kind === 'json' ? `read_json_auto(${literal(file)})`
      : `read_csv(${literal(file)}${csvOptions(file, kind)})`
    const name = this.unique(base, ext.slice(1), taken)
    try {
      await this.execute(`create or replace view ${this.quote(name)} as select * from ${reader}`)
    } catch (e) {
      taken.delete(name.toLowerCase())
      throw e
    }
    return [name]
  }

  // Each sheet into a table: written to a CSV DuckDB reads back with types.
  async loadWorkbook(file: string, base: string, taken: Set<string>): Promise<string[]> {
    this.tmp ||= fs.mkdtempSync(path.join(os.tmpdir(), 'graphite-files-'))
    const first = await openData(file, { format: 'xlsx', header: true })
    const sheets = (first.sheets || []).filter((s): s is string => !!s)
    const names: string[] = []
    for (const sheet of sheets) {
      const src = sheet === first.sheet ? first : await openData(file, { format: 'xlsx', header: true, sheet })
      if (!src.fields.length) continue // an empty sheet
      const name = this.unique(sheets.length > 1 ? `${base}_${sheet}` : base, 'xlsx', taken)
      const csv = path.join(this.tmp, `sheet-${process.pid}-${Date.now()}-${names.length}.csv`)
      try {
        const out = fs.createWriteStream(csv)
        out.write(src.fields.map(csvCell).join(',') + '\n')
        for await (const b of src.rows()) out.write(b.rows.map((r) => r.map(csvCell).join(',')).join('\n') + (b.rows.length ? '\n' : ''))
        await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())))
        await this.execute(`create or replace table ${this.quote(name)} as select * from read_csv(${literal(csv)}, header = true, delim = ',', quote = '"', escape = '"', sample_size = -1)`)
        names.push(name)
      } catch (e) {
        taken.delete(name.toLowerCase())
        await this.drop(names)
        throw e
      } finally {
        fs.rmSync(csv, { force: true })
      }
    }
    return names
  }
}

module.exports = FilesDriver
export type { FilesDriver }
