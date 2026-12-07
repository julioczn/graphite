// Server administration: sessions, locks, killing a session, users and their
// grants, and a few health numbers. Runs on its own connection (see
// utility.cjs `adminDriver`), so a long query in the editor doesn't hold the
// monitor back and can be cancelled from it.
//
// Every reader answers a grid ({ fields, rows }) so the window shows them all
// the same way; `pid` names the column that identifies a session for kill().
import { rowsOf } from './sql.cts'
import { t } from '../../shared/i18n.mts'
import type { Driver, Row, RowsResult } from '../drivers/types.cts'

export interface Grid {
  fields: string[]
  rows: Row[]
}

export interface Metric {
  label: string
  value: string
  hint: string | undefined
}

export interface StatsSection extends Grid {
  title: string
  hint?: string
}

const grid = (r: Partial<RowsResult>): Grid => ({ fields: r.fields || [], rows: r.rows || [] })

// What the engine offers, so the window shows only the tabs that work.
function features(d: Driver) {
  const f = d.dialect
  const ok = (...xs: string[]) => xs.includes(f)
  return {
    sessions: ok('postgres', 'mysql', 'mssql', 'oracle', 'clickhouse'),
    locks: ok('postgres', 'mysql', 'mssql', 'oracle'),
    kill: ok('postgres', 'mysql', 'mssql', 'oracle', 'clickhouse'),
    cancel: ok('postgres', 'mysql', 'oracle', 'clickhouse'),
    users: ok('postgres', 'mysql', 'mssql', 'oracle', 'clickhouse', 'firebird'),
    stats: ok('postgres', 'mysql', 'mssql', 'oracle', 'sqlite', 'duckdb', 'clickhouse'),
  }
}

// --- sessions -----------------------------------------------------------------------
// self: this app's own session id on the editor connection (utility.cjs selfPid).
async function sessions(d: Driver, { self }: { self?: number | null } = {}): Promise<Grid & { pid: string, self: number | null | undefined }> {
  switch (d.dialect) {
    case 'postgres': {
      const r = await d.execute(
        `select pid, usename as "user", datname as database, application_name as app, client_addr::text as client,
                state, concat_ws(': ', wait_event_type, wait_event) as wait,
                to_char(now() - coalesce(query_start, backend_start), 'HH24:MI:SS') as duration,
                nullif(array_to_string(pg_blocking_pids(pid), ', '), '') as blocked_by,
                to_char(backend_start, 'YYYY-MM-DD HH24:MI:SS') as connected, query
         from pg_stat_activity
         where pid <> pg_backend_pid() and coalesce(backend_type, 'client backend') = 'client backend'
         order by state = 'active' desc, query_start nulls last`)
      return { ...grid(r), pid: 'pid', self }
    }
    case 'mysql': {
      const r = await d.execute(
        `select id, user, host, db, command, time as seconds, state, info as query
         from information_schema.processlist where id <> connection_id() order by command = 'Sleep', time desc`)
      return { ...grid(r), pid: 'id', self }
    }
    case 'mssql': {
      const r = await d.execute(
        `select s.session_id, s.login_name, db_name(s.database_id) as database_name, s.host_name, s.program_name,
                s.status, r.command, r.wait_type, nullif(r.blocking_session_id, 0) as blocked_by,
                r.total_elapsed_time / 1000 as seconds, convert(varchar(19), s.login_time, 120) as login_time,
                t.text as query
         from sys.dm_exec_sessions s
         left join sys.dm_exec_requests r on r.session_id = s.session_id
         outer apply sys.dm_exec_sql_text(r.sql_handle) t
         where s.is_user_process = 1 and s.session_id <> @@spid
         order by case when r.session_id is null then 1 else 0 end, r.total_elapsed_time desc`)
      return { ...grid(r), pid: 'session_id', self }
    }
    case 'oracle': {
      const r = await d.execute(
        `select s.sid || ',' || s.serial# as sid, s.username, s.status, s.machine, s.program, s.event,
                s.blocking_session as blocked_by, s.last_call_et as seconds, q.sql_text as query
         from v$session s left join v$sql q on q.sql_id = s.sql_id and q.child_number = s.sql_child_number
         where s.type = 'USER' and s.sid <> sys_context('USERENV', 'SID')
         order by s.status, s.last_call_et desc`)
      return { ...grid(r), pid: 'SID', self }
    }
    case 'clickhouse': {
      const r = await d.execute(
        `select query_id, user, address, round(elapsed, 1) as seconds, read_rows, formatReadableSize(memory_usage) as memory, query
         from system.processes where query_id <> queryID() order by elapsed desc`)
      return { ...grid(r), pid: 'query_id', self }
    }
  }
  throw new Error(t('Não disponível neste banco'))
}

// --- locks --------------------------------------------------------------------------
async function locks(d: Driver): Promise<Grid> {
  switch (d.dialect) {
    case 'postgres':
      return grid(await d.execute(
        `select l.pid, a.usename as "user", l.locktype, l.mode, l.granted,
                coalesce(n.nspname || '.' || c.relname, l.transactionid::text, l.virtualxid) as target,
                nullif(array_to_string(pg_blocking_pids(l.pid), ', '), '') as blocked_by,
                to_char(now() - a.query_start, 'HH24:MI:SS') as duration, a.query
         from pg_locks l
         join pg_stat_activity a on a.pid = l.pid
         left join pg_class c on c.oid = l.relation
         left join pg_namespace n on n.oid = c.relnamespace
         where l.pid <> pg_backend_pid() and (n.nspname is null or n.nspname not in ('pg_catalog', 'information_schema'))
         order by l.granted, l.pid
         limit 1000`))
    case 'mysql': {
      // MySQL 8: performance_schema; MariaDB: information_schema.innodb_lock_waits.
      try {
        return grid(await d.execute(
          `select t.processlist_id as id, l.object_schema as db, l.object_name as tbl, l.index_name, l.lock_type,
                  l.lock_mode, l.lock_status, l.lock_data,
                  (select group_concat(b.processlist_id) from performance_schema.data_lock_waits w
                     join performance_schema.threads b on b.thread_id = w.blocking_thread_id
                    where w.requesting_engine_lock_id = l.engine_lock_id) as blocked_by
           from performance_schema.data_locks l
           join performance_schema.threads t on t.thread_id = l.thread_id
           order by l.lock_status desc limit 1000`))
      } catch {
        return grid(await d.execute(
          `select r.trx_mysql_thread_id as waiting_id, r.trx_query as waiting_query,
                  b.trx_mysql_thread_id as blocking_id, b.trx_query as blocking_query, w.requested_lock_id, w.blocking_lock_id
           from information_schema.innodb_lock_waits w
           join information_schema.innodb_trx r on r.trx_id = w.requesting_trx_id
           join information_schema.innodb_trx b on b.trx_id = w.blocking_trx_id`))
      }
    }
    case 'mssql':
      return grid(await d.execute(
        `select l.request_session_id as session_id, db_name(l.resource_database_id) as database_name, l.resource_type,
                case when l.resource_type = 'OBJECT' then object_name(l.resource_associated_entity_id, l.resource_database_id) end as object_name,
                l.request_mode, l.request_status, nullif(r.blocking_session_id, 0) as blocked_by
         from sys.dm_tran_locks l
         left join sys.dm_exec_requests r on r.session_id = l.request_session_id
         where l.request_session_id <> @@spid and l.resource_type <> 'DATABASE'
         order by l.request_status desc, l.request_session_id`))
    case 'oracle':
      return grid(await d.execute(
        `select s.sid || ',' || s.serial# as sid, s.username, o.owner || '.' || o.object_name as object_name,
                decode(lo.locked_mode, 0, 'none', 1, 'null', 2, 'row share', 3, 'row exclusive', 4, 'share', 5, 'share row exclusive', 6, 'exclusive') as mode_held,
                s.blocking_session as blocked_by, s.event
         from v$locked_object lo
         join all_objects o on o.object_id = lo.object_id
         join v$session s on s.sid = lo.session_id
         order by s.blocking_session nulls last`))
  }
  throw new Error(t('Não disponível neste banco'))
}

// --- kill / cancel ------------------------------------------------------------------
// mode: 'cancel' stops the running query; 'terminate' closes the session.
async function kill(d: Driver, pid: string | number, mode: 'cancel' | 'terminate' = 'cancel'): Promise<boolean> {
  const id = String(pid)
  switch (d.dialect) {
    case 'postgres': {
      const fn = mode === 'terminate' ? 'pg_terminate_backend' : 'pg_cancel_backend'
      const r = await rowsOf(d, `select ${fn}($1::int) as ok`, [Number(id)])
      if (!r[0]?.ok) throw new Error(t('O servidor não encerrou a sessão {pid} (ela já terminou ou falta permissão)', { pid: id }))
      return true
    }
    case 'mysql':
      if (!/^\d+$/.test(id)) throw new Error(t('Identificador de sessão inválido'))
      await d.execute(mode === 'terminate' ? `kill connection ${id}` : `kill query ${id}`)
      return true
    case 'mssql':
      if (!/^\d+$/.test(id)) throw new Error(t('Identificador de sessão inválido'))
      await d.execute(`kill ${id}`)
      return true
    case 'oracle': {
      if (!/^\d+,\d+$/.test(id)) throw new Error(t('Identificador de sessão inválido'))
      await d.execute(mode === 'terminate' ? `alter system kill session '${id}' immediate` : `alter system cancel sql '${id}'`)
      return true
    }
    case 'clickhouse':
      await d.execute(`kill query where query_id = '${id.replace(/'/g, "\\'")}' sync`)
      return true
  }
  throw new Error(t('Não disponível neste banco'))
}

// --- users and grants ---------------------------------------------------------------
async function users(d: Driver): Promise<Grid & { key: string }> {
  switch (d.dialect) {
    case 'postgres':
      return { ...grid(await d.execute(
        `select r.rolname as name, r.rolcanlogin as login, r.rolsuper as superuser, r.rolcreatedb as createdb,
                r.rolcreaterole as createrole, r.rolreplication as replication,
                nullif(r.rolconnlimit, -1) as conn_limit, to_char(r.rolvaliduntil, 'YYYY-MM-DD') as valid_until,
                (select string_agg(b.rolname, ', ' order by b.rolname) from pg_auth_members m join pg_roles b on b.oid = m.roleid where m.member = r.oid) as member_of
         from pg_roles r where r.rolname !~ '^pg_' order by r.rolcanlogin desc, r.rolname`)), key: 'name' }
    case 'mysql':
      return { ...grid(await d.execute(
        `select concat(quote(user), '@', quote(host)) as account, user, host, account_locked, password_expired
         from mysql.user order by user, host`)), key: 'account' }
    case 'mssql':
      return { ...grid(await d.execute(
        `select p.name, p.type_desc as type, p.default_schema_name as default_schema, convert(varchar(19), p.create_date, 120) as created,
                (select string_agg(r.name, ', ') from sys.database_role_members m join sys.database_principals r on r.principal_id = m.role_principal_id where m.member_principal_id = p.principal_id) as member_of
         from sys.database_principals p
         where p.type in ('S', 'U', 'G', 'E', 'X', 'R') and p.name not in ('sys', 'INFORMATION_SCHEMA', 'guest') and p.name not like '##%'
         order by case when p.type = 'R' then 1 else 0 end, p.name`)), key: 'name' }
    case 'oracle':
      return { ...grid(await d.execute(
        `select username as name, to_char(created, 'YYYY-MM-DD') as created, common, oracle_maintained from all_users
         where oracle_maintained = 'N' order by username`).catch(() => d.execute('select username as name, created from all_users order by username'))), key: 'NAME' }
    case 'clickhouse':
      return { ...grid(await d.execute(`select name, storage, auth_type, host_ip, default_roles_list from system.users order by name`)), key: 'name' }
    case 'firebird':
      return { ...grid(await d.execute(`select trim(sec$user_name) as name, sec$active as active, sec$admin as admin, trim(sec$plugin) as plugin from sec$users order by 1`)), key: 'NAME' }
  }
  throw new Error(t('Não disponível neste banco'))
}

async function grants(d: Driver, user: string): Promise<Grid> {
  switch (d.dialect) {
    case 'postgres':
      return grid(await d.execute(
        `select table_schema as schema, table_name as object, string_agg(privilege_type, ', ' order by privilege_type) as privileges,
                bool_or(is_grantable = 'YES') as grantable
         from information_schema.role_table_grants
         where grantee = $1 and table_schema not in ('pg_catalog', 'information_schema')
         group by table_schema, table_name order by 1, 2`, [user]))
    case 'mysql': {
      // account = 'user'@'host' as listed by users(); quote() escapes it.
      if (!/^'(?:[^'\\]|\\.|'')*'@'(?:[^'\\]|\\.|'')*'$/.test(user)) throw new Error(t('Conta inválida'))
      const r = await d.execute(`show grants for ${user}`)
      return { fields: [t('Permissão')], rows: r.rows.map((x: Row) => [x[0]]) }
    }
    case 'mssql':
      return grid(await d.execute(
        `select perm.state_desc as state, perm.permission_name as permission, perm.class_desc as class,
                coalesce(schema_name(o.schema_id) + '.' + o.name, schema_name(perm.major_id), db_name()) as object
         from sys.database_permissions perm
         join sys.database_principals p on p.principal_id = perm.grantee_principal_id
         left join sys.objects o on perm.class = 1 and o.object_id = perm.major_id
         where p.name = @p1 order by 4, 2`, [user]))
    case 'oracle':
      return grid(await d.execute(
        `select owner || '.' || table_name as object, privilege, grantable, 'object' as kind from all_tab_privs where grantee = :1
         union all
         select null, granted_role, admin_option, 'role' from user_role_privs where username = :1
         order by 4, 1, 2`, [user]))
    case 'clickhouse':
      return grid(await d.execute(`select access_type, database, table, column, is_partial_revoke from system.grants where user_name = '${String(user).replace(/[\\']/g, '\\$&')}'`))
    case 'firebird':
      return grid(await d.execute(
        `select trim(rdb$relation_name) as object, trim(rdb$privilege) as privilege, rdb$grant_option as grantable
         from rdb$user_privileges where trim(rdb$user) = ? order by 1, 2`, [String(user).toUpperCase()]))
  }
  throw new Error(t('Não disponível neste banco'))
}

// --- server health ------------------------------------------------------------------
// n: a byte count as the server answers it (number, numeric text, bigint…).
const fmtBytes = (n: any) => {
  n = Number(n) || 0
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`
}
const pct = (a: unknown, b: unknown) => (Number(b) > 0 ? `${((Number(a) / Number(b)) * 100).toFixed(1)}%` : '—')
const metric = (label: string, value: unknown, hint?: string): Metric => ({ label, value: value == null ? '—' : String(value), hint })

async function stats(d: Driver): Promise<{ metrics: Metric[], sections: StatsSection[] }> {
  const sections: StatsSection[] = [] // [{ title, fields, rows }]
  const metrics: Metric[] = []
  switch (d.dialect) {
    case 'postgres': {
      const [m] = await rowsOf(d,
        `select pg_database_size(current_database()) as size,
                to_char(now() - pg_postmaster_start_time(), 'FMDD"d" HH24"h" MI"m"') as uptime,
                (select count(*) from pg_stat_activity where coalesce(backend_type, 'client backend') = 'client backend') as conns,
                (select count(*) from pg_stat_activity where state = 'active' and pid <> pg_backend_pid()) as active,
                current_setting('max_connections') as max_conns,
                blks_hit, blks_read, xact_commit, xact_rollback, deadlocks, temp_bytes
         from pg_stat_database where datname = current_database()`)
      metrics.push(
        metric(t('Tamanho do banco'), fmtBytes(m.size)),
        metric(t('No ar há'), m.uptime),
        metric(t('Conexões'), `${m.conns} / ${m.max_conns}`, t('{n} ativa agora|{n} ativas agora', { n: Number(m.active) })),
        metric(t('Acerto de cache'), pct(m.blks_hit, Number(m.blks_hit) + Number(m.blks_read)), t('Abaixo de 99% vale olhar shared_buffers')),
        metric(t('Commits / rollbacks'), `${m.xact_commit} / ${m.xact_rollback}`),
        metric(t('Deadlocks'), m.deadlocks),
        metric(t('Arquivos temporários'), fmtBytes(m.temp_bytes), t('Ordenações e hashes que não couberam em work_mem')),
      )
      sections.push({ title: t('Maiores tabelas'), ...grid(await d.execute(
        `select n.nspname as schema, c.relname as "table", pg_size_pretty(pg_total_relation_size(c.oid)) as total,
                pg_size_pretty(pg_relation_size(c.oid)) as data, pg_size_pretty(pg_indexes_size(c.oid)) as indexes,
                greatest(c.reltuples, 0)::bigint as est_rows, s.n_dead_tup as dead_rows,
                to_char(greatest(s.last_autovacuum, s.last_vacuum), 'YYYY-MM-DD HH24:MI') as last_vacuum
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         left join pg_stat_user_tables s on s.relid = c.oid
         where c.relkind in ('r', 'm', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_toast'
         order by pg_total_relation_size(c.oid) desc limit 20`)) })
      sections.push({ title: t('Índices nunca usados'), hint: t('Desde o último reset das estatísticas; cada um custa espaço e escrita'), ...grid(await d.execute(
        `select s.schemaname as schema, s.relname as "table", s.indexrelname as index, pg_size_pretty(pg_relation_size(s.indexrelid)) as size
         from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid
         where s.idx_scan = 0 and not i.indisunique and not i.indisprimary
         order by pg_relation_size(s.indexrelid) desc limit 20`).catch(() => ({}))) })
      sections.push({ title: t('Consultas mais lentas'), hint: 'pg_stat_statements', ...grid(await d.execute(
        `select calls, round(total_exec_time::numeric, 1) as total_ms, round(mean_exec_time::numeric, 2) as mean_ms, rows, left(query, 300) as query
         from pg_stat_statements order by total_exec_time desc limit 15`).catch(() => ({}))) })
      break
    }
    case 'mysql': {
      const status = Object.fromEntries((await d.execute(
        `show global status where Variable_name in ('Uptime', 'Threads_connected', 'Threads_running', 'Questions', 'Slow_queries',
          'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_reads', 'Aborted_connects', 'Innodb_row_lock_waits', 'Created_tmp_disk_tables')`)).rows.map((r: Row) => [r[0], r[1]]))
      const vars = Object.fromEntries((await d.execute(`show global variables where Variable_name in ('max_connections', 'innodb_buffer_pool_size', 'long_query_time')`)).rows.map((r: Row) => [r[0], r[1]]))
      const [size] = await rowsOf(d, 'select sum(data_length + index_length) as size from information_schema.tables where table_schema = database()')
      const up = Number(status.Uptime || 0)
      metrics.push(
        metric(t('Tamanho do banco'), fmtBytes(size?.size)),
        metric(t('No ar há'), `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h ${Math.floor((up % 3600) / 60)}m`),
        metric(t('Conexões'), `${status.Threads_connected ?? '—'} / ${vars.max_connections ?? '—'}`, t('{n} ativa agora|{n} ativas agora', { n: Number(status.Threads_running || 0) })),
        metric(t('Acerto de cache'), status.Innodb_buffer_pool_read_requests ? pct(Number(status.Innodb_buffer_pool_read_requests) - Number(status.Innodb_buffer_pool_reads), status.Innodb_buffer_pool_read_requests) : '—', `buffer pool ${fmtBytes(vars.innodb_buffer_pool_size)}`),
        metric(t('Consultas'), status.Questions, up ? t('{n} por segundo', { n: (Number(status.Questions) / up).toFixed(1) }) : ''),
        metric(t('Consultas lentas'), status.Slow_queries, `long_query_time = ${vars.long_query_time ?? '—'}s`),
        metric(t('Esperas por lock de linha'), status.Innodb_row_lock_waits),
        metric(t('Tabelas temporárias em disco'), status.Created_tmp_disk_tables),
      )
      sections.push({ title: t('Maiores tabelas'), ...grid(await d.execute(
        `select table_name as \`table\`, engine, table_rows as est_rows,
                round((data_length) / 1048576, 2) as data_mb, round(index_length / 1048576, 2) as index_mb, round(data_free / 1048576, 2) as free_mb
         from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE'
         order by data_length + index_length desc limit 20`)) })
      sections.push({ title: t('Consultas mais lentas'), hint: 'performance_schema', ...grid(await d.execute(
        `select count_star as calls, round(sum_timer_wait / 1e9, 1) as total_ms, round(avg_timer_wait / 1e9, 2) as mean_ms,
                sum_rows_examined as rows_examined, left(digest_text, 300) as query
         from performance_schema.events_statements_summary_by_digest
         where schema_name = database() order by sum_timer_wait desc limit 15`).catch(() => ({}))) })
      break
    }
    case 'mssql': {
      const [m] = await rowsOf(d,
        `select (select sum(cast(size as bigint)) * 8192 from sys.database_files) as size,
                (select convert(varchar(19), sqlserver_start_time, 120) from sys.dm_os_sys_info) as started,
                (select count(*) from sys.dm_exec_sessions where is_user_process = 1) as conns,
                (select count(*) from sys.dm_exec_requests where session_id <> @@spid and session_id > 50) as active,
                (select count(*) from sys.dm_exec_requests where blocking_session_id <> 0) as blocked`).catch(async () =>
        rowsOf(d, `select (select sum(cast(size as bigint)) * 8192 from sys.database_files) as size`))
      metrics.push(
        metric(t('Tamanho do banco'), fmtBytes(m.size)),
        metric(t('No ar desde'), m.started),
        metric(t('Conexões'), m.conns, m.active != null ? t('{n} ativa agora|{n} ativas agora', { n: Number(m.active) }) : ''),
        metric(t('Sessões bloqueadas'), m.blocked),
      )
      sections.push({ title: t('Maiores tabelas'), ...grid(await d.execute(
        `select top 20 schema_name(t.schema_id) as [schema], t.name as [table], sum(case when p.index_id < 2 then p.row_count else 0 end) as [rows],
                cast(sum(p.reserved_page_count) * 8.0 / 1024 as decimal(12, 2)) as reserved_mb
         from sys.dm_db_partition_stats p join sys.tables t on t.object_id = p.object_id
         group by t.schema_id, t.name order by sum(p.reserved_page_count) desc`).catch(() => ({}))) })
      sections.push({ title: t('Consultas mais lentas'), hint: 'sys.dm_exec_query_stats', ...grid(await d.execute(
        `select top 15 qs.execution_count as calls, qs.total_elapsed_time / 1000 as total_ms,
                qs.total_elapsed_time / qs.execution_count / 1000.0 as mean_ms, qs.total_logical_reads as logical_reads,
                left(st.text, 300) as query
         from sys.dm_exec_query_stats qs cross apply sys.dm_exec_sql_text(qs.sql_handle) st
         order by qs.total_elapsed_time desc`).catch(() => ({}))) })
      break
    }
    case 'oracle': {
      const [m] = await rowsOf(d, `select (select sum(bytes) from user_segments) as size, (select count(*) from user_tables) as tables from dual`)
      metrics.push(metric(t('Tamanho do schema'), fmtBytes(m.size)), metric(t('Tabelas'), m.tables))
      const inst = await rowsOf(d, `select to_char(startup_time, 'YYYY-MM-DD HH24:MI') as started, (select count(*) from v$session where type = 'USER') as conns from v$instance`).catch(() => null)
      if (inst?.[0]) metrics.push(metric(t('No ar desde'), inst[0].started), metric(t('Conexões'), inst[0].conns))
      sections.push({ title: t('Maiores segmentos'), ...grid(await d.execute(
        `select segment_name, segment_type, round(sum(bytes) / 1048576, 2) as mb from user_segments
         group by segment_name, segment_type order by sum(bytes) desc fetch first 20 rows only`)) })
      break
    }
    case 'sqlite': {
      const one = async (p: string) => (await d.execute(`pragma ${p}`).catch(() => ({ rows: [[null]] }))).rows[0]?.[0]
      const [pages, size, free, journal, enc] = [await one('page_count'), await one('page_size'), await one('freelist_count'), await one('journal_mode'), await one('encoding')]
      metrics.push(
        metric(t('Tamanho do banco'), fmtBytes(Number(pages) * Number(size))),
        metric(t('Espaço livre'), fmtBytes(Number(free) * Number(size)), t('VACUUM devolve este espaço ao disco')),
        metric(t('Modo do journal'), journal),
        metric(t('Codificação'), enc),
      )
      const r = await d.execute(`select name as tbl, sum(pgsize) as bytes from dbstat group by name order by 2 desc limit 20`).catch(() => null)
      if (r?.rows) sections.push({ title: t('Maiores tabelas'), fields: [t('Tabela'), t('Tamanho')], rows: r.rows.map((x: Row) => [x[0], fmtBytes(x[1])]) })
      break
    }
    case 'duckdb': {
      const r = await rowsOf(d, 'pragma database_size').catch(() => [])
      if (r[0]) metrics.push(metric(t('Tamanho do banco'), r[0].database_size), metric(t('Memória em uso'), r[0].memory_usage), metric(t('Limite de memória'), r[0].memory_limit))
      sections.push({ title: t('Maiores tabelas'), ...grid(await d.execute(
        `select schema_name as schema, table_name as "table", estimated_size as est_rows, column_count as columns
         from duckdb_tables() where database_name = current_database() order by estimated_size desc limit 20`)) })
      break
    }
    case 'clickhouse': {
      const [m] = await rowsOf(d,
        `select uptime() as up, (select count() from system.processes) as running,
                (select sum(bytes_on_disk) from system.parts where active and database = currentDatabase()) as size`)
      const up = Number(m.up)
      metrics.push(
        metric(t('Tamanho do banco'), fmtBytes(m.size)),
        metric(t('No ar há'), `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h`),
        metric(t('Consultas em execução'), m.running),
      )
      sections.push({ title: t('Maiores tabelas'), ...grid(await d.execute(
        `select table, sum(rows) as rows, formatReadableSize(sum(bytes_on_disk)) as on_disk,
                round(sum(data_uncompressed_bytes) / greatest(sum(data_compressed_bytes), 1), 1) as ratio
         from system.parts where active and database = currentDatabase() group by table order by sum(bytes_on_disk) desc limit 20`)) })
      break
    }
    default:
      throw new Error(t('Não disponível neste banco'))
  }
  return { metrics, sections: sections.filter((s) => s.fields?.length) }
}

export { features, sessions, locks, kill, users, grants, stats }
