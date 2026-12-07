// DDL generation for the SQL families: CREATE / ALTER TABLE, indexes and
// foreign keys, plus a type mapping between engines. Pure functions, used by
// the table designer (renderer), schema compare and data transfer (utility).
//
// A table model:
//   { name, schema, columns: [Column], indexes: [Index], foreignKeys: [ForeignKey], pkName? }
//   Column     = { name, type, nullable, default, primary, auto?, orig? }   orig: name before edits
//   Index      = { name, columns: [name], unique, orig? }
//   ForeignKey = { name, columns: [name], refTable, refSchema?, refColumns: [name], onDelete?, onUpdate?, orig? }
//
// Dialects: 'postgres' | 'mysql' | 'sqlite' | 'mssql' | 'oracle' | 'duckdb' | 'firebird' | 'clickhouse'

export type DdlDialect = 'postgres' | 'mysql' | 'sqlite' | 'mssql' | 'oracle' | 'duckdb' | 'firebird' | 'clickhouse'
/** Any driver dialect is accepted: the ones above get their own SQL, others PostgreSQL-like. */
export type Dialect = DdlDialect | (string & {})

export interface DdlColumn {
  name: string
  type: string
  nullable?: boolean
  default?: string | null
  primary?: boolean
  auto?: boolean
  /** Name before edits (table designer, schema compare). */
  orig?: string
}

export interface DdlIndex {
  name: string
  columns: string[]
  unique?: boolean
  primary?: boolean
  orig?: string
}

export interface DdlForeignKey {
  name?: string
  columns: string[]
  refTable: string
  refSchema?: string | null
  refColumns: string[]
  onDelete?: string | null
  onUpdate?: string | null
  orig?: string
}

export interface DdlTable {
  name: string
  schema?: string | null
  columns: DdlColumn[]
  indexes?: DdlIndex[]
  foreignKeys?: DdlForeignKey[]
  pkName?: string | null
}

/** Just what names a table. */
export type TableRef = Pick<DdlTable, 'name' | 'schema'>

export type CanonicalKind = 'smallint' | 'int' | 'bigint' | 'bool' | 'decimal' | 'float' | 'varchar' | 'char' | 'text' | 'date' | 'time' | 'timestamp' | 'timestamptz' | 'uuid' | 'json' | 'binary'

export interface CanonicalType {
  kind: CanonicalKind
  size?: number
  scale?: number
}

export interface AlterResult {
  statements: string[]
  warnings: string[]
  /** The statements rebuild the table (SQLite). */
  recreate: boolean
}

export type Translator = (key: string, params?: Record<string, unknown>) => string

export const DDL_DIALECTS: Dialect[] = ['postgres', 'mysql', 'sqlite', 'mssql', 'oracle', 'duckdb', 'firebird', 'clickhouse']

// Warnings are translated by whoever uses this module (renderer or utility).
let t: Translator = (key, params = {}) => key.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m))
export function useTranslator(fn: Translator): void {
  t = fn
}

export function quoteId(dialect: Dialect, id: string | number): string {
  const s = String(id)
  if (dialect === 'mysql' || dialect === 'clickhouse') return '`' + s.replace(/`/g, '``') + '`'
  if (dialect === 'mssql') return `[${s.replace(/]/g, ']]')}]`
  return `"${s.replace(/"/g, '""')}"`
}

export function qualify(dialect: Dialect, name: string, schema?: string | null): string {
  return schema && dialect !== 'sqlite' && dialect !== 'firebird' ? `${quoteId(dialect, schema)}.${quoteId(dialect, name)}` : quoteId(dialect, name)
}

// sp_rename's first argument is an object name SQL Server parses (dots split
// it), so each part is bracketed; the new name is taken literally. Both are
// string literals, so quotes are doubled.
const mssqlObject = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).map((p) => quoteId('mssql', p!)).join('.')
const mssqlString = (s: string) => `N'${s.replace(/'/g, "''")}'`

const list = (dialect: Dialect, cols: string[]) => cols.map((c) => quoteId(dialect, c)).join(', ')

// --- column types --------------------------------------------------------------------
// Types offered in the designer (free text is accepted too).
export const TYPE_SUGGESTIONS: Record<DdlDialect, string[]> & Partial<Record<string, string[]>> = {
  postgres: ['integer', 'bigint', 'smallint', 'serial', 'bigserial', 'numeric(12,2)', 'real', 'double precision', 'boolean', 'text', 'varchar(255)', 'char(1)', 'date', 'time', 'timestamp', 'timestamptz', 'interval', 'uuid', 'json', 'jsonb', 'bytea', 'inet', 'text[]'],
  mysql: ['int', 'bigint', 'smallint', 'tinyint', 'decimal(12,2)', 'float', 'double', 'tinyint(1)', 'varchar(255)', 'char(1)', 'text', 'mediumtext', 'longtext', 'date', 'time', 'datetime', 'timestamp', 'year', 'json', 'blob', 'longblob', "enum('a','b')"],
  sqlite: ['INTEGER', 'REAL', 'NUMERIC', 'TEXT', 'BLOB', 'BOOLEAN', 'DATE', 'DATETIME', 'VARCHAR(255)'],
  mssql: ['int', 'bigint', 'smallint', 'tinyint', 'bit', 'decimal(12,2)', 'float', 'money', 'nvarchar(255)', 'nvarchar(max)', 'varchar(255)', 'nchar(1)', 'date', 'time', 'datetime2', 'datetimeoffset', 'uniqueidentifier', 'varbinary(max)'],
  oracle: ['NUMBER', 'NUMBER(10)', 'NUMBER(19)', 'NUMBER(12,2)', 'BINARY_DOUBLE', 'VARCHAR2(255 CHAR)', 'NVARCHAR2(255)', 'CHAR(1)', 'CLOB', 'DATE', 'TIMESTAMP', 'TIMESTAMP WITH TIME ZONE', 'BLOB', 'RAW(16)'],
  duckdb: ['INTEGER', 'BIGINT', 'SMALLINT', 'DECIMAL(12,2)', 'DOUBLE', 'BOOLEAN', 'VARCHAR', 'DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMPTZ', 'INTERVAL', 'UUID', 'JSON', 'BLOB', 'VARCHAR[]'],
  firebird: ['INTEGER', 'BIGINT', 'SMALLINT', 'NUMERIC(12,2)', 'DOUBLE PRECISION', 'BOOLEAN', 'VARCHAR(255)', 'CHAR(1)', 'BLOB SUB_TYPE TEXT', 'DATE', 'TIME', 'TIMESTAMP', 'BLOB'],
  clickhouse: ['Int32', 'Int64', 'UInt32', 'UInt64', 'Float64', 'Decimal(12,2)', 'Bool', 'String', 'FixedString(1)', 'Date', 'DateTime', 'DateTime64(3)', 'UUID', 'JSON', 'Array(String)', 'LowCardinality(String)'],
}

// A type in any engine's spelling → a canonical kind.
//   { kind: 'smallint'|'int'|'bigint'|'bool'|'decimal'|'float'|'varchar'|'char'|'text'|'date'|'time'|'timestamp'|'timestamptz'|'uuid'|'json'|'binary', size?, scale? }
export function canonicalType(type: string | null | undefined): CanonicalType {
  const raw = String(type || '').trim()
  const ty = raw.toLowerCase().replace(/^nullable\((.*)\)$/, '$1').replace(/^lowcardinality\((.*)\)$/, '$1').replace(/\s+/g, ' ')
  const args = /\(([^)]*)\)/.exec(ty)?.[1]?.split(',').map((x) => x.trim())
  const n = (i: number) => (args && /^\d+$/.test(args[i] || '') ? Number(args[i]) : undefined)
  if (/^(bool|boolean|bit)(\(1\))?$/.test(ty) || ty === 'tinyint(1)') return { kind: 'bool' }
  if (/^(smallint|int2|tinyint|int16|uint8|smallserial|utinyint|usmallint)(\(\d+\))?( unsigned)?$/.test(ty)) return { kind: 'smallint' }
  if (/^(serial|int4|integer|int|mediumint|int32|uint16|uint32|uinteger)(\(\d+\))?( unsigned)?$/.test(ty)) return { kind: 'int' }
  if (/^(bigint|int8|bigserial|int64|uint64|int128|int256|hugeint|ubigint)(\(\d+\))?( unsigned)?$/.test(ty)) return { kind: 'bigint' }
  if (/^(numeric|decimal|number|dec|money|smallmoney|decimal\d+)/.test(ty)) {
    // Oracle NUMBER(p) with no scale is an integer.
    if (/^number\(\d+\)$/.test(ty) || /^number\(\d+,\s*0\)$/.test(ty)) {
      const p = n(0)! // the pattern above has the digits
      return { kind: p <= 4 ? 'smallint' : p <= 9 ? 'int' : p <= 18 ? 'bigint' : 'decimal', size: p > 18 ? p : undefined, scale: 0 }
    }
    if (/money/.test(ty)) return { kind: 'decimal', size: 19, scale: 4 }
    return { kind: 'decimal', size: n(0), scale: n(1) }
  }
  if (/^(real|float|double|float4|float8|float32|float64|binary_float|binary_double|double precision)/.test(ty)) return { kind: 'float' }
  if (/^(uuid|uniqueidentifier)$/.test(ty)) return { kind: 'uuid' }
  if (/^(json|jsonb|object\('json'\))$/.test(ty)) return { kind: 'json' }
  if (/^(bytea|blob|longblob|mediumblob|tinyblob|binary|varbinary|image|raw|long raw|blob sub_type (0|binary))/.test(ty) && !/sub_type (1|text)/.test(ty)) return { kind: 'binary' }
  if (/^(timestamptz|timestamp with time zone|timestamp\(\d\) with time zone|datetimeoffset|timestamp with local time zone)/.test(ty)) return { kind: 'timestamptz' }
  if (/^(timestamp|datetime|datetime2|smalldatetime|datetime64)/.test(ty)) return { kind: 'timestamp' }
  if (/^date$/.test(ty) || ty === 'date32') return { kind: 'date' }
  if (/^(time|time without time zone|time\(\d\))/.test(ty)) return { kind: 'time' }
  if (/^(n?char|character|nchar|fixedstring)\b/.test(ty) && !/varying/.test(ty)) return { kind: 'char', size: n(0) }
  if (/^(n?varchar2?|character varying|varchar|string\(\d+\)|nvarchar)/.test(ty)) {
    const size = n(0)
    return size ? { kind: 'varchar', size } : { kind: 'text' }
  }
  return { kind: 'text' }
}

// A canonical kind in the target engine's spelling.
export function renderType(dialect: Dialect, c: CanonicalType): string {
  const dec = (d = 'decimal') => (c.size ? `${d}(${c.size}${c.scale !== undefined ? `,${c.scale}` : ''})` : d === 'decimal' && dialect === 'mysql' ? 'decimal(38,10)' : d)
  // c.size is undefined for most kinds: `undefined > n` is false, as intended.
  const T: Record<string, Record<CanonicalKind, string>> = {
    postgres: { smallint: 'smallint', int: 'integer', bigint: 'bigint', bool: 'boolean', decimal: dec('numeric'), float: 'double precision', varchar: `varchar(${c.size})`, char: `char(${c.size || 1})`, text: 'text', date: 'date', time: 'time', timestamp: 'timestamp', timestamptz: 'timestamptz', uuid: 'uuid', json: 'jsonb', binary: 'bytea' },
    mysql: { smallint: 'smallint', int: 'int', bigint: 'bigint', bool: 'tinyint(1)', decimal: dec(), float: 'double', varchar: c.size! > 16000 ? 'longtext' : `varchar(${c.size})`, char: `char(${Math.min(c.size || 1, 255)})`, text: 'longtext', date: 'date', time: 'time', timestamp: 'datetime(6)', timestamptz: 'datetime(6)', uuid: 'char(36)', json: 'json', binary: 'longblob' },
    sqlite: { smallint: 'INTEGER', int: 'INTEGER', bigint: 'INTEGER', bool: 'BOOLEAN', decimal: 'NUMERIC', float: 'REAL', varchar: 'TEXT', char: 'TEXT', text: 'TEXT', date: 'DATE', time: 'TEXT', timestamp: 'DATETIME', timestamptz: 'DATETIME', uuid: 'TEXT', json: 'TEXT', binary: 'BLOB' },
    mssql: { smallint: 'smallint', int: 'int', bigint: 'bigint', bool: 'bit', decimal: c.size ? dec() : 'decimal(38,10)', float: 'float', varchar: c.size! > 4000 ? 'nvarchar(max)' : `nvarchar(${c.size})`, char: `nchar(${Math.min(c.size || 1, 4000)})`, text: 'nvarchar(max)', date: 'date', time: 'time', timestamp: 'datetime2', timestamptz: 'datetimeoffset', uuid: 'uniqueidentifier', json: 'nvarchar(max)', binary: 'varbinary(max)' },
    oracle: { smallint: 'NUMBER(5)', int: 'NUMBER(10)', bigint: 'NUMBER(19)', bool: 'NUMBER(1)', decimal: c.size ? dec('NUMBER') : 'NUMBER', float: 'BINARY_DOUBLE', varchar: c.size! > 4000 ? 'CLOB' : `VARCHAR2(${c.size} CHAR)`, char: `CHAR(${Math.min(c.size || 1, 2000)} CHAR)`, text: 'CLOB', date: 'DATE', time: 'VARCHAR2(16)', timestamp: 'TIMESTAMP', timestamptz: 'TIMESTAMP WITH TIME ZONE', uuid: 'VARCHAR2(36)', json: 'CLOB', binary: 'BLOB' },
    duckdb: { smallint: 'SMALLINT', int: 'INTEGER', bigint: 'BIGINT', bool: 'BOOLEAN', decimal: c.size && c.size <= 38 ? dec('DECIMAL') : 'DOUBLE', float: 'DOUBLE', varchar: 'VARCHAR', char: 'VARCHAR', text: 'VARCHAR', date: 'DATE', time: 'TIME', timestamp: 'TIMESTAMP', timestamptz: 'TIMESTAMPTZ', uuid: 'UUID', json: 'JSON', binary: 'BLOB' },
    firebird: { smallint: 'SMALLINT', int: 'INTEGER', bigint: 'BIGINT', bool: 'BOOLEAN', decimal: c.size && c.size <= 18 ? dec('NUMERIC') : 'NUMERIC(18,4)', float: 'DOUBLE PRECISION', varchar: c.size! > 8191 ? 'BLOB SUB_TYPE TEXT' : `VARCHAR(${c.size})`, char: `CHAR(${c.size || 1})`, text: 'BLOB SUB_TYPE TEXT', date: 'DATE', time: 'TIME', timestamp: 'TIMESTAMP', timestamptz: 'TIMESTAMP WITH TIME ZONE', uuid: 'CHAR(36)', json: 'BLOB SUB_TYPE TEXT', binary: 'BLOB' },
    clickhouse: { smallint: 'Int16', int: 'Int32', bigint: 'Int64', bool: 'Bool', decimal: c.size ? `Decimal(${Math.min(c.size, 76)}, ${c.scale ?? 0})` : 'Float64', float: 'Float64', varchar: 'String', char: 'String', text: 'String', date: 'Date', time: 'String', timestamp: 'DateTime64(6)', timestamptz: 'DateTime64(6)', uuid: 'UUID', json: 'String', binary: 'String' },
  }
  return (T[dialect] || T.postgres)[c.kind] || 'text'
}

export const mapType = (type: string | null | undefined, toDialect: Dialect): string => renderType(toDialect, canonicalType(type))

// --- CREATE ---------------------------------------------------------------------------
function autoClause(dialect: Dialect, type: string): string {
  switch (dialect) {
    case 'postgres': return ' GENERATED BY DEFAULT AS IDENTITY'
    case 'mysql': return ' AUTO_INCREMENT'
    case 'mssql': return ' IDENTITY(1,1)'
    case 'oracle': return ' GENERATED BY DEFAULT AS IDENTITY'
    case 'firebird': return ' GENERATED BY DEFAULT AS IDENTITY'
    default: return ''
  }
}

export function columnDef(dialect: Dialect, c: DdlColumn, { inlinePk = false }: { inlinePk?: boolean } = {}): string {
  const type = dialect === 'clickhouse' && c.nullable && !c.primary ? `Nullable(${c.type})` : c.type
  let s = `${quoteId(dialect, c.name)} ${type}`
  // SQLite: INTEGER PRIMARY KEY is the rowid (auto-filled).
  if (dialect === 'sqlite' && inlinePk) s += ' PRIMARY KEY' + (c.auto ? ' AUTOINCREMENT' : '')
  else if (c.auto && !/serial/i.test(c.type)) s += autoClause(dialect, c.type)
  if (dialect === 'clickhouse') return c.default !== null && c.default !== undefined && c.default !== '' ? `${s} DEFAULT ${c.default}` : s
  if (c.default !== null && c.default !== undefined && c.default !== '') s += ` DEFAULT ${c.default}`
  if (!c.nullable) s += ' NOT NULL'
  return s
}

export function createTable(dialect: Dialect, tbl: DdlTable): string[] {
  const name = qualify(dialect, tbl.name, tbl.schema)
  const pk = tbl.columns.filter((c) => c.primary).map((c) => c.name)
  // SQLite's AUTOINCREMENT only works on an inline INTEGER PRIMARY KEY.
  const inlinePk = dialect === 'sqlite' && pk.length === 1 && /^integer$/i.test(tbl.columns.find((c) => c.primary)!.type)
  const lines = tbl.columns.map((c) => '  ' + columnDef(dialect, c, { inlinePk: inlinePk && c.primary }))
  if (pk.length && !inlinePk && dialect !== 'clickhouse') lines.push(`  ${tbl.pkName && dialect !== 'mysql' ? `CONSTRAINT ${quoteId(dialect, tbl.pkName)} ` : ''}PRIMARY KEY (${list(dialect, pk)})`)
  for (const fk of tbl.foreignKeys || []) if (dialect !== 'clickhouse') lines.push('  ' + fkClause(dialect, fk))
  let sql = `CREATE TABLE ${name} (\n${lines.join(',\n')}\n)`
  if (dialect === 'clickhouse') sql += `\nENGINE = MergeTree\nORDER BY ${pk.length ? `(${list(dialect, pk)})` : 'tuple()'}`
  const out = [sql + ';']
  for (const ix of tbl.indexes || []) if (!ix.primary) out.push(createIndex(dialect, tbl, ix))
  return out
}

function fkClause(dialect: Dialect, fk: DdlForeignKey): string {
  const ref = qualify(dialect, fk.refTable, fk.refSchema)
  let s = `${fk.name ? `CONSTRAINT ${quoteId(dialect, fk.name)} ` : ''}FOREIGN KEY (${list(dialect, fk.columns)}) REFERENCES ${ref} (${list(dialect, fk.refColumns)})`
  if (fk.onDelete && fk.onDelete !== 'NO ACTION') s += ` ON DELETE ${fk.onDelete}`
  if (fk.onUpdate && fk.onUpdate !== 'NO ACTION' && dialect !== 'oracle') s += ` ON UPDATE ${fk.onUpdate}`
  return s
}

export function createIndex(dialect: Dialect, tbl: TableRef, ix: DdlIndex): string {
  const on = qualify(dialect, tbl.name, tbl.schema)
  if (dialect === 'clickhouse') return `ALTER TABLE ${on} ADD INDEX ${quoteId(dialect, ix.name)} (${list(dialect, ix.columns)}) TYPE minmax;`
  // PostgreSQL / Oracle / DuckDB put the index in the table's schema already.
  return `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX ${quoteId(dialect, ix.name)} ON ${on} (${list(dialect, ix.columns)});`
}

export function dropIndex(dialect: Dialect, tbl: TableRef, name: string): string {
  const on = qualify(dialect, tbl.name, tbl.schema)
  if (dialect === 'mysql' || dialect === 'mssql') return `DROP INDEX ${quoteId(dialect, name)} ON ${on};`
  if (dialect === 'clickhouse') return `ALTER TABLE ${on} DROP INDEX ${quoteId(dialect, name)};`
  return `DROP INDEX ${qualify(dialect, name, ['postgres', 'oracle', 'duckdb'].includes(dialect) ? tbl.schema : null)};`
}

// --- ALTER ----------------------------------------------------------------------------
const same = (a: unknown, b: unknown) => String(a ?? '').trim() === String(b ?? '').trim()
const sameType = (a: string | null | undefined, b: string | null | undefined) => String(a || '').replace(/\s+/g, '').toLowerCase() === String(b || '').replace(/\s+/g, '').toLowerCase()

// Statements that turn `before` into `after`. (SQL Server's DECLARE … IF …
// pairs carry no semicolon between them, so a script splitter keeps them in
// one batch.) Returns { statements, warnings, recreate }:
// recreate = true when the engine can't alter in place (SQLite) and the
// statements rebuild the table (copy, drop, rename).
export function alterTable(dialect: Dialect, before: DdlTable, after: DdlTable): AlterResult {
  const T = (tbl: TableRef) => qualify(dialect, tbl.name, tbl.schema)
  const q = (id: string) => quoteId(dialect, id)
  const out: string[] = []
  const warnings: string[] = []
  const table: DdlTable = { ...after, name: before.name, schema: before.schema }
  let tname = T(table)

  const byOrig = new Map(before.columns.map((c) => [c.name, c]))
  const kept = after.columns.filter((c) => c.orig && byOrig.has(c.orig))
  const added = after.columns.filter((c) => !c.orig || !byOrig.has(c.orig))
  const keptOrig = new Set(kept.map((c) => c.orig))
  const dropped = before.columns.filter((c) => !keptOrig.has(c.name))

  const pkBefore = before.columns.filter((c) => c.primary).map((c) => c.name)
  const pkAfter = after.columns.filter((c) => c.primary).map((c) => c.orig || c.name)
  const pkChanged = pkBefore.join('\u0000') !== pkAfter.join('\u0000') || after.columns.some((c) => c.primary && c.orig && c.name !== c.orig && byOrig.get(c.orig)?.primary === false)

  const changedCols = kept.filter((c) => {
    const o = byOrig.get(c.orig!)!
    return !sameType(o.type, c.type) || !!o.nullable !== !!c.nullable || !same(o.default, c.default)
  })

  // SQLite alters little in place: rename table / column, add / drop column.
  // Anything else rebuilds the table.
  const fkChanged = JSON.stringify((before.foreignKeys || []).map(fkKey)) !== JSON.stringify((after.foreignKeys || []).map(fkKey))
  if (dialect === 'sqlite' && (changedCols.length || pkChanged || fkChanged || dropped.some((c) => c.primary) || added.some((c) => c.primary || (!c.nullable && (c.default === null || c.default === undefined || c.default === ''))))) {
    return sqliteRebuild(before, after)
  }

  if (after.name !== before.name) {
    out.push(dialect === 'mssql'
      ? `EXEC sp_rename ${mssqlString(mssqlObject(before.schema, before.name))}, ${mssqlString(after.name)};`
      : dialect === 'mysql' ? `RENAME TABLE ${tname} TO ${qualify(dialect, after.name, before.schema)};`
      : dialect === 'clickhouse' ? `RENAME TABLE ${tname} TO ${qualify(dialect, after.name, before.schema)};`
      : dialect === 'firebird' ? (warnings.push(t('Firebird não renomeia tabelas: crie outra e copie os dados.')), `-- ALTER TABLE ${tname} RENAME TO ${q(after.name)}; -- não suportado`)
      : `ALTER TABLE ${tname} RENAME TO ${q(after.name)};`)
    table.name = after.name
    tname = T(table)
  }

  // Foreign keys and indexes that will change go first (they may hold the columns).
  const fkDiff = diffNamed(before.foreignKeys || [], after.foreignKeys || [], fkKey)
  // DuckDB has no ALTER TABLE for foreign keys (neither DROP nor ADD
  // CONSTRAINT): say so, leave the lines as comments.
  const fkByHand = dialect === 'duckdb' && (fkDiff.removed.length || fkDiff.added.length)
  if (fkByHand) warnings.push(t('DuckDB não altera chaves estrangeiras de uma tabela existente: recrie a tabela para mudá-las.'))
  // (line breaks out: a name with one would end the comment)
  const fkComment = (fk: DdlForeignKey, what: string) => `-- ${`${tname}: FOREIGN KEY (${list(dialect, fk.columns)}) REFERENCES ${quoteId(dialect, fk.refTable)}`.replace(/[\r\n]+/g, ' ')} — ${what}`
  for (const fk of fkDiff.removed) {
    if (fkByHand) {
      out.push(fkComment(fk, t('não removida')))
      continue
    }
    // Without the constraint's name there's nothing to drop by: say so instead
    // of emitting DROP CONSTRAINT "undefined".
    if (!fk.name) {
      warnings.push(t('A chave estrangeira ({columns}) → {table} não tem nome conhecido: remova-a à mão.', { columns: fk.columns.join(', '), table: fk.refTable }))
      out.push(fkComment(fk, t('sem nome, não removida')))
      continue
    }
    out.push(dropFk(dialect, tname, fk.name))
  }
  const ixDiff = diffNamed((before.indexes || []).filter((i) => !i.primary), (after.indexes || []).filter((i) => !i.primary), ixKey)
  for (const ix of ixDiff.removed) out.push(dropIndex(dialect, table, ix.name))

  if (pkChanged && pkBefore.length) out.push(dropPk(dialect, tname, before.pkName, table))

  for (const c of dropped) out.push(dialect === 'firebird' ? `ALTER TABLE ${tname} DROP ${q(c.name)};` : `ALTER TABLE ${tname} DROP COLUMN ${q(c.name)};`)

  for (const c of kept) {
    if (c.name === c.orig) continue
    out.push(dialect === 'mssql'
      ? `EXEC sp_rename ${mssqlString(mssqlObject(table.schema, table.name, c.orig))}, ${mssqlString(c.name)}, 'COLUMN';`
      : dialect === 'firebird' ? `ALTER TABLE ${tname} ALTER COLUMN ${q(c.orig!)} TO ${q(c.name)};`
      : `ALTER TABLE ${tname} RENAME COLUMN ${q(c.orig!)} TO ${q(c.name)};`)
  }

  for (const c of changedCols) out.push(...alterColumn(dialect, tname, table, byOrig.get(c.orig!)!, c, warnings))

  for (const c of added) {
    const def = columnDef(dialect, { ...c, primary: false })
    if (!c.nullable && (c.default === null || c.default === undefined || c.default === '') && dialect !== 'clickhouse')
      warnings.push(t('Coluna {name}: NOT NULL sem valor padrão falha se a tabela já tem linhas.', { name: c.name }))
    out.push(dialect === 'oracle' ? `ALTER TABLE ${tname} ADD (${def});`
      : dialect === 'mssql' || dialect === 'firebird' ? `ALTER TABLE ${tname} ADD ${def};`
      : `ALTER TABLE ${tname} ADD COLUMN ${def};`)
  }

  if (pkChanged && pkAfter.length) {
    const cols = after.columns.filter((c) => c.primary).map((c) => c.name)
    out.push(dialect === 'clickhouse'
      ? (warnings.push(t('ClickHouse: a chave de ordenação (ORDER BY) não muda depois de criada.')), `-- ${tname}: PRIMARY KEY (${list(dialect, cols)})`)
      : `ALTER TABLE ${tname} ADD ${after.pkName && dialect !== 'mysql' ? `CONSTRAINT ${q(after.pkName)} ` : ''}PRIMARY KEY (${list(dialect, cols)});`)
  }

  for (const ix of ixDiff.added) out.push(createIndex(dialect, table, ix))
  for (const fk of fkDiff.added) out.push(fkByHand ? fkComment(fk, t('não criada')) : `ALTER TABLE ${tname} ADD ${fkClause(dialect, fk)};`)

  return { statements: out, warnings, recreate: false }
}

const ixKey = (i: DdlIndex) => `${i.name}|${i.unique ? 1 : 0}|${i.columns.join(',')}`
const fkKey = (f: DdlForeignKey) => `${f.name}|${f.columns.join(',')}|${f.refSchema || ''}.${f.refTable}|${f.refColumns.join(',')}|${f.onDelete && f.onDelete !== 'NO ACTION' ? f.onDelete : ''}|${f.onUpdate && f.onUpdate !== 'NO ACTION' ? f.onUpdate : ''}`

function diffNamed<T>(before: T[], after: T[], key: (x: T) => string): { removed: T[]; added: T[] } {
  const a = new Set(after.map(key))
  const b = new Set(before.map(key))
  return { removed: before.filter((x) => !a.has(key(x))), added: after.filter((x) => !b.has(key(x))) }
}

function dropFk(dialect: Dialect, tname: string, name: string): string {
  if (dialect === 'mysql') return `ALTER TABLE ${tname} DROP FOREIGN KEY ${quoteId(dialect, name)};`
  return `ALTER TABLE ${tname} DROP CONSTRAINT ${quoteId(dialect, name)};`
}

function dropPk(dialect: Dialect, tname: string, pkName: string | null | undefined, table: TableRef): string {
  if (dialect === 'mysql' || dialect === 'oracle') return `ALTER TABLE ${tname} DROP PRIMARY KEY;`
  if (pkName) return `ALTER TABLE ${tname} DROP CONSTRAINT ${quoteId(dialect, pkName)};`
  if (dialect === 'postgres' || dialect === 'duckdb') return `ALTER TABLE ${tname} DROP CONSTRAINT ${quoteId(dialect, `${table.name}_pkey`)};`
  if (dialect === 'mssql') {
    const obj = `${table.schema ? table.schema + '.' : ''}${table.name}`.replace(/'/g, "''")
    return `DECLARE @pk sysname = (SELECT name FROM sys.key_constraints WHERE type = 'PK' AND parent_object_id = OBJECT_ID('${obj}'))\nIF @pk IS NOT NULL EXEC('ALTER TABLE ${tname.replace(/'/g, "''")} DROP CONSTRAINT [' + @pk + ']');`
  }
  return `ALTER TABLE ${tname} DROP PRIMARY KEY;`
}

function alterColumn(dialect: Dialect, tname: string, table: TableRef, o: DdlColumn, c: DdlColumn, warnings: string[]): string[] {
  const q = (id: string) => quoteId(dialect, id)
  const col = q(c.name)
  const typeChanged = !sameType(o.type, c.type)
  const nullChanged = !!o.nullable !== !!c.nullable
  const defChanged = !same(o.default, c.default)
  const hasDef = c.default !== null && c.default !== undefined && c.default !== ''
  const out: string[] = []
  switch (dialect) {
    case 'postgres':
    case 'duckdb':
      if (typeChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} TYPE ${c.type}${dialect === 'postgres' ? ` USING ${col}::${c.type}` : ''};`)
      if (nullChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} ${c.nullable ? 'DROP' : 'SET'} NOT NULL;`)
      if (defChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} ${hasDef ? `SET DEFAULT ${c.default}` : 'DROP DEFAULT'};`)
      break
    case 'mysql':
      // MODIFY restates the whole column, so it covers type, NULL and default at once.
      out.push(`ALTER TABLE ${tname} MODIFY COLUMN ${columnDef(dialect, { ...c, primary: false })};`)
      break
    case 'mssql': {
      if (typeChanged || nullChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} ${c.type} ${c.nullable ? 'NULL' : 'NOT NULL'};`)
      if (defChanged) {
        const obj = `${table.schema ? table.schema + '.' : ''}${table.name}`.replace(/'/g, "''")
        out.push(`DECLARE @df sysname = (SELECT name FROM sys.default_constraints WHERE parent_object_id = OBJECT_ID('${obj}') AND parent_column_id = COLUMNPROPERTY(OBJECT_ID('${obj}'), '${c.name.replace(/'/g, "''")}', 'ColumnId'))\nIF @df IS NOT NULL EXEC('ALTER TABLE ${tname.replace(/'/g, "''")} DROP CONSTRAINT [' + @df + ']');`)
        if (hasDef) out.push(`ALTER TABLE ${tname} ADD DEFAULT ${c.default} FOR ${col};`)
      }
      break
    }
    case 'oracle': {
      const parts: string[] = []
      if (typeChanged) parts.push(c.type)
      if (defChanged) parts.push(`DEFAULT ${hasDef ? c.default : 'NULL'}`)
      if (nullChanged) parts.push(c.nullable ? 'NULL' : 'NOT NULL')
      out.push(`ALTER TABLE ${tname} MODIFY (${col} ${parts.join(' ')});`)
      break
    }
    case 'firebird':
      if (typeChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} TYPE ${c.type};`)
      if (nullChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} ${c.nullable ? 'DROP' : 'SET'} NOT NULL;`)
      if (defChanged) out.push(`ALTER TABLE ${tname} ALTER COLUMN ${col} ${hasDef ? `SET DEFAULT ${c.default}` : 'DROP DEFAULT'};`)
      break
    case 'clickhouse':
      out.push(`ALTER TABLE ${tname} MODIFY COLUMN ${columnDef(dialect, c)};`)
      break
  }
  if (typeChanged) warnings.push(t('Coluna {name}: mudar o tipo pode falhar ou perder dados se os valores atuais não couberem em {type}.', { name: c.name, type: c.type }))
  return out
}

// SQLite's documented way to change a table: build the new one, copy the
// rows, drop the old, rename. Indexes are recreated; triggers on the old
// table are dropped with it.
function sqliteRebuild(before: DdlTable, after: DdlTable): AlterResult {
  const q = (id: string) => quoteId('sqlite', id)
  const tmp = `${after.name}__graphite_new`
  const create = createTable('sqlite', { ...after, name: tmp, indexes: [] })[0]
  const pairs = after.columns.filter((c) => c.orig && before.columns.some((b) => b.name === c.orig))
  const statements = [
    'PRAGMA foreign_keys = OFF;',
    'BEGIN;',
    create,
    `INSERT INTO ${q(tmp)} (${pairs.map((c) => q(c.name)).join(', ')})\n  SELECT ${pairs.map((c) => q(c.orig!)).join(', ')} FROM ${q(before.name)};`,
    `DROP TABLE ${q(before.name)};`,
    `ALTER TABLE ${q(tmp)} RENAME TO ${q(after.name)};`,
    ...(after.indexes || []).filter((i) => !i.primary && !/^sqlite_autoindex/.test(i.name)).map((ix) => createIndex('sqlite', { name: after.name }, ix)),
    'PRAGMA foreign_key_check;',
    'COMMIT;',
    'PRAGMA foreign_keys = ON;',
  ]
  return {
    statements,
    warnings: [t('O SQLite não altera colunas no lugar: a tabela será recriada e os dados copiados. Triggers da tabela precisam ser recriados.')],
    recreate: true,
  }
}

export function dropTable(dialect: Dialect, tbl: TableRef): string {
  return `DROP TABLE ${qualify(dialect, tbl.name, tbl.schema)};`
}
