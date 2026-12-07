// Local app database: workspaces, saved connections, query history and saved
// queries. Connections and saved queries belong to a workspace; each carries a
// uid that stays the same across machines (export files, GitHub sync).
// here node:sqlite plus a tiny versioned migration list is enough.
import path from "node:path";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";
import * as ws from "./workspace.cts";
import type { WorkspaceDoc } from "./workspace.cts";
import { t } from "../../shared/i18n.mts";

// Rows as the tables below store them (JSON columns are text).
type WorkspaceRow = { id: number; uid: string; name: string; snippets: string; remote: string | null; created_at: string };
type ConnectionRow = {
  id: number;
  workspace_id: number;
  uid: string;
  name: string;
  type: string;
  config: string;
  password: string | null;
  prefs: string;
  tabs: string;
  created_at: string;
  last_used_at: string | null;
};
type SavedQueryRow = { id: number; workspace_id: number; uid: string; title: string; sql: string; updated_at: string };

// A connection / saved query read from another tool (app/importConnections).
interface ImportedConnection {
  name: unknown;
  type: string;
  config: unknown;
  password?: string | null;
}
interface ImportedQuery {
  title: unknown;
  sql: unknown;
}

/** A connection as the renderer saves it (app/saveConnection). */
export interface ConnectionInput {
  id?: number;
  workspaceId?: number;
  name: string;
  type: string;
  config: unknown;
  password?: string | null;
}

/** A query run, for app/addHistory. */
export interface HistoryEntry {
  connectionId?: number | null;
  sql: string;
  durationMs: number;
  rowCount?: number | null;
  ok: boolean;
}

/** A saved query as the renderer saves it (app/saveQuery). */
export interface QueryInput {
  id?: number;
  workspaceId?: number;
  title: string;
  sql: string;
}

const MIGRATIONS: string[] = [
  `create table connections (
     id integer primary key autoincrement,
     name text not null,
     type text not null,
     config text not null,
     password text,
     created_at text default (datetime('now')),
     last_used_at text
   )`,
  `create table history (
     id integer primary key autoincrement,
     connection_id integer,
     sql text not null,
     duration_ms integer,
     row_count integer,
     ok integer not null default 1,
     created_at text default (datetime('now'))
   )`,
  `create table saved_queries (
     id integer primary key autoincrement,
     title text not null,
     sql text not null,
     updated_at text default (datetime('now'))
   )`,
  // Workspaces. Rows from before land in workspace 1 (created in open()).
  `create table workspaces (
     id integer primary key autoincrement,
     uid text not null,
     name text not null,
     snippets text not null default '[]',
     remote text,
     created_at text default (datetime('now'))
   );
   alter table connections add column workspace_id integer not null default 1;
   alter table connections add column uid text;
   alter table connections add column prefs text not null default '{}';
   alter table connections add column tabs text not null default '[]';
   alter table saved_queries add column workspace_id integer not null default 1;
   alter table saved_queries add column uid text;`,
  // Local history: versions of a query tab's SQL (on run, save and while
  // typing), kept on this machine only. `key` is "saved:<id>" or "tab:<uid>".
  `create table local_history (
     id integer primary key autoincrement,
     key text not null,
     title text,
     sql text not null,
     reason text,
     created_at text default (datetime('now'))
   );
   create index local_history_key on local_history (key, id);`,
];

function open(dir: string): DatabaseSync {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "graphite.db"));
  db.exec("pragma journal_mode = wal");
  const version = (db.prepare("pragma user_version").get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec("begin");
    db.exec(MIGRATIONS[v]);
    db.exec(`pragma user_version = ${v + 1}`);
    db.exec("commit");
  }
  // A first workspace, and uids for rows that predate them.
  if (!db.prepare("select 1 from workspaces limit 1").get())
    db.prepare("insert into workspaces (id, uid, name) values (1, ?, ?)").run(crypto.randomUUID(), t("Padrão"));
  for (const table of ["connections", "saved_queries"])
    for (const { id } of db.prepare(`select id from ${table} where uid is null`).all())
      db.prepare(`update ${table} set uid = ? where id = ?`).run(crypto.randomUUID(), id);
  return db;
}

// Parsed JSON column (its shape is whatever was stored), or the fallback.
const json = (text: string | null | undefined, fallback: unknown): any => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
};

function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("begin");
  try {
    const r = fn();
    db.exec("commit");
    return r;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}

// The workspace as a portable document (no secrets).
function workspaceDoc(db: DatabaseSync, id: number): WorkspaceDoc {
  const w = db.prepare("select * from workspaces where id = ?").get(id) as WorkspaceRow | undefined;
  if (!w) throw new Error(t("Workspace não encontrado"));
  return ws.normalizeDoc({
    name: w.name,
    connections: (db.prepare("select * from connections where workspace_id = ? order by name, id").all(id) as ConnectionRow[]).map((c) => ({
      id: c.uid, name: c.name, type: c.type, config: json(c.config, {}), prefs: json(c.prefs, {}), tabs: json(c.tabs, []),
    })),
    queries: (db.prepare("select * from saved_queries where workspace_id = ? order by title, id").all(id) as SavedQueryRow[]).map((q) => ({ id: q.uid, title: q.title, sql: q.sql })),
    snippets: json(w.snippets, []),
  });
}

// Makes the workspace match `doc`: upsert by uid, delete what's missing.
// Passwords of connections that stay are kept; tabs and prefs are written only
// when they changed (the local ones carry links the document drops).
function applyWorkspaceDoc(db: DatabaseSync, id: number, raw: unknown): number {
  const doc = ws.normalizeDoc(raw);
  return tx(db, () => {
    db.prepare("update workspaces set name = ?, snippets = ? where id = ?").run(doc.name, JSON.stringify(doc.snippets), id);
    const conns = new Map((db.prepare("select * from connections where workspace_id = ?").all(id) as ConnectionRow[]).map((c) => [c.uid, c]));
    for (const c of doc.connections) {
      const cur = conns.get(c.id);
      conns.delete(c.id);
      // The config keeps local-only values the document can't carry (a URL's password).
      if (cur) {
        const local = json(cur.config, {});
        let config = ws.same(ws.publicConfig(local), c.config) ? local : c.config;
        // Same SSH server and user: keep this machine's key file and saved secret.
        if (config !== local && config.ssh && local.ssh && config.ssh.host === local.ssh.host && config.ssh.user === local.ssh.user) {
          config = { ...config, ssh: { ...config.ssh, ...(local.ssh.keyFile && { keyFile: local.ssh.keyFile }), ...(local.ssh.secretEnc && { secretEnc: local.ssh.secretEnc }) } };
        }
        const prefs = ws.same(ws.cleanPrefs(json(cur.prefs, {})), c.prefs) ? json(cur.prefs, {}) : c.prefs;
        const tabs = ws.same(ws.cleanTabs(json(cur.tabs, [])), c.tabs) ? json(cur.tabs, []) : c.tabs;
        db.prepare("update connections set name = ?, type = ?, config = ?, prefs = ?, tabs = ? where id = ?")
          .run(c.name, c.type, JSON.stringify(config), JSON.stringify(prefs), JSON.stringify(tabs), cur.id);
      } else {
        db.prepare("insert into connections (workspace_id, uid, name, type, config, prefs, tabs) values (?, ?, ?, ?, ?, ?, ?)")
          .run(id, c.id, c.name, c.type, JSON.stringify(c.config), JSON.stringify(c.prefs), JSON.stringify(c.tabs));
      }
    }
    for (const c of conns.values()) db.prepare("delete from connections where id = ?").run(c.id);
    const queries = new Map((db.prepare("select * from saved_queries where workspace_id = ?").all(id) as SavedQueryRow[]).map((q) => [q.uid, q]));
    for (const q of doc.queries) {
      const cur = queries.get(q.id);
      queries.delete(q.id);
      if (cur && (cur.title !== q.title || cur.sql !== q.sql))
        db.prepare("update saved_queries set title = ?, sql = ?, updated_at = datetime('now') where id = ?").run(q.title, q.sql, cur.id);
      else if (!cur) db.prepare("insert into saved_queries (workspace_id, uid, title, sql) values (?, ?, ?, ?)").run(id, q.id, q.title, q.sql);
    }
    for (const q of queries.values()) db.prepare("delete from saved_queries where id = ?").run(q.id);
    return id;
  });
}

function handlers(db: DatabaseSync) {
  const parseConn = (r: ConnectionRow) => ({ ...r, config: JSON.parse(r.config), prefs: json(r.prefs, {}), tabs: json(r.tabs, []) });
  const workspaceRow = (w: WorkspaceRow & { connections: number; queries: number }) => ({ ...w, snippets: json(w.snippets, []), remote: json(w.remote, null) });
  return {
    // --- workspaces ---
    "app/workspaces": () =>
      (db.prepare(
        `select w.*, (select count(*) from connections c where c.workspace_id = w.id) as connections,
                (select count(*) from saved_queries q where q.workspace_id = w.id) as queries
           from workspaces w order by w.id`,
      ).all() as (WorkspaceRow & { connections: number; queries: number })[]).map(workspaceRow),

    "app/saveWorkspace": ({ workspace }: { workspace: { id?: number; name?: string } }) => {
      const name = String(workspace.name || "").trim() || "Workspace";
      if (workspace.id) {
        db.prepare("update workspaces set name = ? where id = ?").run(name, workspace.id);
        return workspace.id;
      }
      return Number(db.prepare("insert into workspaces (uid, name) values (?, ?)").run(crypto.randomUUID(), name).lastInsertRowid);
    },

    "app/deleteWorkspace": ({ id }: { id: number }) => {
      if ((db.prepare("select count(*) as n from workspaces").get() as { n: number }).n <= 1) throw new Error(t("Não dá para excluir o único workspace."));
      tx(db, () => {
        db.prepare("delete from connections where workspace_id = ?").run(id);
        db.prepare("delete from saved_queries where workspace_id = ?").run(id);
        db.prepare("delete from workspaces where id = ?").run(id);
      });
    },

    "app/saveSnippets": ({ id, snippets }: { id: number; snippets: unknown }) => {
      const clean = ws.normalizeDoc({ snippets }).snippets;
      db.prepare("update workspaces set snippets = ? where id = ?").run(JSON.stringify(clean), id);
      return clean;
    },

    "app/setWorkspaceRemote": ({ id, remote }: { id: number; remote: unknown }) => {
      db.prepare("update workspaces set remote = ? where id = ?").run(remote ? JSON.stringify(remote) : null, id);
    },

    "app/workspaceDoc": ({ id }: { id: number }) => workspaceDoc(db, id),
    "app/applyWorkspaceDoc": ({ id, doc }: { id: number; doc: unknown }) => applyWorkspaceDoc(db, id, doc),
    // A new workspace from an imported document (fresh uids: a copy, not a link).
    "app/importWorkspace": ({ doc, name }: { doc: unknown; name?: string }) => {
      const clean = ws.normalizeDoc(doc);
      let wsName = name || clean.name;
      if (db.prepare("select 1 from workspaces where name = ?").get(wsName)) wsName = t("{name} (importado)", { name: wsName });
      const fresh = {
        ...clean,
        name: wsName,
        connections: clean.connections.map((c) => ({ ...c, id: crypto.randomUUID() })),
        queries: clean.queries.map((q) => ({ ...q, id: crypto.randomUUID() })),
      };
      const id = Number(db.prepare("insert into workspaces (uid, name) values (?, ?)").run(crypto.randomUUID(), fresh.name).lastInsertRowid);
      return applyWorkspaceDoc(db, id, fresh);
    },

    // Connections (and saved queries) read from another tool, into an existing
    // workspace or a new one. Passwords arrive already encrypted.
    "app/importConnections": ({ workspaceId, newName, connections = [], queries = [] }: {
      workspaceId?: number | null;
      newName?: string;
      connections?: ImportedConnection[];
      queries?: ImportedQuery[];
    }) =>
      tx(db, () => {
        let id = workspaceId;
        if (!id) {
          let name = String(newName || "").trim() || t("Importado");
          if (db.prepare("select 1 from workspaces where name = ?").get(name)) name = t("{name} (importado)", { name });
          id = Number(db.prepare("insert into workspaces (uid, name) values (?, ?)").run(crypto.randomUUID(), name).lastInsertRowid);
        } else if (!db.prepare("select 1 from workspaces where id = ?").get(id)) throw new Error(t("Workspace não encontrado"));
        const insConn = db.prepare("insert into connections (workspace_id, uid, name, type, config, password) values (?, ?, ?, ?, ?, ?)");
        for (const c of connections) insConn.run(id, crypto.randomUUID(), String(c.name).slice(0, 200), c.type, JSON.stringify(c.config), c.password || null);
        const insQuery = db.prepare("insert into saved_queries (workspace_id, uid, title, sql) values (?, ?, ?, ?)");
        for (const q of queries) insQuery.run(id, crypto.randomUUID(), String(q.title).slice(0, 200), String(q.sql));
        return { workspaceId: id, connections: connections.length, queries: queries.length };
      }),

    // --- connections ---
    // Without workspaceId: every workspace (AI agents see all saved connections).
    "app/connections": ({ workspaceId }: { workspaceId?: number | null } = {}) =>
      (db
        .prepare(
          `select * from connections ${workspaceId != null ? "where workspace_id = ?" : ""} order by last_used_at desc nulls last, name`,
        )
        .all(...(workspaceId != null ? [workspaceId] : [])) as ConnectionRow[])
        .map(parseConn),

    "app/setConnPrefs": ({ id, prefs }: { id: number; prefs: Record<string, unknown> }) => {
      const cur = json((db.prepare("select prefs from connections where id = ?").get(id) as Pick<ConnectionRow, "prefs"> | undefined)?.prefs, {});
      db.prepare("update connections set prefs = ? where id = ?").run(JSON.stringify({ ...cur, ...prefs }), id);
    },

    "app/setConnTabs": ({ id, tabs }: { id: number; tabs: unknown }) => {
      db.prepare("update connections set tabs = ? where id = ?").run(JSON.stringify(Array.isArray(tabs) ? tabs.slice(0, 50) : []), id);
    },

    "app/saveConnection": ({ conn }: { conn: ConnectionInput }) => {
      const config = JSON.stringify(conn.config);
      if (conn.id) {
        db.prepare(
          "update connections set name = ?, type = ?, config = ?, password = ? where id = ?",
        ).run(conn.name, conn.type, config, conn.password ?? null, conn.id);
        return conn.id;
      }
      const r = db
        .prepare(
          "insert into connections (workspace_id, uid, name, type, config, password) values (?, ?, ?, ?, ?, ?)",
        )
        .run(conn.workspaceId ?? 1, crypto.randomUUID(), conn.name, conn.type, config, conn.password ?? null);
      return Number(r.lastInsertRowid);
    },

    "app/deleteConnection": ({ id }: { id: number }) => {
      db.prepare("delete from connections where id = ?").run(id);
    },

    "app/touchConnection": ({ id }: { id: number }) => {
      db.prepare(
        `update connections set last_used_at = datetime('now') where id = ?`,
      ).run(id);
    },

    "app/history": ({ connectionId, limit = 200 }: { connectionId?: number | null; limit?: number }) =>
      db
        .prepare(
          `select * from history where connection_id is ? order by id desc limit ?`,
        )
        .all(connectionId ?? null, limit),

    "app/addHistory": ({ entry }: { entry: HistoryEntry }) => {
      db.prepare(
        `insert into history (connection_id, sql, duration_ms, row_count, ok) values (?, ?, ?, ?, ?)`,
      ).run(
        entry.connectionId ?? null,
        entry.sql,
        entry.durationMs,
        entry.rowCount ?? null,
        entry.ok ? 1 : 0,
      );
      db.prepare(
        `delete from history where id not in (select id from history order by id desc limit 2000)`,
      ).run();
    },

    "app/clearHistory": ({ connectionId }: { connectionId?: number | null }) => {
      db.prepare("delete from history where connection_id is ?").run(
        connectionId ?? null,
      );
    },

    "app/savedQueries": ({ workspaceId }: { workspaceId?: number | null } = {}) =>
      db
        .prepare(`select * from saved_queries ${workspaceId != null ? "where workspace_id = ?" : ""} order by updated_at desc`)
        .all(...(workspaceId != null ? [workspaceId] : [])),

    "app/saveQuery": ({ query }: { query: QueryInput }) => {
      if (query.id) {
        db.prepare(
          `update saved_queries set title = ?, sql = ?, updated_at = datetime('now') where id = ?`,
        ).run(query.title, query.sql, query.id);
        return query.id;
      }
      return Number(
        db
          .prepare("insert into saved_queries (workspace_id, uid, title, sql) values (?, ?, ?, ?)")
          .run(query.workspaceId ?? 1, crypto.randomUUID(), query.title, query.sql).lastInsertRowid,
      );
    },

    "app/localHistory": ({ key, limit = 200 }: { key: unknown; limit?: number }) =>
      db.prepare("select id, title, sql, reason, created_at from local_history where key = ? order by id desc limit ?").all(String(key), limit),

    // A new version, unless the text is the same as the last one kept.
    "app/addLocalHistory": ({ key, title, sql, reason }: { key: unknown; title?: string | null; sql: unknown; reason?: string | null }) => {
      if (!key || typeof sql !== "string" || !sql.trim()) return false;
      const last = db.prepare("select sql from local_history where key = ? order by id desc limit 1").get(String(key));
      if (last?.sql === sql) return false;
      db.prepare("insert into local_history (key, title, sql, reason) values (?, ?, ?, ?)").run(String(key), title ?? null, sql, reason ?? null);
      db.prepare("delete from local_history where key = ? and id not in (select id from local_history where key = ? order by id desc limit 200)").run(String(key), String(key));
      db.prepare("delete from local_history where id not in (select id from local_history order by id desc limit 20000)").run();
      return true;
    },

    // A tab saved as a query keeps its versions under the saved query's key.
    "app/moveLocalHistory": ({ from, to }: { from: unknown; to: unknown }) => {
      db.prepare("update local_history set key = ? where key = ?").run(String(to), String(from));
    },

    "app/clearLocalHistory": ({ key }: { key: unknown }) => {
      db.prepare("delete from local_history where key = ?").run(String(key));
    },

    "app/deleteQuery": ({ id }: { id: number }) => {
      db.prepare("delete from saved_queries where id = ?").run(id);
    },
  };
}

export { open, handlers };
