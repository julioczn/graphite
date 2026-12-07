// Query plans as one tree shape, whatever the engine prints:
//   { root: Node, raw: string, analyzed: bool, totals: { cost?, time?, planning?, execution? } }
//   Node = { op, target?, detail: [string], cost?, rows?, actualRows?, time?, loops?, children: [Node] }
// cost: the planner's total cost for the node (engine units); time: actual ms
// for all loops (ANALYZE only). The window computes each node's own share.
//
// explain(d, sql, { analyze }) runs EXPLAIN on driver d. ANALYZE executes the
// statement: the caller wraps writes in a transaction that is rolled back.
import { rowsOf } from './sql.cts'
import { t } from '../../shared/i18n.mts'
import type { Driver, ExecResult } from '../drivers/types.cts'

export interface PlanNode {
  op: string
  target?: string
  detail: string[]
  cost?: number
  rows?: number
  actualRows?: number
  time?: number
  loops?: number
  children: PlanNode[]
}

export interface Plan {
  root: PlanNode
  raw: string
  analyzed: boolean
  totals: { cost?: number, time?: number, planning?: number, execution?: number }
}

// MySQL-family drivers set `flavor` (mariadb, tidb, starrocks…) from the server version.
type ExplainDriver = Driver & { flavor?: string }

const num = (v: unknown) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? undefined : Number(v))
const strip = (sql: string) => sql.trim().replace(/;\s*$/, '')
const node = (op: string, extra: Partial<PlanNode> = {}): PlanNode => ({ op, detail: [], children: [], ...extra })

// --- PostgreSQL: EXPLAIN (FORMAT JSON) -----------------------------------------------
const PG_DETAIL = ['Index Cond', 'Recheck Cond', 'Filter', 'Join Filter', 'Hash Cond', 'Merge Cond', 'Sort Key', 'Group Key', 'Sort Method', 'Rows Removed by Filter', 'Rows Removed by Join Filter', 'Heap Fetches', 'Workers Planned', 'Workers Launched', 'Strategy', 'Partial Mode', 'Subplan Name', 'Output']
// p: one node of PostgreSQL's JSON plan.
function pgNode(p: Record<string, any>): PlanNode {
  const target = p['Relation Name']
    ? `${p['Schema'] ? p['Schema'] + '.' : ''}${p['Relation Name']}${p['Alias'] && p['Alias'] !== p['Relation Name'] ? ' ' + p['Alias'] : ''}`
    : p['CTE Name'] || p['Function Name'] || undefined
  const op = [p['Join Type'] && p['Node Type'].includes('Join') || p['Node Type'] === 'Nested Loop' ? `${p['Node Type']} (${p['Join Type'] || ''})`.replace(' ()', '') : p['Node Type'], p['Parallel Aware'] ? '· parallel' : ''].filter(Boolean).join(' ')
  const n = node(op, {
    target: [target, p['Index Name'] && `${t('índice')} ${p['Index Name']}`].filter(Boolean).join(' · ') || undefined,
    cost: num(p['Total Cost']),
    rows: num(p['Plan Rows']),
    actualRows: num(p['Actual Rows']),
    loops: num(p['Actual Loops']),
    // Actual Total Time is per loop.
    time: p['Actual Total Time'] !== undefined ? Number(p['Actual Total Time']) * (num(p['Actual Loops']) || 1) : undefined,
  })
  for (const k of PG_DETAIL) {
    const v = p[k]
    if (v === undefined || v === null || (Array.isArray(v) && !v.length)) continue
    n.detail.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
  }
  if (p['Shared Hit Blocks'] !== undefined && (p['Shared Hit Blocks'] || p['Shared Read Blocks']))
    n.detail.push(`Buffers: hit=${p['Shared Hit Blocks']} read=${p['Shared Read Blocks']}`)
  n.children = (p.Plans || []).map(pgNode)
  return n
}

async function pgExplain(d: Driver, sql: string, analyze: boolean): Promise<Plan> {
  const opts = analyze ? 'analyze, buffers, format json' : 'format json'
  // CockroachDB and Redshift don't take FORMAT JSON: fall back to the text plan.
  let r: ExecResult
  try {
    r = await d.execute(`explain (${opts}) ${strip(sql)}`, [], { raw: true })
  } catch (e) {
    if (!/syntax|unrecognized|not supported|unimplemented|unknown/i.test(e.message)) throw e
    return textExplain(d, `explain ${analyze ? 'analyze ' : ''}${strip(sql)}`, analyze)
  }
  let doc = r.rows[0][0]
  if (typeof doc === 'string') doc = JSON.parse(doc)
  const top = doc[0]
  return {
    root: pgNode(top.Plan),
    raw: JSON.stringify(doc, null, 2),
    analyzed: !!analyze,
    totals: { cost: num(top.Plan['Total Cost']), planning: num(top['Planning Time']), execution: num(top['Execution Time']) },
  }
}

// --- indented text plans (MySQL FORMAT=TREE / EXPLAIN ANALYZE, CockroachDB,
// ClickHouse, Trino…): one node per line, depth from the indentation. -----------
const MYSQL_LINE = /^->\s*(.*?)(?:\s+\(cost=([\d.e+]+)(?:\.\.([\d.e+]+))?\s+rows=([\d.e+]+)\))?(?:\s+\(actual time=([\d.e+]+)\.\.([\d.e+]+)\s+rows=([\d.e+]+)\s+loops=(\d+)\))?\s*$/
function textTree(all: string[]): PlanNode {
  const lines = all.filter((l) => l.trim())
  // MySQL marks nodes with "->", CockroachDB with "•"; other lines are details.
  const arrow = lines.some((l) => /^\s*->/.test(l))
  const bullet = !arrow && lines.some((l) => l.includes('•'))
  const isNode = (l: string) => (arrow ? /^\s*->/.test(l) : bullet ? l.includes('•') : true)
  const depthOf = (l: string) => (arrow ? l.indexOf('->') : bullet ? l.indexOf('•') : /^\s*/.exec(l)![0].length)
  const root = node(t('Plano'))
  const stack: { depth: number, n: PlanNode }[] = [{ depth: -1, n: root }]
  for (const raw of lines) {
    if (!isNode(raw)) {
      const text = raw.replace(/^[\s│|]*/, '').trim()
      if (text) stack.at(-1)!.n.detail.push(text)
      continue
    }
    const depth = depthOf(raw)
    const text = raw.trim().replace(/^(->|[└├│─\s]*•)\s*/, '')
    const m = arrow && MYSQL_LINE.exec('-> ' + text)
    const n = m
      ? node(m[1], { cost: num(m[3] ?? m[2]), rows: num(m[4]), time: m[6] !== undefined ? Number(m[6]) * Number(m[8] || 1) : undefined, actualRows: num(m[7]), loops: num(m[8]) })
      : node(text)
    while (stack.length > 1 && stack.at(-1)!.depth >= depth) stack.pop()
    stack.at(-1)!.n.children.push(n)
    stack.push({ depth, n })
  }
  return root.children.length === 1 && !root.detail.length ? root.children[0] : root
}

async function textExplain(d: Driver, sql: string, analyze: boolean): Promise<Plan> {
  const r = await d.execute(sql, [], { raw: true })
  // One column with many lines, or one row whose cell holds the whole tree.
  const lines: string[] = (r.rows || []).flatMap((row: unknown[]) => String(row.filter((v) => v !== null).join('  ')).split('\n'))
  return { root: textTree(lines), raw: lines.join('\n'), analyzed: !!analyze, totals: {} }
}

// --- MySQL family -------------------------------------------------------------------
// MariaDB: FORMAT=JSON (no TREE); walk the query_block structure.
// v: a part of MariaDB's JSON plan.
function mariaNode(key: string, v: any): PlanNode[] {
  if (Array.isArray(v)) return v.map((x) => mariaNode(key, x)).flat()
  if (!v || typeof v !== 'object') return []
  if (key === 'table') {
    const n = node(`${v.access_type === 'ALL' ? 'Full scan' : v.access_type || 'access'}`, {
      target: [v.table_name, v.key && `${t('índice')} ${v.key}`].filter(Boolean).join(' · '),
      rows: num(v.rows ?? v.r_rows),
      actualRows: num(v.r_rows),
      time: num(v.r_total_time_ms),
      cost: num(v.cost),
    })
    if (v.attached_condition) n.detail.push(`Filter: ${v.attached_condition}`)
    if (v.filtered !== undefined) n.detail.push(`filtered: ${v.filtered}%`)
    if (v.using_index) n.detail.push('Using index')
    n.children = Object.entries(v).filter(([k]) => /materialized|subquer|query_block/.test(k)).flatMap(([k, x]) => mariaNode(k, x))
    return [n]
  }
  const label = ({ query_block: 'Query block', nested_loop: 'Nested loop', filesort: 'Sort', temporary_table: 'Temporary table', read_sorted_file: 'Read sorted', union_result: 'Union', having_condition: 'Having', duplicates_removal: 'Distinct', block_nl_join: 'Block nested loop', materialized: 'Materialize', subqueries: 'Subquery' } as Record<string, string | undefined>)[key]
  const kids = Object.entries(v).flatMap(([k, x]) => (typeof x === 'object' ? mariaNode(k, x) : []))
  if (!label) return kids
  const n = node(label, { time: num(v.r_total_time_ms), cost: num(v.cost) })
  if (v.sort_key) n.detail.push(`Sort Key: ${v.sort_key}`)
  if (typeof v.attached_condition === 'string') n.detail.push(`Filter: ${v.attached_condition}`)
  n.children = kids
  return [n]
}

// TiDB: a table whose `id` column carries the tree drawing.
async function tidbExplain(d: Driver, sql: string, analyze: boolean): Promise<Plan> {
  const r = await d.execute(`explain ${analyze ? 'analyze ' : ''}${strip(sql)}`, [], { raw: true })
  const col = (name: string) => r.fields.findIndex((f: string) => f.toLowerCase() === name)
  const [id, est, act, task, obj, info, exec] = ['id', 'estrows', 'actrows', 'task', 'access object', 'operator info', 'execution info'].map(col)
  const root = node(t('Plano'))
  const stack: { depth: number, n: PlanNode }[] = [{ depth: -1, n: root }]
  for (const row of r.rows) {
    const raw = String(row[id])
    const depth = /^[\s│├└─]*/.exec(raw)![0].length
    const n = node(raw.replace(/^[\s│├└─]*/, '').replace(/_\d+$/, ''), {
      target: obj >= 0 ? row[obj] || undefined : undefined,
      rows: num(row[est]),
      actualRows: act >= 0 ? num(row[act]) : undefined,
    })
    if (task >= 0 && row[task]) n.detail.push(`task: ${row[task]}`)
    if (info >= 0 && row[info]) n.detail.push(String(row[info]))
    if (exec >= 0 && row[exec]) {
      n.detail.push(String(row[exec]))
      const tm = /time:([\d.]+)(ms|µs|s)/.exec(row[exec])
      if (tm) n.time = Number(tm[1]) * (tm[2] === 's' ? 1000 : tm[2] === 'µs' ? 0.001 : 1)
    }
    while (stack.length > 1 && stack.at(-1)!.depth >= depth) stack.pop()
    stack.at(-1)!.n.children.push(n)
    stack.push({ depth, n })
  }
  return { root: root.children.length === 1 ? root.children[0] : root, raw: r.rows.map((x: unknown[]) => x.join('  ')).join('\n'), analyzed: !!analyze, totals: {} }
}

async function mysqlExplain(d: ExplainDriver, sql: string, analyze: boolean): Promise<Plan> {
  if (d.flavor === 'tidb') return tidbExplain(d, sql, analyze)
  if (d.flavor === 'mariadb') {
    const r = await d.execute(`${analyze ? 'analyze' : 'explain'} format=json ${strip(sql)}`, [], { raw: true })
    const doc = JSON.parse(r.rows[0][0])
    const kids = mariaNode('query_block', doc.query_block)
    return { root: kids[0] || node(t('Plano')), raw: JSON.stringify(doc, null, 2), analyzed: !!analyze, totals: { cost: num(doc.query_block?.cost) } }
  }
  // MySQL 8.0.18+: EXPLAIN ANALYZE / FORMAT=TREE print the same indented tree.
  try {
    return await textExplain(d, `explain ${analyze ? 'analyze' : 'format=tree'} ${strip(sql)}`, analyze)
  } catch (e) {
    if (analyze || !/syntax|format/i.test(e.message)) throw e
    return textExplain(d, `explain ${strip(sql)}`, false)
  }
}

// --- SQLite: EXPLAIN QUERY PLAN (id, parent, notused, detail) ---------------------------
async function sqliteExplain(d: Driver, sql: string): Promise<Plan> {
  const rows = await rowsOf(d, `explain query plan ${strip(sql)}`)
  const byId = new Map([[0, node(t('Plano'))]])
  for (const r of rows) {
    const text = String(r.detail)
    const m = /^(SCAN|SEARCH|USE TEMP B-TREE FOR|CO-ROUTINE|MATERIALIZE|COMPOUND QUERY|UNION ALL|CORRELATED SCALAR SUBQUERY|SCALAR SUBQUERY|LIST SUBQUERY)\s*(.*)$/i.exec(text)
    const n = m ? node(m[1].toUpperCase(), { target: m[2] || undefined }) : node(text)
    if (/^SCAN /i.test(text) && !/USING (COVERING )?INDEX/i.test(text)) n.detail.push(t('Varre a tabela inteira'))
    byId.set(Number(r.id), n)
    ;(byId.get(Number(r.parent)) || byId.get(0)!).children.push(n)
  }
  const root = byId.get(0)!
  return { root: root.children.length === 1 ? root.children[0] : root, raw: rows.map((r) => `${r.id}|${r.parent}|${r.detail}`).join('\n'), analyzed: false, totals: {} }
}

// --- SQL Server: SHOWPLAN_ALL / STATISTICS PROFILE (NodeId, Parent, …) -----------------
async function mssqlExplain(d: Driver, sql: string, analyze: boolean): Promise<Plan> {
  const set = analyze ? 'statistics profile' : 'showplan_all'
  await d.execute(`set ${set} on`)
  let r: ExecResult
  try {
    r = await d.execute(strip(sql), [], { raw: true })
  } finally {
    await d.execute(`set ${set} off`).catch(() => {})
  }
  const col = (name: string) => r.fields.indexOf(name)
  const [id, parent, phys, logical, arg, est, cost, rows, execs, stmt] = ['NodeId', 'Parent', 'PhysicalOp', 'LogicalOp', 'Argument', 'EstimateRows', 'TotalSubtreeCost', 'Rows', 'Executes', 'StmtText'].map(col)
  const byId = new Map([[0, node(t('Plano'))]])
  for (const row of r.rows) {
    if (!row[phys]) {
      // The statement line itself.
      byId.get(0)!.op = String(row[stmt] || '').trim().slice(0, 80) || t('Plano')
      byId.get(0)!.cost = num(row[cost])
      continue
    }
    const n = node(row[phys] === row[logical] || !row[logical] ? row[phys] : `${row[phys]} (${row[logical]})`, {
      cost: num(row[cost]), rows: num(row[est]), actualRows: rows >= 0 ? num(row[rows]) : undefined, loops: execs >= 0 ? num(row[execs]) : undefined,
    })
    const a = String(row[arg] || '')
    const obj = /OBJECT:\(([^)]+)\)/.exec(a)
    if (obj) n.target = obj[1].replace(/\[|\]/g, '')
    if (a) n.detail.push(a.length > 400 ? a.slice(0, 400) + '…' : a)
    byId.set(Number(row[id]), n)
    ;(byId.get(Number(row[parent])) || byId.get(0)!).children.push(n)
  }
  const root = byId.get(0)!
  return { root, raw: r.rows.map((x: unknown[]) => x[stmt]).join('\n'), analyzed: !!analyze, totals: { cost: root.cost } }
}

// --- Oracle: EXPLAIN PLAN into PLAN_TABLE ---------------------------------------------
async function oracleExplain(d: Driver, sql: string): Promise<Plan> {
  const id = `graphite_${Date.now() % 1e9}`
  await d.execute(`explain plan set statement_id = '${id}' for ${strip(sql)}`)
  try {
    const rows = await rowsOf(d,
      `select id, parent_id, operation, options, object_owner, object_name, cost, cardinality, bytes, access_predicates, filter_predicates
       from plan_table where statement_id = :1 order by id`, [id])
    const byId = new Map<number, PlanNode>()
    let root: PlanNode | null = null
    for (const r of rows) {
      const n = node([r.operation, r.options].filter(Boolean).join(' '), {
        target: r.object_name ? `${r.object_owner ? r.object_owner + '.' : ''}${r.object_name}` : undefined,
        cost: num(r.cost), rows: num(r.cardinality),
      })
      if (r.access_predicates) n.detail.push(`Access: ${r.access_predicates}`)
      if (r.filter_predicates) n.detail.push(`Filter: ${r.filter_predicates}`)
      if (r.bytes) n.detail.push(`Bytes: ${r.bytes}`)
      byId.set(Number(r.id), n)
      if (r.parent_id === null || r.parent_id === undefined) root = n
      else byId.get(Number(r.parent_id))?.children.push(n)
    }
    return { root: root || node(t('Plano')), raw: rows.map((r) => `${r.id} ${r.operation} ${r.options || ''} ${r.object_name || ''}`).join('\n'), analyzed: false, totals: { cost: root?.cost } }
  } finally {
    await d.execute(`delete from plan_table where statement_id = '${id}'`).catch(() => {})
  }
}

// --- DuckDB: EXPLAIN (FORMAT JSON) ------------------------------------------------------
// p: one node of DuckDB's JSON plan.
function duckNode(p: Record<string, any>): PlanNode {
  const info = p.extra_info || {}
  const n = node(p.name || p.operator_name || p.operator_type || '?', {
    rows: num(info['Estimated Cardinality'] ?? info['~Rows']),
    actualRows: num(p.operator_cardinality),
    time: p.operator_timing !== undefined ? Number(p.operator_timing) * 1000 : undefined,
  })
  if (info.Table) n.target = info.Table
  for (const [k, v] of Object.entries(info)) {
    if (['Table', 'Estimated Cardinality', '~Rows'].includes(k)) continue
    n.detail.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
  }
  n.children = (p.children || []).map(duckNode)
  return n
}

async function duckExplain(d: Driver, sql: string, analyze: boolean): Promise<Plan> {
  const r = await d.execute(`explain ${analyze ? 'analyze ' : ''}(format json) ${strip(sql)}`, [], { raw: true }).catch(() => null)
  if (!r) return textExplain(d, `explain ${analyze ? 'analyze ' : ''}${strip(sql)}`, analyze)
  const cell = r.rows.at(-1).at(-1)
  let doc = JSON.parse(cell)
  // ANALYZE wraps the tree in a profile object.
  const top = Array.isArray(doc) ? doc[0] : doc
  const tree = top.children && !top.name && !top.operator_name ? top.children[0] : top
  return { root: duckNode(tree), raw: JSON.stringify(doc, null, 2), analyzed: !!analyze, totals: { execution: top.latency !== undefined ? top.latency * 1000 : undefined } }
}

async function explain(d: ExplainDriver, sql: string, { analyze = false }: { analyze?: boolean } = {}): Promise<Plan> {
  switch (d.dialect) {
    case 'postgres':
      return d.engine === 'cockroachdb' || d.engine === 'redshift'
        ? textExplain(d, `explain ${analyze && d.engine === 'cockroachdb' ? 'analyze ' : ''}${strip(sql)}`, analyze && d.engine === 'cockroachdb')
        : pgExplain(d, sql, analyze)
    case 'mysql':
      return mysqlExplain(d, sql, analyze)
    case 'sqlite':
      return sqliteExplain(d, sql)
    case 'mssql':
      return mssqlExplain(d, sql, analyze)
    case 'oracle':
      return oracleExplain(d, sql)
    case 'duckdb':
      return duckExplain(d, sql, analyze)
    case 'clickhouse':
      return textExplain(d, `explain ${analyze ? 'pipeline' : 'plan indexes = 1'} ${strip(sql)}`, false)
    case 'trino':
      return textExplain(d, `explain ${analyze ? 'analyze ' : ''}${strip(sql)}`, analyze)
    case 'firebird':
    case 'snowflake':
    case 'bigquery':
      break
  }
  throw new Error(t('EXPLAIN não está disponível neste banco'))
}

// Engines where ANALYZE exists (it runs the statement).
const canAnalyze = (d: ExplainDriver): boolean => ['postgres', 'mysql', 'mssql', 'duckdb', 'trino'].includes(d.dialect) && d.engine !== 'redshift'
  && !(d.dialect === 'mysql' && d.flavor === 'starrocks')

export { explain, canAnalyze, textTree }
