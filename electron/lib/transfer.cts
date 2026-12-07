// Copy tables (or a query result) from one open connection to another, across
// engines: PostgreSQL → MySQL, SQLite → SQL Server… Rows stream from the
// source in batches and are inserted in the target; missing tables are
// created with types mapped between engines (shared/ddl.mjs).
//
// args: { items: [{ table, schema, query?, targetTable, targetSchema }],
//         mode: 'append' | 'truncate' | 'replace', create: bool, atomic: bool }
const ddl = require('../../shared/ddl.mjs')
const { writer, inTransaction } = require('./writer.cjs')
const { inferTypes } = require('./importer.cjs')
const { t } = require('../../shared/i18n.mjs')

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()

async function exists(d, table, schema) {
  const list = await d.listTables(schema ?? undefined).catch(() => [])
  return list.find((x) => sameName(x.name, table) && (!schema || !x.schema || sameName(x.schema, schema)))
}

// Target columns for a source table (its catalog) or a query (sample values).
async function sourceColumns(src, item, sample) {
  if (!item.query) {
    const cols = await src.listColumns(item.table, item.schema ?? undefined)
    return cols.map((c) => ({ name: c.name, canonical: ddl.canonicalType(c.type), nullable: c.nullable !== false, primary: !!c.primary }))
  }
  const types = inferTypes(sample.fields, sample.rows.map((r) => r.map((v) => (v instanceof Date ? v.toISOString() : typeof v === 'object' && v !== null && !(v instanceof Uint8Array) ? JSON.stringify(v) : v))))
  // Only a sample was seen: leave room for longer text and bigger numbers.
  const widen = (c) => (c.kind === 'varchar' ? { kind: 'varchar', size: 255 } : c.kind === 'int' ? { kind: 'bigint' } : c.kind === 'decimal' ? { kind: 'decimal', size: 38, scale: Math.max(c.scale ?? 0, 6) } : c)
  return sample.fields.map((f, i) => ({ name: f, canonical: widen(types[i]), nullable: true, primary: false }))
}

async function transfer(src, dst, args, job) {
  const items = args.items || []
  if (src.beginSnapshot) await src.beginSnapshot()
  job.plan(items.map((i) => i.targetTable), {})
  const done = []
  for (const item of items) {
    job.check()
    const target = item.targetTable || item.table
    const tschema = item.targetSchema ?? null
    job.table(target)
    const sql = item.query
      ? item.query.replace(/[\s;]+$/, '')
      : `select ${src.selectList ? await src.selectList(item.table, item.schema) : '*'} from ${src.qualified(item.table, item.schema)}`
    const stream = src.stream(sql, { batch: 1000, raw: true })
    const first = await stream.next()
    const sample = first.done ? { fields: [], rows: [] } : first.value
    const cols = await sourceColumns(src, item, sample)
    const names = sample.fields.length ? sample.fields : cols.map((c) => c.name)

    let have = await exists(dst, target, tschema)
    const create = async () => {
      const columns = names.map((n) => {
        const c = cols.find((x) => x.name === n) || { canonical: { kind: 'text' }, nullable: true }
        return { name: n, type: ddl.renderType(dst.dialect, c.canonical), nullable: c.primary ? false : c.nullable, primary: c.primary }
      })
      for (const s of ddl.createTable(dst.dialect, { name: target, schema: tschema, columns })) await dst.execute(s.replace(/;$/, ''))
    }
    if (have && args.mode === 'replace') {
      await dst.execute(ddl.dropTable(dst.dialect, { name: have.name, schema: tschema }).replace(/;$/, ''))
      have = null
    }
    if (!have) {
      if (args.create === false) throw new Error(t('A tabela {table} não existe no destino', { table: target }))
      await create()
    }
    const realName = have?.name || target
    // Insert by the target's column names (Oracle upper-cases unquoted names).
    const tcols = await dst.listColumns(realName, tschema ?? undefined)
    const colNames = names.map((n) => tcols.find((c) => sameName(c.name, n))?.name)
    const missing = names.filter((_, i) => !colNames[i])
    if (missing.length) throw new Error(t('Colunas que não existem em {table}: {columns}', { table: realName, columns: missing.join(', ') }))
    const w = writer(dst, { table: realName, schema: tschema, columns: colNames })
    let rows = 0
    await inTransaction(dst, args.atomic !== false, async () => {
      if (have && args.mode === 'truncate') await dst.execute(`delete from ${dst.qualified(realName, tschema)}`)
      if (!first.done && sample.rows.length) {
        await w.write(sample.rows)
        rows += sample.rows.length
        job.rows(sample.rows.length)
      }
      for await (const batch of stream) {
        job.check()
        await w.write(batch.rows)
        rows += batch.rows.length
        job.rows(batch.rows.length)
      }
    })
    done.push({ table: realName, rows })
  }
  return { rows: job.totalRows, tables: done }
}

module.exports = { transfer }
