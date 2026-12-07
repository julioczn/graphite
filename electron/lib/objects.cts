// Database objects beyond tables and views: functions, procedures, triggers,
// sequences, materialized views, types, events and packages. One reader per
// SQL family, all through driver.execute, so the drivers stay untouched.
//
// list(d, schema)            -> [{ kind, name, schema, table?, detail?, args? }]
// source(d, obj)             -> DDL / code of one object (as the server prints it)
// usages(d, schema, name)    -> objects whose code mentions `name`
//
// kind: 'function' | 'procedure' | 'trigger' | 'sequence' | 'matview' | 'type'
//     | 'event' | 'package' | 'macro' | 'view'
import { rowsOf } from './sql.cts'
import { t } from '../../shared/i18n.mts'
import type { Driver } from '../drivers/types.cts'

/** A database object as the sidebar lists it. */
export interface DbObject {
  kind: string
  name: string
  schema?: string | null
  table?: string
  detail?: string
  args?: string
}

/** An object whose code may mention a name, before the whole-word check. */
interface UsageRow {
  kind: string
  name: string
  schema?: string | null
  table?: string
  code?: unknown
  exact?: boolean
  tbl?: string
  [key: string]: any
}

/** An object that uses a name, with the first line that mentions it. */
export interface Usage {
  kind: string
  name: string
  schema?: string | null
  table?: string
  line: string
  [key: string]: any
}

interface Reader {
  list(d: Driver, schema?: string | null): Promise<DbObject[]>
  source(d: Driver, o: DbObject): Promise<string>
  usages(d: Driver, schema: string | null | undefined, name: string): Promise<UsageRow[]>
}

const KINDS = ['matview', 'function', 'procedure', 'macro', 'package', 'trigger', 'sequence', 'type', 'event']

// Families that have a reader; the rest answer an empty list.
const supported = (d: Driver): boolean => ['postgres', 'mysql', 'sqlite', 'mssql', 'oracle', 'duckdb', 'firebird'].includes(d.dialect)

const lit = (s: unknown): string => `'${String(s).replace(/'/g, "''")}'`

// --- PostgreSQL family --------------------------------------------------------------
const pg: Reader = {
  async list(d, schema) {
    const out: DbObject[] = []
    // Objects that belong to an extension (pgcrypto, postgis…) are not the user's.
    const notExt = (oid: string) => `not exists (select 1 from pg_depend dep where dep.objid = ${oid} and dep.deptype = 'e')`
    const fns = await rowsOf(d,
      `select p.proname as name, pg_get_function_identity_arguments(p.oid) as args,
              case p.prokind when 'p' then 'procedure' else 'function' end as kind,
              pg_get_function_result(p.oid) as result, l.lanname as lang
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
       where n.nspname = $1 and p.prokind in ('f', 'p') and ${notExt('p.oid')}
       order by p.proname, 2`, [schema]).catch(() => [])
    for (const f of fns) out.push({ kind: f.kind, name: f.name, schema, args: f.args, detail: [f.result && `→ ${f.result}`, f.lang].filter(Boolean).join(' · ') })
    const trg = await rowsOf(d,
      `select t.tgname as name, c.relname as "table",
              case when t.tgtype & 2 = 2 then 'BEFORE' when t.tgtype & 64 = 64 then 'INSTEAD OF' else 'AFTER' end as timing,
              concat_ws(' OR ', case when t.tgtype & 4 = 4 then 'INSERT' end, case when t.tgtype & 8 = 8 then 'DELETE' end,
                        case when t.tgtype & 16 = 16 then 'UPDATE' end, case when t.tgtype & 32 = 32 then 'TRUNCATE' end) as events
       from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and not t.tgisinternal order by c.relname, t.tgname`, [schema]).catch(() => [])
    for (const x of trg) out.push({ kind: 'trigger', name: x.name, schema, table: x.table, detail: `${x.timing} ${x.events} · ${x.table}` })
    const rels = await rowsOf(d,
      `select c.relname as name, case c.relkind when 'S' then 'sequence' else 'matview' end as kind
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relkind in ('S', 'm') and ${notExt('c.oid')}
       order by c.relname`, [schema]).catch(() => [])
    for (const r of rels) out.push({ kind: r.kind, name: r.name, schema })
    const types = await rowsOf(d,
      `select t.typname as name, case t.typtype when 'e' then 'enum' when 'd' then 'domain' when 'r' then 'range' else 'composite' end as detail
       from pg_type t join pg_namespace n on n.oid = t.typnamespace
       left join pg_class c on c.oid = t.typrelid
       where n.nspname = $1 and (t.typtype in ('e', 'd', 'r') or (t.typtype = 'c' and c.relkind = 'c'))
         and ${notExt('t.oid')}
       order by t.typname`, [schema]).catch(() => [])
    for (const x of types) out.push({ kind: 'type', name: x.name, schema, detail: x.detail })
    return out
  },

  async source(d, o) {
    const one = async (sql: string, params: unknown[]) => (await rowsOf(d, sql, params))[0]
    const q = (s: string | null | undefined) => d.qualified(o.name, s)
    switch (o.kind) {
      case 'function':
      case 'procedure': {
        const r = await one(
          `select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = $1 and p.proname = $2 and pg_get_function_identity_arguments(p.oid) = $3`,
          [o.schema, o.name, o.args ?? ''])
        return r?.def ? r.def.trimEnd() + ';' : ''
      }
      case 'trigger': {
        const r = await one(
          `select pg_get_triggerdef(t.oid, true) as def, pg_get_functiondef(t.tgfoid) as fn
           from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = $1 and t.tgname = $2 and c.relname = $3`, [o.schema, o.name, o.table])
        if (!r) return ''
        return `${r.def};\n\n-- ${t('Função do trigger')}\n${(r.fn || '').trimEnd()};`
      }
      case 'sequence': {
        const r = await one(
          `select data_type::text as type, start_value, min_value, max_value, increment_by, cycle, cache_size, last_value
           from pg_sequences where schemaname = $1 and sequencename = $2`, [o.schema, o.name]).catch(() => null)
        if (!r) return `CREATE SEQUENCE ${q(o.schema)};`
        return `CREATE SEQUENCE ${q(o.schema)}\n  AS ${r.type}\n  INCREMENT BY ${r.increment_by}\n  MINVALUE ${r.min_value}\n  MAXVALUE ${r.max_value}\n  START WITH ${r.start_value}\n  CACHE ${r.cache_size}${r.cycle ? '\n  CYCLE' : ''};` +
          (r.last_value != null ? `\n\n-- ${t('Valor atual: {value}', { value: r.last_value })}\n-- SELECT setval('${o.schema}.${o.name}', ${r.last_value});` : '')
      }
      case 'matview':
      case 'view': {
        const r = await one(
          `select pg_get_viewdef(c.oid, true) as def from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = $1 and c.relname = $2`, [o.schema, o.name])
        if (!r) return ''
        return o.kind === 'view'
          ? `CREATE OR REPLACE VIEW ${q(o.schema)} AS\n${r.def.trimEnd().replace(/;$/, '')};`
          : `CREATE MATERIALIZED VIEW ${q(o.schema)} AS\n${r.def.trimEnd().replace(/;$/, '')};\n\n-- REFRESH MATERIALIZED VIEW ${q(o.schema)};`
      }
      case 'type': {
        const r = await one(
          `select t.oid::int as oid, t.typtype as k, format_type(t.typbasetype, t.typtypmod) as base, t.typnotnull as notnull,
                  t.typdefault as def, t.typrelid::int as rel
           from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = $1 and t.typname = $2`, [o.schema, o.name])
        if (!r) return ''
        if (r.k === 'e') {
          const labels = await rowsOf(d, 'select enumlabel as l from pg_enum where enumtypid = $1 order by enumsortorder', [r.oid])
          return `CREATE TYPE ${q(o.schema)} AS ENUM (\n  ${labels.map((x) => lit(x.l)).join(',\n  ')}\n);`
        }
        if (r.k === 'd') {
          const checks = await rowsOf(d, 'select conname as name, pg_get_constraintdef(oid) as def from pg_constraint where contypid = $1', [r.oid])
          return `CREATE DOMAIN ${q(o.schema)} AS ${r.base}${r.notnull ? ' NOT NULL' : ''}${r.def ? ' DEFAULT ' + r.def : ''}` +
            checks.map((c) => `\n  CONSTRAINT ${d.quote(c.name)} ${c.def}`).join('') + ';'
        }
        if (r.k === 'r') {
          const rg = await one('select format_type(rngsubtype, null) as sub from pg_range where rngtypid = $1', [r.oid])
          return `CREATE TYPE ${q(o.schema)} AS RANGE (SUBTYPE = ${rg?.sub});`
        }
        const attrs = await rowsOf(d,
          `select attname as name, format_type(atttypid, atttypmod) as type from pg_attribute
           where attrelid = $1 and attnum > 0 and not attisdropped order by attnum`, [r.rel])
        return `CREATE TYPE ${q(o.schema)} AS (\n  ${attrs.map((a) => `${d.quote(a.name)} ${a.type}`).join(',\n  ')}\n);`
      }
    }
    return ''
  },

  async usages(d, schema, name) {
    const like = `%${name}%`
    return rowsOf<UsageRow>(d,
      `select 'view' as kind, schemaname as schema, viewname as name, null as args, definition as code from pg_views
         where schemaname not in ('pg_catalog', 'information_schema') and definition ilike $1
       union all
       select 'matview', schemaname, matviewname, null, definition from pg_matviews where definition ilike $1
       union all
       select case p.prokind when 'p' then 'procedure' else 'function' end, n.nspname, p.proname,
              pg_get_function_identity_arguments(p.oid), p.prosrc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind in ('f', 'p') and p.prosrc ilike $1`,
      [like])
  },
}

// --- MySQL family -----------------------------------------------------------------
const my: Reader = {
  async list(d) {
    const out: DbObject[] = []
    const rt = await rowsOf(d,
      `select routine_name as name, lower(routine_type) as kind, dtd_identifier as result
       from information_schema.routines where routine_schema = database() order by routine_type, routine_name`).catch(() => [])
    for (const r of rt) out.push({ kind: r.kind, name: r.name, schema: null, detail: r.result ? `→ ${r.result}` : '' })
    const trg = await rowsOf(d,
      `select trigger_name as name, event_object_table as tbl, action_timing as timing, event_manipulation as ev
       from information_schema.triggers where trigger_schema = database() order by event_object_table, trigger_name`).catch(() => [])
    for (const x of trg) out.push({ kind: 'trigger', name: x.name, schema: null, table: x.tbl, detail: `${x.timing} ${x.ev} · ${x.tbl}` })
    const ev = await rowsOf(d,
      `select event_name as name, status, coalesce(concat('EVERY ', interval_value, ' ', interval_field), execute_at) as sched
       from information_schema.events where event_schema = database() order by event_name`).catch(() => [])
    for (const x of ev) out.push({ kind: 'event', name: x.name, schema: null, detail: `${x.sched ?? ''} · ${x.status}` })
    // MariaDB 10.3+ sequences.
    if (d.flavor === 'mariadb') {
      const seq = await rowsOf(d, `select table_name as name from information_schema.tables where table_schema = database() and table_type = 'SEQUENCE'`).catch(() => [])
      for (const x of seq) out.push({ kind: 'sequence', name: x.name, schema: null })
    }
    return out
  },

  async source(d, o) {
    const what = ({ function: 'FUNCTION', procedure: 'PROCEDURE', trigger: 'TRIGGER', event: 'EVENT', view: 'VIEW', sequence: 'SEQUENCE' } as Record<string, string>)[o.kind]
    if (!what) return ''
    const r = await d.execute(`show create ${what.toLowerCase()} ${d.qualified(o.name, o.schema)}`)
    // "Create Function", "Create View"…; triggers answer "SQL Original Statement".
    const i = r.fields?.findIndex((f: string) => /^create |original statement/i.test(f) && !/client|collation/i.test(f))
    if (r.rows?.[0] && i >= 0 && r.rows[0][i]) return `${r.rows[0][i]};`
    // Without the privileges SHOW CREATE leaves the body out: use the catalog.
    if (o.kind === 'function' || o.kind === 'procedure') {
      const x = (await rowsOf(d, 'select routine_definition as def from information_schema.routines where routine_schema = database() and routine_name = ?', [o.name]))[0]
      return x?.def || ''
    }
    return ''
  },

  async usages(d, schema, name) {
    const like = `%${name}%`
    return rowsOf<UsageRow>(d,
      `select 'view' as kind, table_schema as \`schema\`, table_name as name, view_definition as code from information_schema.views
         where table_schema = database() and view_definition like ?
       union all
       select lower(routine_type), routine_schema, routine_name, routine_definition from information_schema.routines
         where routine_schema = database() and routine_definition like ?
       union all
       select 'trigger', trigger_schema, trigger_name, action_statement from information_schema.triggers
         where trigger_schema = database() and (action_statement like ? or event_object_table = ?)`,
      [like, like, like, name])
  },
}

// --- SQLite / LibSQL ----------------------------------------------------------------
const lite: Reader = {
  async list(d) {
    const rows = await rowsOf(d, `select name, tbl_name as tbl from sqlite_master where type = 'trigger' order by tbl_name, name`)
    return rows.map((r) => ({ kind: 'trigger', name: r.name, schema: null, table: r.tbl, detail: r.tbl }))
  },
  async source(d, o) {
    const r = (await rowsOf(d, `select sql from sqlite_master where name = ?`, [o.name]))[0]
    return r?.sql ? r.sql + ';' : ''
  },
  async usages(d, schema, name) {
    const rows = await rowsOf<UsageRow>(d, `select type as kind, name, tbl_name as tbl, sql as code from sqlite_master where sql like ? and name <> ?`, [`%${name}%`, name])
    // A table that mentions the name references it with a foreign key.
    return rows.filter((r) => r.kind !== 'index').map((r) => ({ ...r, schema: null, table: r.kind === 'trigger' ? r.tbl : undefined }))
  },
}

// --- SQL Server ---------------------------------------------------------------------
const MS_KIND: Record<string, string> = { P: 'procedure', FN: 'function', IF: 'function', TF: 'function', FS: 'function', TR: 'trigger', SO: 'sequence', V: 'view' }
const ms: Reader = {
  async list(d) {
    const rows = await rowsOf(d,
      `select o.name, s.name as sch, rtrim(o.type) as type, object_name(o.parent_object_id) as parent
       from sys.objects o join sys.schemas s on s.schema_id = o.schema_id
       where o.type in ('P', 'FN', 'IF', 'TF', 'FS', 'TR', 'SO') and o.is_ms_shipped = 0
       order by o.type, s.name, o.name`)
    const types = await rowsOf(d,
      `select t.name, s.name as sch, type_name(t.system_type_id) as base, t.is_table_type as tt
       from sys.types t join sys.schemas s on s.schema_id = t.schema_id where t.is_user_defined = 1 order by t.name`).catch(() => [])
    return [
      ...rows.map((r) => ({
        kind: MS_KIND[r.type], name: r.name, schema: r.sch, table: r.parent || undefined,
        detail: r.type === 'TR' ? r.parent : r.type === 'IF' ? 'inline table' : r.type === 'TF' ? 'table' : '',
      })),
      ...types.map((x) => ({ kind: 'type', name: x.name, schema: x.sch, detail: x.tt ? 'table type' : x.base })),
    ]
  },
  async source(d, o) {
    const full = `${o.schema || 'dbo'}.${o.name}`
    if (o.kind === 'sequence') {
      const r = (await rowsOf(d,
        `select type_name(system_type_id) as type, cast(start_value as nvarchar(64)) as start, cast(increment as nvarchar(64)) as inc,
                cast(minimum_value as nvarchar(64)) as min, cast(maximum_value as nvarchar(64)) as max, is_cycling as cyc,
                cast(current_value as nvarchar(64)) as cur
         from sys.sequences where object_id = object_id(@p1)`, [full]))[0]
      if (!r) return ''
      return `CREATE SEQUENCE ${d.qualified(o.name, o.schema)}\n  AS ${r.type}\n  START WITH ${r.start}\n  INCREMENT BY ${r.inc}\n  MINVALUE ${r.min}\n  MAXVALUE ${r.max}${r.cyc ? '\n  CYCLE' : ''};\n\n-- ${t('Valor atual: {value}', { value: r.cur })}`
    }
    if (o.kind === 'type') {
      const r = (await rowsOf(d,
        `select type_name(system_type_id) as base, max_length as len, precision, scale, is_nullable as nul, is_table_type as tt
         from sys.types where name = @p1 and schema_id = schema_id(@p2)`, [o.name, o.schema || 'dbo']))[0]
      if (!r) return ''
      if (r.tt) return `-- ${t('Tipo de tabela: veja as colunas em sys.table_types')}`
      const size = /char|binary/.test(r.base) ? `(${r.len === -1 ? 'max' : /^n/.test(r.base) ? r.len / 2 : r.len})` : /decimal|numeric/.test(r.base) ? `(${r.precision}, ${r.scale})` : ''
      return `CREATE TYPE ${d.qualified(o.name, o.schema)} FROM ${r.base}${size}${r.nul ? ' NULL' : ' NOT NULL'};`
    }
    const r = (await rowsOf(d, 'select object_definition(object_id(@p1)) as def', [full]))[0]
    return r?.def ? `${r.def.trim()}\nGO` : ''
  },
  async usages(d, schema, name) {
    const rows = await rowsOf(d,
      `select o.name, s.name as sch, rtrim(o.type) as type, object_name(o.parent_object_id) as parent, m.definition as code
       from sys.sql_modules m join sys.objects o on o.object_id = m.object_id join sys.schemas s on s.schema_id = o.schema_id
       where m.definition like @p1`, [`%${name}%`])
    return rows.map((r) => ({ kind: MS_KIND[r.type] || 'view', name: r.name, schema: r.sch, table: r.parent || undefined, code: r.code }))
  },
}

// --- Oracle -------------------------------------------------------------------------
const ORA_KIND: Record<string, string> = { FUNCTION: 'function', PROCEDURE: 'procedure', PACKAGE: 'package', TRIGGER: 'trigger', SEQUENCE: 'sequence', 'MATERIALIZED VIEW': 'matview', TYPE: 'type', VIEW: 'view' }
const ORA_TYPE = Object.fromEntries(Object.entries(ORA_KIND).map(([k, v]) => [v, k]))
const ora: Reader = {
  async list(d, schema) {
    const owner = schema ?? (await d.currentSchema())
    const rows = await rowsOf(d,
      `select o.object_name as name, o.object_type as type, o.status, tr.table_name as tbl
       from all_objects o
       left join all_triggers tr on o.object_type = 'TRIGGER' and tr.owner = o.owner and tr.trigger_name = o.object_name
       where o.owner = :1 and o.object_type in ('FUNCTION', 'PROCEDURE', 'PACKAGE', 'TRIGGER', 'SEQUENCE', 'MATERIALIZED VIEW', 'TYPE')
         and o.object_name not like 'BIN$%' and o.object_name not like 'SYS\\_%' escape '\\'
       order by o.object_type, o.object_name`, [owner])
    return rows.map((r) => ({
      kind: ORA_KIND[r.type], name: r.name, schema: owner, table: r.tbl || undefined,
      detail: [r.tbl, r.status === 'INVALID' ? 'INVALID' : ''].filter(Boolean).join(' · '),
    }))
  },
  async source(d, o) {
    const owner = o.schema ?? (await d.currentSchema())
    const type = ORA_TYPE[o.kind]
    // DBMS_METADATA needs SELECT_CATALOG_ROLE for other users' objects.
    const ddl = await rowsOf(d, 'select dbms_metadata.get_ddl(:1, :2, :3) as ddl from dual', [type === 'MATERIALIZED VIEW' ? 'MATERIALIZED_VIEW' : type, o.name, owner]).catch(() => null)
    let text = ddl?.[0]?.ddl?.trim()
    if (o.kind === 'package') {
      const body = await rowsOf(d, "select dbms_metadata.get_ddl('PACKAGE_BODY', :1, :2) as ddl from dual", [o.name, owner]).catch(() => null)
      if (body?.[0]?.ddl && text && !text.includes('PACKAGE BODY')) text += '\n/\n' + body[0].ddl.trim()
    }
    if (text) return text.replace(/\s*\/?\s*$/, '') + '\n/'
    // Fallback: the stored source lines.
    const lines = await rowsOf(d, `select text from all_source where owner = :1 and name = :2 and type in (:3, :4) order by type, line`, [owner, o.name, type, `${type} BODY`])
    return lines.length ? 'CREATE OR REPLACE ' + lines.map((l) => l.text).join('').trim() + '\n/' : ''
  },
  async usages(d, schema, name) {
    const owner = schema ?? (await d.currentSchema())
    // Oracle tracks references exactly; no text search needed.
    const rows = await rowsOf(d,
      `select distinct dep.name, dep.type, dep.owner from all_dependencies dep
       where dep.referenced_owner = :1 and dep.referenced_name = :2 and dep.owner not in ('SYS', 'PUBLIC')`, [owner, String(name).toUpperCase()])
    return rows.map((r) => ({ kind: ORA_KIND[r.type.replace(/ BODY$/, '')] || 'view', name: r.name, schema: r.owner, exact: true }))
  },
}

// --- DuckDB -------------------------------------------------------------------------
const duck: Reader = {
  async list(d, schema) {
    const s = schema ?? (await d.currentSchema())
    const out: DbObject[] = []
    const macros = await rowsOf(d,
      `select function_name as name, function_type as ft, list_aggr(parameters, 'string_agg', ', ') as args
       from duckdb_functions() where database_name = current_database() and schema_name = ? and not internal
         and function_type in ('macro', 'table_macro') order by function_name`, [s]).catch(() => [])
    for (const m of macros) out.push({ kind: 'macro', name: m.name, schema: s, detail: `(${m.args ?? ''})${m.ft === 'table_macro' ? ' · table' : ''}` })
    const seqs = await rowsOf(d, `select sequence_name as name from duckdb_sequences() where database_name = current_database() and schema_name = ? order by 1`, [s]).catch(() => [])
    for (const x of seqs) out.push({ kind: 'sequence', name: x.name, schema: s })
    const types = await rowsOf(d, `select type_name as name, logical_type as detail from duckdb_types() where database_name = current_database() and schema_name = ? and not internal order by 1`, [s]).catch(() => [])
    for (const x of types) out.push({ kind: 'type', name: x.name, schema: s, detail: x.detail })
    return out
  },
  async source(d, o) {
    const s = o.schema ?? (await d.currentSchema())
    if (o.kind === 'macro') {
      const r = (await rowsOf(d, `select sql from duckdb_functions() where database_name = current_database() and schema_name = ? and function_name = ? and not internal limit 1`, [s, o.name]).catch(() => []))[0]
      if (r?.sql) return r.sql
      const m = (await rowsOf(d, `select macro_definition as def, list_aggr(parameters, 'string_agg', ', ') as args from duckdb_functions() where schema_name = ? and function_name = ? limit 1`, [s, o.name]))[0]
      return m ? `CREATE OR REPLACE MACRO ${d.qualified(o.name, s)}(${m.args ?? ''}) AS ${m.def};` : ''
    }
    if (o.kind === 'sequence') {
      const r = (await rowsOf(d, `select sql from duckdb_sequences() where database_name = current_database() and schema_name = ? and sequence_name = ?`, [s, o.name]))[0]
      return r?.sql || ''
    }
    if (o.kind === 'view') {
      const r = (await rowsOf(d, `select sql from duckdb_views() where database_name = current_database() and schema_name = ? and view_name = ?`, [s, o.name]))[0]
      return r?.sql || ''
    }
    if (o.kind === 'type') {
      const r = (await rowsOf(d, `select logical_type as lt, labels from duckdb_types() where schema_name = ? and type_name = ?`, [s, o.name]))[0]
      return r ? `CREATE TYPE ${d.qualified(o.name, s)} AS ${r.lt === 'ENUM' && r.labels ? `ENUM (${String(r.labels).replace(/^\[|\]$/g, '').split(', ').map(lit).join(', ')})` : r.lt};` : ''
    }
    return ''
  },
  async usages(d, schema, name) {
    const like = `%${name}%`
    const views = await rowsOf<UsageRow>(d, `select 'view' as kind, schema_name as schema, view_name as name, sql as code from duckdb_views() where not internal and sql ilike ?`, [like]).catch(() => [])
    const macros = await rowsOf<UsageRow>(d, `select 'macro' as kind, schema_name as schema, function_name as name, macro_definition as code from duckdb_functions() where not internal and macro_definition ilike ?`, [like]).catch(() => [])
    return [...views, ...macros]
  },
}

// --- Firebird -----------------------------------------------------------------------
const fb: Reader = {
  async list(d) {
    const out: DbObject[] = []
    const procs = await rowsOf(d, `select trim(rdb$procedure_name) as name from rdb$procedures where coalesce(rdb$system_flag, 0) = 0 and rdb$package_name is null order by 1`).catch(() => [])
    for (const x of procs) out.push({ kind: 'procedure', name: x.name, schema: null })
    const fns = await rowsOf(d, `select trim(rdb$function_name) as name from rdb$functions where coalesce(rdb$system_flag, 0) = 0 and rdb$package_name is null order by 1`).catch(() => [])
    for (const x of fns) out.push({ kind: 'function', name: x.name, schema: null })
    const trg = await rowsOf(d, `select trim(rdb$trigger_name) as name, trim(rdb$relation_name) as tbl from rdb$triggers where coalesce(rdb$system_flag, 0) = 0 order by 2, 1`).catch(() => [])
    for (const x of trg) out.push({ kind: 'trigger', name: x.name, schema: null, table: x.tbl || undefined, detail: x.tbl || '' })
    const gens = await rowsOf(d, `select trim(rdb$generator_name) as name from rdb$generators where coalesce(rdb$system_flag, 0) = 0 order by 1`).catch(() => [])
    for (const x of gens) out.push({ kind: 'sequence', name: x.name, schema: null })
    return out
  },
  async source(d, o) {
    const src = ({
      procedure: ['rdb$procedure_source', 'rdb$procedures', 'rdb$procedure_name'],
      function: ['rdb$function_source', 'rdb$functions', 'rdb$function_name'],
      trigger: ['rdb$trigger_source', 'rdb$triggers', 'rdb$trigger_name'],
    } as Record<string, string[]>)[o.kind]
    if (o.kind === 'sequence') return `CREATE SEQUENCE ${d.quote(o.name)};`
    if (!src) return ''
    const r = (await rowsOf(d, `select cast(${src[0]} as varchar(32000)) as body from ${src[1]} where trim(${src[2]}) = ?`, [o.name]))[0]
    if (!r?.body) return ''
    const head = o.kind === 'trigger' ? `CREATE OR ALTER TRIGGER ${d.quote(o.name)}` : `CREATE OR ALTER ${o.kind.toUpperCase()} ${d.quote(o.name)}`
    return `SET TERM ^ ;\n${head}\n${String(r.body).trim()}^\nSET TERM ; ^`
  },
  async usages(d, schema, name) {
    const rows = await rowsOf(d,
      `select distinct trim(rdb$dependent_name) as name, rdb$dependent_type as t from rdb$dependencies where trim(rdb$depended_on_name) = ?`, [String(name).toUpperCase()]).catch(() => [])
    const kind: Record<number, string> = { 1: 'view', 2: 'trigger', 5: 'procedure', 15: 'function' }
    return rows.map((r) => ({ kind: kind[r.t] || 'view', name: r.name, schema: null, exact: true }))
  },
}

const READERS: Record<string, Reader> = { postgres: pg, mysql: my, sqlite: lite, mssql: ms, oracle: ora, duckdb: duck, firebird: fb }

export async function list(d: Driver, schema?: string | null): Promise<DbObject[]> {
  const r = READERS[d.dialect]
  if (!r) return []
  const items = await r.list(d, schema)
  return items.filter((x) => x.kind).sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))
}

export async function source(d: Driver, obj: DbObject): Promise<string> {
  const r = READERS[d.dialect]
  if (!r) return ''
  return r.source(d, obj)
}

// Whole-word match, so `order` doesn't hit `order_items` (text search
// finds candidates; exact dependency lists come back already precise).
export function mentions(code: unknown, name: string): boolean {
  if (code == null) return false
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w$])["\`\\[]?${esc}["\`\\]]?($|[^\\w$])`, 'i').test(String(code))
}

export async function usages(d: Driver, schema: string | null | undefined, name: string): Promise<Usage[]> {
  const r = READERS[d.dialect]
  if (!r) return []
  const rows = await r.usages(d, schema, name)
  return rows
    .filter((x) => x.exact || mentions(x.code, name))
    .map(({ code, exact, tbl, ...x }) => ({ ...x, line: firstLine(code, name) }))
}

// The first line of the code that mentions the name, as a preview.
function firstLine(code: unknown, name: string): string {
  if (!code) return ''
  const line = String(code).split('\n').find((l) => mentions(l, name))
  return (line || '').trim().slice(0, 160)
}

export { supported, KINDS }
