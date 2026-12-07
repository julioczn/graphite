// Redis (and Valkey / KeyDB / Dragonfly) through ioredis.
//
// - The picker switches logical databases (db0, db1…).
// - Keys are the "tables" (first 1,000 found by SCAN; the table tab's filter
//   is a MATCH pattern for collection members). Each key type is shown as a
//   grid: string → value, hash → field/value, list → index/value, set →
//   member, zset → member/score, stream → id/fields, ReJSON → JSON.
// - The editor runs redis-cli style commands, one per line.
// - No grid editing; every AI command needs approval.
import Redis from 'ioredis'
import { t } from '../../shared/i18n.mts'
import { tlsOptions, modeOf } from '../lib/tls.cts'
import type { ColumnInfo, Driver, DriverConfig, ExecResult, IndexInfo, RowsResult, SchemaInfo, SchemaMap, TableInfo } from './types.cts'

/** A staged grid edit, as the renderer sends it. */
interface GridChange {
  kind: 'update' | 'delete'
  table: string
  schema?: string | null
  pk: Record<string, unknown>
  column: string
  value: string | null
}

interface PageOptions {
  table: string
  schema?: string | null
  limit: number
  offset: number
  orderBy?: string
  dir?: string
  where?: string
}

interface PageResult {
  fields: string[]
  rows: unknown[][]
  total: number | null
}

const MAX_KEYS = 1000

// redis-cli style tokenizer: spaces separate, quotes group, \ escapes in "".
function tokenize(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: string | null = null
  let has = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) { quote = null; continue }
      if (c === '\\' && quote === '"' && i + 1 < line.length) {
        const n = line[++i]
        cur += ({ n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' } as Record<string, string>)[n] ?? n
        continue
      }
      cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (/\s/.test(c)) {
      if (cur || has) out.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (quote) throw new Error(t('Aspas não fechadas'))
  if (cur || has) out.push(cur)
  return out
}

const text = (v: unknown) => (Buffer.isBuffer(v) ? v.toString('utf8') : v)

// A reply as a grid. Flat key/value replies of known commands become two columns.
const PAIRS = new Set(['HGETALL', 'CONFIG', 'XINFO'])
function replyGrid(cmd: string, reply: unknown): RowsResult {
  if (reply === null || reply === undefined) return { fields: ['value'], rows: [[null]] }
  if (!Array.isArray(reply)) return { fields: ['value'], rows: [[typeof reply === 'object' ? JSON.stringify(reply) : text(reply)]] }
  const upper = cmd.toUpperCase()
  if (PAIRS.has(upper) && reply.length % 2 === 0) {
    const rows: unknown[][] = []
    for (let i = 0; i < reply.length; i += 2) rows.push([text(reply[i]), text(reply[i + 1])])
    return { fields: upper === 'HGETALL' ? ['field', 'value'] : ['key', 'value'], rows }
  }
  return { fields: ['#', 'value'], rows: reply.map((v, i) => [i + 1, Array.isArray(v) ? JSON.stringify(v.map(text)) : text(v)]) }
}

class RedisDriver implements Driver {
  declare static tokenize: typeof tokenize
  declare config: DriverConfig
  declare dialect: string
  declare dbIndex: number
  declare client: Redis | null
  declare lastError: Error | null

  constructor(config: DriverConfig) {
    this.config = config
    this.dialect = 'redis'
  }

  quote(id: string): string {
    return /^[\w:.\-]+$/.test(id) ? String(id) : JSON.stringify(String(id))
  }

  placeholder(): string {
    return '?'
  }

  qualified(table: string): string {
    return table
  }

  async connect(): Promise<void> {
    const c = this.config
    this.dbIndex = Number(String(c.database || '0').replace(/^db/i, '')) || 0
    this.client = new Redis({
      host: c.host || 'localhost',
      port: Number(c.port) || 6379,
      username: c.user || undefined,
      password: c.password || undefined,
      db: this.dbIndex,
      tls: tlsOptions(c) || undefined,
      lazyConnect: true,
      connectTimeout: 10000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    })
    // ioredis reports a failed TLS handshake as "Connection is closed";
    // keep the real reason (bad certificate, wrong host name…) to show it.
    this.lastError = null
    this.client.on('error', (e) => { this.lastError = e })
    try {
      await this.client.connect()
    } catch (e) {
      throw this.lastError || e
    }
  }

  async disconnect(): Promise<void> {
    this.client?.disconnect()
    this.client = null
  }

  async version(): Promise<string> {
    const info = await this.client!.info('server')
    const v = /redis_version:([^\r\n]+)/.exec(info)?.[1]
    const flavor = /valkey_version:([^\r\n]+)/.exec(info) ? 'Valkey' : /dragonfly_version/.test(info) ? 'Dragonfly' : 'Redis'
    return `${flavor} ${/valkey_version:([^\r\n]+)/.exec(info)?.[1] || v || ''}`.trim()
  }

  async database(): Promise<string> {
    return `db${this.dbIndex}`
  }

  // db0…dbN; the ones with keys come first in INFO keyspace.
  async listSchemas(): Promise<SchemaInfo[]> {
    const count = Number((await this.client!.config('GET', 'databases').catch(() => [null, '16']))[1]) || 16
    return Array.from({ length: count }, (_, i) => ({ name: `db${i}`, system: false }))
  }

  async currentSchema(): Promise<string> {
    return `db${this.dbIndex}`
  }

  async useSchema(name: string): Promise<void> {
    const n = Number(String(name).replace(/^db/i, ''))
    await this.client!.select(n)
    this.dbIndex = n
  }

  // Keys as tables (type in the name column would be noisy; it goes in `kind`).
  async listTables(): Promise<TableInfo[]> {
    const keys: string[] = []
    let cursor = '0'
    do {
      const [next, batch] = await this.client!.scan(cursor, 'COUNT', 500)
      keys.push(...batch)
      cursor = next
    } while (cursor !== '0' && keys.length < MAX_KEYS)
    return keys.slice(0, MAX_KEYS).sort().map((name) => ({ name, schema: null, type: 'table' }))
  }

  async typeOf(key: string): Promise<string> {
    const type = await this.client!.type(key)
    if (type === 'none') throw new Error(t('A chave "{key}" não existe', { key }))
    return type
  }

  async listColumns(key: string): Promise<ColumnInfo[]> {
    const type = await this.typeOf(key)
    const cols = ({ string: ['value'], hash: ['field', 'value'], list: ['index', 'value'], set: ['member'], zset: ['member', 'score'], stream: ['id', 'fields'], 'ReJSON-RL': ['json'] } as Record<string, string[]>)[type] || ['value']
    // The first column identifies the row (field, index, member, id); a string
    // or JSON key is a single row, identified by its value.
    return cols.map((name, i) => ({ name, type: i === 0 ? type : 'string', nullable: false, default: null, primary: i === 0, auto: false, references: null }))
  }

  async schemaMap(): Promise<SchemaMap> {
    return {}
  }

  async listIndexes(): Promise<IndexInfo[]> {
    return []
  }

  // The Structure tab: type, TTL, size and memory of the key.
  async createScript(key: string): Promise<string> {
    const type = await this.typeOf(key)
    const ttl = await this.client!.ttl(key)
    const mem = await this.client!.memory('USAGE', key).catch(() => null)
    const encoding = await this.client!.object('ENCODING', key).catch(() => null)
    return [`TYPE ${type}`, `TTL ${ttl < 0 ? (ttl === -1 ? 'none' : ttl) : ttl + 's'}`, encoding && `ENCODING ${encoding}`, mem != null && `MEMORY ${mem} bytes`].filter(Boolean).join('\n')
  }

  async page({ table: key, limit, offset, where }: PageOptions): Promise<PageResult> {
    const type = await this.typeOf(key)
    const match = where || '*'
    const c = this.client!
    if (type === 'string') return { fields: ['value'], rows: [[await c.get(key)]], total: 1 }
    if (type === 'list') {
      const vals = await c.lrange(key, offset, offset + limit - 1)
      return { fields: ['index', 'value'], rows: vals.map((v, i) => [offset + i, v]), total: await c.llen(key) }
    }
    if (type === 'zset') {
      // ioredis types this overload's stop as text only; a number is sent as text all the same.
      const flat = await c.zrange(key, offset, (offset + limit - 1) as unknown as string, 'WITHSCORES')
      const rows: unknown[][] = []
      for (let i = 0; i < flat.length; i += 2) rows.push([flat[i], Number(flat[i + 1])])
      return { fields: ['member', 'score'], rows, total: await c.zcard(key) }
    }
    if (type === 'stream') {
      const entries = await c.xrange(key, '-', '+', 'COUNT', offset + limit)
      return { fields: ['id', 'fields'], rows: entries.slice(offset).map(([id, kv]) => [id, JSON.stringify(Object.fromEntries(kv.reduce<string[][]>((a, v, i) => (i % 2 ? a : [...a, [v, kv[i + 1]]]), [])))]), total: await c.xlen(key) }
    }
    if (type === 'ReJSON-RL') return { fields: ['json'], rows: [[await c.call('JSON.GET', key)]], total: 1 }
    // hash / set: SCAN-based, so MATCH filters members; skip to the offset.
    const rows: unknown[][] = []
    let cursor = '0'
    let seen = 0
    do {
      const [next, batch] = type === 'hash' ? await c.hscan(key, cursor, 'MATCH', match, 'COUNT', 500) : await c.sscan(key, cursor, 'MATCH', match, 'COUNT', 500)
      const items = type === 'hash' ? batch.reduce<string[][]>((a, v, i) => (i % 2 ? a : [...a, [v, batch[i + 1]]]), []) : batch.map((m) => [m])
      for (const it of items) {
        if (seen++ >= offset && rows.length < limit) rows.push(it)
      }
      cursor = next
    } while (cursor !== '0' && rows.length < limit)
    const total = where && where !== '*' ? (cursor === '0' ? seen : null) : type === 'hash' ? await c.hlen(key) : await c.scard(key)
    return { fields: type === 'hash' ? ['field', 'value'] : ['member'], rows, total }
  }

  // Grid edits as one MULTI/EXEC under WATCH: all or nothing, and nothing
  // at all if the key changes between reading it and writing.
  async applyChanges(changes: GridChange[]): Promise<number> {
    const key = changes[0].table
    const c = this.client!
    await c.watch(key)
    try {
      const type = await this.typeOf(key)
      const ops: (string | number)[][] = []
      const value = (v: unknown) => {
        if (v === null || v === undefined) throw new Error(t('O Redis não tem valores NULL'))
        return String(v)
      }
      const no = () => { throw new Error(t('Este tipo de chave do Redis não permite essa alteração')) }
      const marker = `__graphite_deleted_${Date.now()}__`
      let listDeletes = 0
      for (const ch of changes) {
        const del = ch.kind === 'delete'
        if (type === 'string') ops.push(del ? ['del', key] : ['set', key, value(ch.value), 'KEEPTTL'])
        else if (type === 'ReJSON-RL') ops.push(del ? ['del', key] : ['call', 'JSON.SET', key, '$', value(ch.value)])
        else if (type === 'hash') {
          const field = String(ch.pk.field)
          if (del) ops.push(['hdel', key, field])
          else if (ch.column === 'value') ops.push(['hset', key, field, value(ch.value)])
          else {
            const current = await c.hget(key, field)
            ops.push(['hset', key, value(ch.value), current ?? ''], ['hdel', key, field])
          }
        } else if (type === 'list') {
          const index = Number(ch.pk.index)
          if (del) { ops.push(['lset', key, index, marker]); listDeletes++ }
          else if (ch.column === 'value') ops.push(['lset', key, index, value(ch.value)])
          else no()
        } else if (type === 'set') {
          const member = String(ch.pk.member)
          ops.push(['srem', key, member])
          if (!del) ops.push(['sadd', key, value(ch.value)])
        } else if (type === 'zset') {
          const member = String(ch.pk.member)
          if (del) ops.push(['zrem', key, member])
          else if (ch.column === 'score') {
            const score = Number(ch.value)
            if (!Number.isFinite(score)) throw new Error(t('Valor inválido para um campo {kind}: {value}', { kind: 'score', value: ch.value }))
            ops.push(['zadd', key, 'XX', score, member])
          } else {
            const score = await c.zscore(key, member)
            ops.push(['zrem', key, member], ['zadd', key, score ?? 0, value(ch.value)])
          }
        } else if (type === 'stream') {
          if (del) ops.push(['xdel', key, String(ch.pk.id)])
          else no()
        } else no()
      }
      if (listDeletes) ops.push(['lrem', key, 0, marker])
      const res = await c.multi(ops).exec()
      if (!res) throw new Error(t('A chave "{key}" mudou enquanto as alterações eram aplicadas; nada foi gravado', { key }))
      const failed = res.find(([err]) => err)
      if (failed) throw failed[0]
      return changes.length
    } finally {
      await c.unwatch().catch(() => {})
    }
  }

  async *streamTable(key: string): AsyncGenerator<RowsResult> {
    let offset = 0
    for (;;) {
      const r = await this.page({ table: key, limit: 1000, offset, where: '' })
      yield { fields: r.fields, rows: r.rows }
      offset += r.rows.length
      if (r.rows.length < 1000 || (r.total !== null && offset >= r.total)) break
    }
  }

  async execute(line: string): Promise<ExecResult> {
    const args = tokenize(line)
    if (!args.length) return { affected: 0 }
    const [cmd, ...rest] = args
    const upper = cmd.toUpperCase()
    if (upper === 'SELECT') {
      await this.useSchema(rest[0])
      return { affected: 0 }
    }
    const reply = await this.client!.call(cmd, ...rest)
    if (typeof reply === 'number' && /^(DEL|UNLINK|HSET|HDEL|SADD|SREM|ZADD|ZREM|LPUSH|RPUSH|LREM|INCR|DECR|INCRBY|DECRBY|EXPIRE|PERSIST)$/.test(upper)) return { affected: reply }
    // Member/score pairs: flat (RESP2) or nested (RESP3) depending on the server.
    if (upper.startsWith('Z') && rest.some((a) => a.toUpperCase() === 'WITHSCORES') && Array.isArray(reply)) {
      const pairs = Array.isArray(reply[0]) ? reply : reply.reduce((a: unknown[][], v: unknown, i: number) => (i % 2 ? a : [...a, [v, reply[i + 1]]]), [])
      return { fields: ['member', 'score'], rows: pairs.map(([m, sc]) => [text(m), Number(sc)]) }
    }
    // *SCAN: [next cursor, items] → the items (pairs for HSCAN / ZSCAN), cursor in the column name.
    if (/SCAN$/.test(upper) && Array.isArray(reply) && reply.length === 2 && Array.isArray(reply[1])) {
      const items = reply[1]
      const label = `next cursor ${text(reply[0])}`
      if (upper === 'HSCAN' || upper === 'ZSCAN') {
        const rows: unknown[][] = []
        for (let i = 0; i < items.length; i += 2) rows.push([text(items[i]), text(items[i + 1])])
        return { fields: [upper === 'HSCAN' ? 'field' : 'member', upper === 'HSCAN' ? 'value' : 'score'], rows, cursor: label }
      }
      return { fields: [label], rows: items.map((v) => [text(v)]) }
    }
    return replyGrid(cmd, reply)
  }

  async *stream(line: string): AsyncGenerator<RowsResult> {
    // A write yields { affected } (Driver.stream's type only covers rows).
    yield (await this.execute(line)) as RowsResult
  }

  async firstRows(line: string, limit: number): Promise<ExecResult> {
    const r = await this.execute(line)
    return r.rows ? { ...r, rows: r.rows.slice(0, limit + 1) } : r
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }

  async readOnly<T>(fn: () => Promise<T>): Promise<T> {
    return fn()
  }
}

RedisDriver.tokenize = tokenize
module.exports = RedisDriver
export type { RedisDriver }
