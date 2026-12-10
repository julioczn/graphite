// Utility process: owns every database connection.
// Renderers send { id, name, args } over a MessagePort; we answer with
// "<area>/<action>" convention (conn/listTables, query/run, app/history...).
import path from "node:path";
import type { MessagePortMain } from "electron";
import * as appdb from "./lib/appdb.cts";
import { ensureDemo } from "./lib/demo.cts";
import { splitStatements, commandOf } from "./lib/sql.cts";
import type { ErFromModel, ErFromRelation } from "./lib/sql.cts";
import { Session } from "./lib/session.cts";
import { startJob, cancelJob } from "./lib/jobs.cts";
import type { Job } from "./lib/jobs.cts";
import { backup } from "./lib/dump.cts";
import { restore } from "./lib/restore.cts";
import { exportData } from "./lib/exporter.cts";
import { XlsxWriter } from "./lib/xlsx.cts";
import * as aiquery from "./lib/aiquery.cts";
import * as objects from "./lib/objects.cts";
import * as admin from "./lib/admin.cts";
import { explain, canAnalyze } from "./lib/explain.cts";
import * as importer from "./lib/importer.cts";
import { transfer } from "./lib/transfer.cts";
import * as mock from "./lib/mock.cts";
import { compareSchemas, compareData } from "./lib/compare.cts";
import * as ddl from "../shared/ddl.mts";
import * as i18n from "../shared/i18n.mts";
import type { Driver, DriverClass, DriverConfig } from "./drivers/types.cts";
i18n.setLocale(process.env.GRAPHITE_LOCALE || i18n.DEFAULT_LOCALE);
const { t } = i18n;
ddl.useTranslator(t);

import { engineOf } from "../shared/engines.mts";

// A Session plus the admin monitor's own connection (adminDriver()).
type UtilSession = Session & { admin?: Promise<Driver> | null };

// RPC: { id, name, args } in, { id, result } or { id, error } out.
interface RpcRequest {
  id: number;
  name: string;
  args?: RpcArgs;
}
interface RpcReply {
  result?: unknown;
  error?: { message: string; code?: string };
}
// Arguments as the renderer sent them (structured-cloned JSON); each handler
// destructures its own.
type RpcArgs = Record<string, any>;
interface RpcContext {
  port: MessagePortMain;
}
// args: any, so handlers with their own argument types (appdb's) fit the table.
type Handler = (args: any, ctx: RpcContext) => unknown;

/** A row of saved_queries (objects/usages). */
interface SavedQueryRow {
  id: number;
  title: string;
  sql: string;
}

/** A staged grid edit (see applyChanges). */
interface RowChange {
  kind: "update" | "delete";
  table: string;
  schema?: string | null;
  pk: Record<string, unknown>;
  column?: string;
  value?: unknown;
}

/** A foreign key in the table designer's model. */
interface DesignForeignKey {
  name: string | undefined;
  columns: string[];
  refTable: string;
  refColumns: string[];
}

/** One statement's outcome in query/run. */
type StatementResult =
  | { kind: "rows"; sql: string; command: string; fields: string[]; rows: unknown[]; rowCount: number; truncated: boolean; durationMs: number; edit: unknown }
  | { kind: "affected"; sql: string; command: string; affected: number; durationMs: number }
  | { kind: "error"; sql: string; message: string; durationMs: number };

// Driver per engine family; engine-specific quirks live inside each driver
// (driver.engine), capabilities come from shared/engines.mts (driver.caps).
// Each module sets module.exports to its class (loaded lazily, by its emitted
// .cjs name); every class is declared `implements Driver`.
const DRIVERS: Record<string, () => DriverClass> = {
  sqlite: () => require("./drivers/sqlite.cjs") as DriverClass,
  postgres: () => require("./drivers/postgres.cjs") as DriverClass,
  mysql: () => require("./drivers/mysql.cjs") as DriverClass,
  libsql: () => require("./drivers/libsql.cjs") as DriverClass,
  mssql: () => require("./drivers/mssql.cjs") as DriverClass,
  oracle: () => require("./drivers/oracle.cjs") as DriverClass,
  clickhouse: () => require("./drivers/clickhouse.cjs") as DriverClass,
  trino: () => require("./drivers/trino.cjs") as DriverClass,
  firebird: () => require("./drivers/firebird.cjs") as DriverClass,
  duckdb: () => require("./drivers/duckdb.cjs") as DriverClass,
  snowflake: () => require("./drivers/snowflake.cjs") as DriverClass,
  bigquery: () => require("./drivers/bigquery.cjs") as DriverClass,
  mongo: () => require("./drivers/mongodb.cjs") as DriverClass,
  redis: () => require("./drivers/redis.cjs") as DriverClass,
  cql: () => require("./drivers/cassandra.cjs") as DriverClass,
  partiql: () => require("./drivers/dynamodb.cjs") as DriverClass,
  surql: () => require("./drivers/surrealdb.cjs") as DriverClass,
  files: () => require("./drivers/files.cjs") as DriverClass,
};
// Rows a query result carries back to the window (the renderer picks the
// limit, see ROW_LIMITS in src/lib/store.js); the rest is only counted.
const DEFAULT_ROWS = 100;
const MAX_ROWS = 50000;
const rowLimit = (n: unknown): number => Math.min(MAX_ROWS, Math.max(1, Math.floor(Number(n)) || DEFAULT_ROWS));

const userData =
  process.env.GRAPHITE_USER_DATA || path.join(process.cwd(), ".graphite");
const db = appdb.open(userData);
import * as tunnel from "./lib/tunnel.cts";
tunnel.setStore(userData);
const sessions = new Map<string, UtilSession>(); // sId -> Session
let nextSession = 1;

function makeDriver(config: DriverConfig): Driver {
  const engine = engineOf(config.type);
  const load = engine && (DRIVERS[engine.id] || DRIVERS[engine.family]);
  if (!load) throw new Error(t("Tipo de conexão não suportado: {type}", { type: config.type }));
  const Driver = load();
  const d = new Driver(config);
  d.engine = engine!.id;
  d.caps = { ...engine!.caps };
  // Through an SSH tunnel: connect() opens it first (lib/tunnel.cjs).
  if (tunnel.wants(config)) {
    if (!engine!.caps.ssh) throw new Error(t("{engine} não suporta túnel SSH.", { engine: engine!.label }));
    tunnel.wrap(d, config, engine);
  }
  return d;
}

function session(sId: string): UtilSession {
  const s = sessions.get(sId);
  if (!s) throw new Error(t("Conexão não está aberta"));
  return s;
}

const driver = (sId: string): Driver => session(sId).driver;

// Jobs get their own connection on the same database / schema, so a long
// backup or restore neither blocks the editor nor mixes with its transaction.
async function jobDriver(sId: string): Promise<Driver> {
  const s = session(sId);
  const d = makeDriver(s.driver.sourceConfig || s.driver.config);
  await d.connect();
  try {
    const schema = await s.driver.currentSchema();
    if (schema && d.dialect !== "sqlite") await d.useSchema!(schema);
  } catch (e) {
    await d.disconnect();
    throw e;
  }
  return d;
}

function withJobDriver<T>(sId: string, fn: (d: Driver, job: Job) => Promise<T>): (job: Job) => Promise<T> {
  return async (job) => {
    const d = await jobDriver(sId);
    try {
      return await fn(d, job);
    } finally {
      await d.disconnect();
    }
  };
}

// Two job connections at once (transfer, compare): source and target.
async function withTwoJobDrivers<T>(sIdA: string, sIdB: string, fn: (a: Driver, b: Driver) => Promise<T>): Promise<T> {
  const a = await jobDriver(sIdA);
  try {
    const b = await jobDriver(sIdB);
    try {
      return await fn(a, b);
    } finally {
      await b.disconnect();
    }
  } finally {
    await a.disconnect();
  }
}

// The admin monitor's own connection (sessions, locks, kill), opened on first
// use and closed with the session: it answers while the editor's connection
// is busy, and can cancel that very query.
async function adminDriver(sId: string): Promise<Driver> {
  const s = session(sId);
  if (s.admin) return s.admin;
  s.admin = (async () => {
    const d = makeDriver(s.driver.sourceConfig || s.driver.config);
    await d.connect();
    return d;
  })();
  s.admin.catch(() => (s.admin = null));
  return s.admin;
}

// The editor connection's id on the server, so the monitor can point at it.
function selfPid(d: Driver): number | null {
  if (d.dialect === "postgres") return d.client?.processID ?? null;
  if (d.dialect === "mysql") return d.conn?.threadId ?? null;
  return null;
}

// Read-only work on the session's connection: inside a savepoint when a
// PostgreSQL transaction is open, so an error doesn't abort it.
const readOnSession = <T,>(sId: string, fn: (d: Driver) => T | Promise<T>): Promise<T> => {
  const s = session(sId);
  return s.guarded(() => fn(s.driver));
};

// Run fn in a transaction that is always rolled back (EXPLAIN ANALYZE of a
// write): a savepoint inside an open transaction, else BEGIN … ROLLBACK.
async function rolledBack<T>(s: UtilSession, fn: () => Promise<T>): Promise<T> {
  const d = s.driver;
  if (s.inTx) {
    if (!d.caps!.savepoints && d.dialect !== "mysql" && d.dialect !== "mssql") throw new Error(t("Há uma transação aberta: faça commit ou rollback antes"));
    const name = "graphite_explain";
    await d.execute(d.dialect === "mssql" ? `save transaction ${name}` : `savepoint ${name}`);
    try {
      return await fn();
    } finally {
      await d.execute(d.dialect === "mssql" ? `rollback transaction ${name}` : `rollback to savepoint ${name}`).catch(() => {});
    }
  }
  await d.execute(d.dialect === "mssql" ? "begin transaction" : d.dialect === "mysql" ? "start transaction" : "begin");
  try {
    return await fn();
  } finally {
    await d.execute(d.dialect === "mssql" ? "rollback transaction" : "rollback").catch(() => {});
  }
}

const READ_COMMANDS = new Set(["SELECT", "WITH", "VALUES", "TABLE", "SHOW"]);

// Apply staged edits / deletes. Every change names its own table, so a query
// result built from a join can write to several tables in one go.
// change: { kind: 'update', table, schema, pk: {col: val}, column, value }
//       | { kind: 'delete', table, schema, pk }
function applyChanges(s: UtilSession, changes: RowChange[]): Promise<number> {
  const d = s.driver;
  // Non-SQL engines (MongoDB, Redis) apply grid edits with their own commands.
  if (d.applyChanges) return s.lock(() => d.applyChanges!(changes));
  return s.lock(() =>
    s.atomic(async () => {
      let affected = 0;
      for (const ch of changes) {
        const params: unknown[] = [];
        const bind = (v: unknown) => (params.push(v), d.placeholder(params.length));
        const from = d.qualified(ch.table, ch.schema);
        const set =
          ch.kind === "update"
            ? `${d.quote(ch.column!)} = ${bind(ch.value)}`
            : null;
        const where = Object.entries(ch.pk)
          .map(([k, v]) =>
            v === null ? `${d.quote(k)} is null` : `${d.quote(k)} = ${bind(v)}`,
          )
          .join(" and ");
        const sql = set
          ? `update ${from} set ${set} where ${where}`
          : `delete from ${from} where ${where}`;
        const r = await d.execute(sql, params);
        // The key must hit exactly one row; anything else means the row changed
        // underneath us (or the key value did not round-trip), so undo it all.
        if (r.affected !== 1) {
          const key = Object.entries(ch.pk)
            .map(([k, v]) => `${k} = ${v}`)
            .join(", ");
          throw new Error(
            t("{cmd} em {table} ({key}) afetou {affected} linhas em vez de 1. Nada foi aplicado.", {
              cmd: ch.kind === "update" ? "UPDATE" : "DELETE",
              table: ch.table,
              key,
              affected: r.affected,
            }),
          );
        }
        affected += r.affected;
      }
      return affected;
    }, changes.length),
  );
}

// ON DELETE of each foreign key (the ER model doesn't carry it).
const PG_RULE: Record<string, string> = { a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" };
async function withDeleteRules(d: Driver, table: string, schema: string | null | undefined, fks: DesignForeignKey[]): Promise<(DesignForeignKey & { onDelete?: string })[]> {
  if (!fks.length) return fks;
  const rules = new Map<string | undefined, string>();
  try {
    if (d.dialect === "postgres") {
      const r = await d.execute(
        `select conname, confdeltype from pg_constraint where contype = 'f' and conrelid = (quote_ident($1) || '.' || quote_ident($2))::regclass`,
        [schema ?? (await d.currentSchema()), table], { raw: true });
      for (const [name, rule] of r.rows) rules.set(name, PG_RULE[rule]);
    } else if (d.dialect === "mysql") {
      const r = await d.execute(
        "select constraint_name, delete_rule from information_schema.referential_constraints where constraint_schema = coalesce(?, database()) and table_name = ?",
        [schema ?? null, table], { raw: true });
      for (const [name, rule] of r.rows) rules.set(name, rule);
    } else if (d.dialect === "mssql") {
      const r = await d.execute(
        "select name, replace(delete_referential_action_desc, '_', ' ') from sys.foreign_keys where parent_object_id = object_id(@p1)",
        [schema ? `${schema}.${table}` : table], { raw: true });
      for (const [name, rule] of r.rows) rules.set(name, rule);
    } else if (d.dialect === "sqlite") {
      const r = await d.execute(`select "table", "from", on_delete from pragma_foreign_key_list(?)`, [table], { raw: true });
      for (const fk of fks) {
        const hit = r.rows.find((x: any[]) => x[0] === fk.refTable && fk.columns.includes(x[1]));
        if (hit) rules.set(fk.name, hit[2]);
      }
    }
  } catch {
    // Unknown rule: shown as NO ACTION.
  }
  return fks.map((f) => ({ ...f, onDelete: rules.get(f.name) || "NO ACTION" }));
}

const handlers: Record<string, Handler> = {
  ...appdb.handlers(db),

  "app/demoPath": () => ensureDemo(userData),

  "conn/test": async ({ config }) => {
    const d = makeDriver(config);
    await d.connect();
    try {
      const version = await d.version();
      const via = d.tunnelInfo?.();
      if (!via) return version;
      const key = via.hostKey?.isNew ? " " + t("(chave do servidor registrada: {fingerprint})", { fingerprint: via.hostKey.fingerprint }) : "";
      return `${version} · ${t("via túnel SSH {via}", { via: via.via })}${key}`;
    } finally {
      await d.disconnect();
    }
  },

  "conn/open": async ({ config, autoCommit = true }) => {
    const d = makeDriver(config);
    await d.connect();
    const s = new Session(d);
    try {
      // A remembered "manual" mode doesn't apply to engines without it.
      await s.setAutoCommit(autoCommit || !d.caps!.manualMode);
    } catch (e) {
      await d.disconnect();
      throw e;
    }
    const sId = String(nextSession++);
    sessions.set(sId, s);
    return {
      sId,
      version: await d.version(),
      database: await d.database(),
      schema: await d.currentSchema(),
      dialect: d.dialect,
      engine: d.engine,
      caps: d.caps,
      tx: s.tx,
    };
  },

  "conn/close": async ({ sId }) => {
    const s = sessions.get(sId);
    sessions.delete(sId);
    if (s?.admin) await s.admin.then((d) => d.disconnect()).catch(() => {});
    await s?.driver.disconnect();
  },

  "conn/listTables": ({ sId, schema }) => driver(sId).listTables(schema),
  "conn/listSchemas": ({ sId }) => driver(sId).listSchemas(),
  "conn/useSchema": ({ sId, schema }) => {
    const s = session(sId);
    return s.lock(async () => {
      // search_path is transactional in PostgreSQL: a later rollback would undo the switch.
      if (s.inTx && s.driver.dialect === "postgres")
        throw new Error(
          t("Há uma transação aberta: faça commit ou rollback antes"),
        );
      await s.driver.useSchema!(schema);
      s.pkCache.clear();
      return {
        schema: await s.driver.currentSchema(),
        database: await s.driver.database(),
      };
    });
  },
  "conn/listColumns": ({ sId, table, schema }) =>
    driver(sId).listColumns(table, schema),
  "conn/listIndexes": ({ sId, table, schema }) =>
    driver(sId).listIndexes(table, schema),
  "conn/schemaMap": ({ sId }) => driver(sId).schemaMap(),
  "conn/createScript": ({ sId, table, schema }) =>
    driver(sId).createScript(table, schema),

  // Everything the table designer needs about one table.
  "design/model": ({ sId, table, schema }) =>
    readOnSession(sId, async (d) => {
      const [columns, indexes, er] = await Promise.all([
        d.listColumns(table, schema ?? undefined),
        d.listIndexes(table, schema ?? undefined).catch(() => []),
        // Drivers build the model with lib/sql erFrom(): relations carry from / to.
        (d.erModel!(schema ?? (await d.currentSchema())) as unknown as Promise<ErFromModel>).catch(() => ({ relations: [] as ErFromRelation[] })),
      ]);
      return {
        columns,
        indexes: indexes.filter((i) => !i.primary),
        pkName: indexes.find((i) => i.primary)?.name ?? null,
        foreignKeys: await withDeleteRules(d, table, schema, (er.relations || []).filter((r) => r.from.table === table).map((r) => ({ name: r.name, columns: r.from.columns, refTable: r.to.table, refColumns: r.to.columns }))),
      };
    }),

  // Functions, procedures, triggers, sequences… (see lib/objects.cjs).
  "objects/list": ({ sId, schema }) => readOnSession(sId, (d) => objects.list(d, schema ?? null)),
  "objects/source": ({ sId, obj }) => readOnSession(sId, (d) => objects.source(d, obj)),
  // Where a name is used: object code in the database, plus saved queries.
  "objects/usages": async ({ sId, name, schema, workspaceId }) => {
    const found = await readOnSession(sId, (d) => objects.usages(d, schema ?? null, name)).catch((e) => ({ error: e.message }));
    const saved = (db
      .prepare(`select id, title, sql from saved_queries where sql like ? ${workspaceId != null ? "and workspace_id = ?" : ""}`)
      .all(`%${name}%`, ...(workspaceId != null ? [workspaceId] : [])) as unknown as SavedQueryRow[])
      .filter((q: SavedQueryRow) => objects.mentions(q.sql, name))
      .map((q: SavedQueryRow) => ({ kind: "saved", id: q.id, name: q.title, line: q.sql.split("\n").find((l) => objects.mentions(l, name))?.trim().slice(0, 160) || "" }));
    return { objects: Array.isArray(found) ? found : [], error: (found as { error?: string }).error || null, saved };
  },

  // Server administration (lib/admin.cjs) on the monitor's own connection.
  "admin/features": ({ sId }) => ({ ...admin.features(driver(sId)), self: selfPid(driver(sId)) }),
  "admin/sessions": async ({ sId }) => admin.sessions(await adminDriver(sId), { self: selfPid(driver(sId)) }),
  "admin/locks": async ({ sId }) => admin.locks(await adminDriver(sId)),
  "admin/kill": async ({ sId, pid, mode }) => admin.kill(await adminDriver(sId), pid, mode),
  "admin/users": async ({ sId }) => admin.users(await adminDriver(sId)),
  "admin/grants": async ({ sId, user }) => admin.grants(await adminDriver(sId), user),
  "admin/stats": async ({ sId }) => admin.stats(await adminDriver(sId)),

  // Query plan as a tree (lib/explain.cjs). ANALYZE runs the statement; a
  // write is rolled back afterwards.
  "query/explain": ({ sId, sql, analyze }) => {
    const s = session(sId);
    const statements = splitStatements(sql, s.driver.dialect);
    if (statements.length !== 1) throw new Error(t("Selecione uma única instrução para o EXPLAIN"));
    const text = statements[0].text;
    const cmd = commandOf(text);
    const doAnalyze = !!analyze && canAnalyze(s.driver);
    return s.lock(async () => {
      const t0 = performance.now();
      const run = () => explain(s.driver, text, { analyze: doAnalyze });
      const plan = doAnalyze && !READ_COMMANDS.has(cmd)
        ? await rolledBack(s, run)
        : s.inTx && s.driver.caps!.savepoints ? await s.savepoint("graphite_explain", run) : await run();
      return { ...plan, sql: text, durationMs: Math.round(performance.now() - t0), canAnalyze: canAnalyze(s.driver), rolledBack: doAnalyze && !READ_COMMANDS.has(cmd) };
    });
  },

  // Import a file into a table.
  "import/preview": ({ file, ...opts }) => importer.preview(file, opts),
  "import/start": async (args, { port }) => {
    session(args.sId);
    return startJob(port, { kind: "import", title: t("Importar {file} em {table}", { file: path.basename(args.file), table: args.table }) },
      withJobDriver(args.sId, (d, job) => importer.importFile(d, args, job)));
  },

  // Copy tables / a query from this connection to another open one.
  "transfer/start": async (args, { port }) => {
    session(args.sId);
    session(args.targetSId);
    const n = args.items.length;
    return startJob(port, { kind: "transfer", title: n === 1 ? t("Copiar {name} para outra conexão", { name: args.items[0].targetTable }) : t("Copiar {n} tabelas para outra conexão", { n }) },
      (job) => withTwoJobDrivers(args.sId, args.targetSId, (a, b) => transfer(a, b, args, job)));
  },

  // Test data (lib/mock.cjs).
  "mock/plan": ({ sId, table, schema }) => readOnSession(sId, (d) => mock.plan(d, table, schema ?? null)),
  "mock/preview": ({ sId, ...args }) => readOnSession(sId, (d) => mock.preview(d, args)),
  "mock/start": async (args, { port }) => {
    session(args.sId);
    return startJob(port, { kind: "mock", title: t("Gerar {n} linhas em {table}", { n: args.count, table: args.table }) },
      withJobDriver(args.sId, (d, job) => mock.generate(d, args, job)));
  },

  // Schema compare: read on fresh connections so the editors stay free.
  "compare/schemas": ({ sId, schemaA, targetSId, schemaB }) =>
    withTwoJobDrivers(sId, targetSId, async (a, b) => {
      if (schemaA && a.dialect !== "sqlite") await a.useSchema!(schemaA);
      if (schemaB && b.dialect !== "sqlite") await b.useSchema!(schemaB);
      return compareSchemas(a, b, { schemaA: schemaA ?? (await a.currentSchema()), schemaB: schemaB ?? (await b.currentSchema()) });
    }),
  "compare/data": async (args, { port }) => {
    session(args.sId);
    session(args.targetSId);
    return startJob(port, { kind: "compare", title: t("Comparar dados de {table}", { table: args.source.table }) },
      (job) => withTwoJobDrivers(args.sId, args.targetSId, (a, b) => compareData(a, b, args, job)));
  },

  // Transaction control.
  "tx/state": ({ sId }) => session(sId).tx,
  "tx/setAutoCommit": ({ sId, on }) => {
    const s = session(sId);
    return s.lock(async () => (await s.setAutoCommit(!!on), s.tx));
  },
  "tx/commit": ({ sId }) => {
    const s = session(sId);
    return s.lock(async () => (await s.commit(), s.tx));
  },
  "tx/rollback": ({ sId }) => {
    const s = session(sId);
    return s.lock(async () => (await s.rollback(), s.tx));
  },

  // Run a script: every statement in order, stop at the first error.
  // Result sets that map back to a table carry `edit` (see Session.editInfo).
  "query/run": ({ sId, sql, limit }) => {
    const s = session(sId);
    const max = rowLimit(limit);
    return s.lock(async () => {
      const statements = splitStatements(sql, s.driver.dialect);
      const results: StatementResult[] = [];
      for (const st of statements) {
        const t0 = performance.now();
        try {
          const r = await s.run(st.text);
          const durationMs = Math.round(performance.now() - t0);
          if (r.fields) {
            const truncated = r.rows.length > max;
            const edit = await s
              .editInfo(r.fields, r.origins)
              .catch(() => null);
            if (edit)
              for (const c of r.binary || [])
                if (edit.columns[c]) edit.columns[c] = null;
            if (edit)
              edit.tables = edit.tables.filter(
                (t) => !t.pk.some((k) => r.binary?.includes(k.index)),
              );
            results.push({
              kind: "rows",
              sql: st.text,
              command: commandOf(st.text),
              fields: r.fields,
              rows: truncated ? r.rows.slice(0, max) : r.rows,
              rowCount: r.rows.length,
              truncated,
              durationMs,
              edit: edit && edit.tables.length ? edit : null,
            });
          } else {
            results.push({
              kind: "affected",
              sql: st.text,
              command: commandOf(st.text),
              affected: r.affected,
              durationMs,
            });
          }
        } catch (e) {
          results.push({
            kind: "error",
            sql: st.text,
            message: e.message,
            durationMs: Math.round(performance.now() - t0),
          });
          break;
        }
      }
      return { results, tx: s.tx };
    });
  },

  // SQL from an AI agent (see lib/aiquery.cjs). mode 'read' never writes: it
  // answers { needsApproval } when a statement isn't a read; the main process
  // asks the user and comes back with mode 'write'.
  "ai/query": ({ sId, sql, mode, maxRows }) => {
    const s = session(sId);
    return s.lock(() => aiquery.run(s.driver, sql, { mode, maxRows }));
  },
  "ai/classify": ({ sId, sql }) => aiquery.classify(sql, driver(sId).dialect, driver(sId).caps),

  // ER diagram model of the current database / schema.
  "er/model": async ({ sId }) => {
    const d = driver(sId);
    return d.erModel!(await d.currentSchema());
  },

  "backup/start": async (args, { port }) => {
    const s = session(args.sId);
    const current = await s.driver.currentSchema();
    const schemas =
      s.driver.dialect === "postgres"
        ? args.schemas?.length
          ? args.schemas
          : [current]
        : undefined;
    const label =
      s.driver.dialect === "sqlite"
        ? path.basename(s.driver.config.file!)
        : current || (await s.driver.database());
    return startJob(
      port,
      { kind: "backup", title: t("Backup de {name}", { name: label }) },
      withJobDriver(args.sId, (d, job) =>
        backup(
          d,
          {
            file: args.file,
            gzip: !!args.gzip,
            structure: args.structure !== false,
            data: args.data !== false,
            drop: args.drop !== false,
            tables: args.tables?.length ? args.tables : null,
            schemas,
          },
          job,
        ),
      ),
    );
  },

  "restore/start": async (args, { port }) => {
    session(args.sId);
    return startJob(
      port,
      { kind: "restore", title: t("Restauração de {name}", { name: path.basename(args.file) }) },
      withJobDriver(args.sId, (d, job) =>
        restore(
          d,
          {
            file: args.file,
            transaction: !!args.transaction,
            stopOnError: args.stopOnError !== false,
          },
          job,
        ),
      ),
    );
  },

  // The rows on screen (a query result) as an Excel file.
  "export/rows": async ({ file, fields, rows, name }) => {
    const x = new XlsxWriter(file);
    try {
      await x.sheet(name || "Sheet1", fields);
      await x.rows(rows);
      await x.close();
    } catch (e) {
      await x.abort().catch(() => {});
      throw e;
    }
    return { file, rows: rows.length };
  },

  "export/start": async (args, { port }) => {
    session(args.sId);
    const format = args.format.toUpperCase();
    const title = args.query
      ? t("Exportar consulta ({format})", { format })
      : args.tables.length === 1
        ? t("Exportar {name} ({format})", { name: args.tables[0].name, format })
        : t("Exportar {n} tabelas ({format})", { n: args.tables.length, format });
    return startJob(
      port,
      {
        kind: "export",
        title,
      },
      withJobDriver(args.sId, (d, job) => exportData(d, args, job)),
    );
  },

  "job/cancel": ({ jobId }) => cancelJob(jobId),

  "query/apply": async ({ sId, changes }) => {
    const s = session(sId);
    const affected = await applyChanges(s, changes);
    return { affected, tx: s.tx };
  },

  // Paged table browsing with optional raw WHERE filter and ordering.
  "table/page": ({
    sId,
    table,
    schema,
    limit = 100,
    offset = 0,
    orderBy,
    dir,
    where,
  }) => {
    const d = driver(sId);
    // Non-SQL engines (MongoDB, Redis, CQL…) page through their own API.
    if (d.page) {
      const t0 = performance.now();
      return session(sId).lock(async () => ({
        ...(await d.page!({ table, schema, limit: Number(limit), offset: Number(offset), orderBy, dir, where: where?.trim() || "" })),
        durationMs: Math.round(performance.now() - t0),
      }));
    }
    const from = d.qualified(table, schema);
    const filter = where && where.trim() ? ` where ${where}` : "";
    const order = orderBy
      ? ` order by ${d.quote(orderBy)} ${dir === "desc" ? "desc" : "asc"}`
      : "";
    const t0 = performance.now();
    // A bad WHERE must not abort an open PostgreSQL transaction.
    return session(sId).guarded(async () => {
      // Drivers whose SQL has no LIMIT/OFFSET (SQL Server, Oracle) build their own.
      const cols = d.selectList ? await d.selectList(table, schema) : "*";
      const sql = d.pageSql
        ? d.pageSql({ cols, from, filter, order, limit: Number(limit), offset: Number(offset) })
        : `select ${cols} from ${from}${filter}${order} limit ${Number(limit)} offset ${Number(offset)}`;
      const page = await d.execute(sql);
      const count = await d.execute(`select count(*) from ${from}${filter}`);
      return {
        ...page,
        total: Number(count.rows[0][0]),
        durationMs: Math.round(performance.now() - t0),
      };
    });
  },

  "table/apply": async ({ sId, table, schema, changes }) => {
    const s = session(sId);
    const affected = await applyChanges(
      s,
      changes.map((ch: RowChange) => ({ ...ch, table, schema })),
    );
    return { affected, tx: s.tx };
  },
};

function reply(port: MessagePortMain, id: number, payload: RpcReply): void {
  try {
    port.postMessage({ id, ...payload });
  } catch (e) {
    port.postMessage({
      id,
      error: { message: t("Resposta não serializável: {error}", { error: e.message }) },
    });
  }
}

function listen(port: MessagePortMain): void {
  port.on("message", async ({ data }: { data: RpcRequest }) => {
    const { id, name, args } = data;
    const fn = handlers[name];
    if (!fn)
      return reply(port, id, {
        error: { message: t("Operação desconhecida: {name}", { name }) },
      });
    try {
      reply(port, id, { result: await fn(args || {}, { port }) });
    } catch (e) {
      reply(port, id, { error: { message: e.message, code: e.code } });
    }
  });
  port.start();
}

process.parentPort.on("message", ({ data, ports }) => {
  if (data.type === "port" && ports[0]) listen(ports[0]);
  else if (data.type === "locale") i18n.setLocale(data.locale);
});

process.on("uncaughtException", (e) => console.error("[utility] uncaught", e));
process.on("unhandledRejection", (e) =>
  console.error("[utility] unhandled", e),
);
