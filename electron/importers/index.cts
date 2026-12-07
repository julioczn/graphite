// Import saved connections (and saved queries, when the tool has them) from
// other database tools. detect() looks where each tool keeps its data on this
// machine; readFile() accepts a file the user picks (an export, or the tool's
// own file copied from another machine). Results stay here, passwords
// included; the window gets a preview without them and refers to the result
// by a token when it imports.
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { exists, t } from "./common.cts";
import type { Importer, ImportResult, ImportedConnection, ImportedConfig, ImportedQuery } from "./common.cts";
import dbeaver from "./dbeaver.cts";
import datagrip from "./datagrip.cts";
import beekeeper from "./beekeeper.cts";
import tableplus from "./tableplus.cts";
import navicat from "./navicat.cts";
import pgadmin from "./pgadmin.cts";
import workbench from "./workbench.cts";
import heidisql from "./heidisql.cts";
import sequelace from "./sequelace.cts";
import dbgate from "./dbgate.cts";
import compass from "./compass.cts";
import redisinsight from "./redisinsight.cts";
import vscode from "./vscode.cts";

const IMPORTERS: Importer[] = [
  dbeaver,
  datagrip,
  beekeeper,
  tableplus,
  navicat,
  pgadmin,
  workbench,
  heidisql,
  sequelace,
  dbgate,
  compass,
  redisinsight,
  vscode,
];

/** A file read, kept here (passwords included) under a token. */
interface ReadSession {
  tool: string;
  label: string;
  path: string;
  connections: ImportedConnection[];
  queries: ImportedQuery[];
  warnings: string[];
}

/** What the window sees of a connection. */
export interface ConnectionPreview {
  i: number;
  name: string;
  type: string;
  config: ImportedConfig | null;
  folder: string;
  hasPassword: boolean;
  passwordElsewhere: boolean;
  skip: string | null;
  notes: string[];
}

/** What the window sees of a file read: no passwords. */
export interface ImportPreview {
  token: string;
  tool: string;
  label: string;
  path: string;
  warnings: string[];
  queries: { title: string; lines: number }[];
  connections: ConnectionPreview[];
}

/** What the window picked to import. */
export interface TakeOptions {
  picks: number[];
  withPasswords?: boolean;
  withQueries?: boolean;
}

/** The chosen connections, with passwords, for app/importTool. */
export interface TakeResult {
  label: string;
  connections: { name: string; type: string; config: ImportedConfig | undefined; password: string; sshSecret: string }[];
  queries: ImportedQuery[];
}

const sessions = new Map<string, ReadSession>(); // token → { tool, label, path, connections, queries }

function remember(imp: Importer, file: string, result: ImportResult): ImportPreview {
  const token = crypto.randomUUID();
  const r: ReadSession = { tool: imp.id, label: result.label || imp.label, path: file, connections: result.connections || [], queries: result.queries || [], warnings: result.warnings || [] };
  sessions.set(token, r);
  if (sessions.size > 20) sessions.delete(sessions.keys().next().value!);
  return preview(token, r);
}

// What the window sees: no passwords.
function preview(token: string, r: ReadSession): ImportPreview {
  return {
    token,
    tool: r.tool,
    label: r.label,
    path: r.path,
    warnings: r.warnings,
    queries: r.queries.map((q) => ({ title: q.title, lines: String(q.sql).split("\n").length })),
    connections: r.connections.map((c, i) => ({
      i,
      name: c.name,
      type: c.type,
      config: c.config || null,
      folder: c.folder || "",
      hasPassword: !!c.password,
      passwordElsewhere: !!c.passwordElsewhere,
      skip: c.skip || null,
      notes: c.notes || [],
    })),
  };
}

async function candidatesOf(imp: Importer): Promise<string[]> {
  try {
    return [...new Set(await imp.candidates())];
  } catch {
    return [];
  }
}

// Every tool found on this machine, already read.
async function detect(): Promise<ImportPreview[]> {
  const found: ImportPreview[] = [];
  await Promise.all(
    IMPORTERS.map(async (imp) => {
      for (const file of await candidatesOf(imp)) {
        if (!(await exists(file))) continue;
        try {
          const p = remember(imp, file, await imp.read(file));
          if (p.connections.length || p.queries.length) found.push(p);
        } catch {
          // unreadable or a different format: not offered
        }
      }
    }),
  );
  const order = IMPORTERS.map((i) => i.id);
  return found.sort((a, b) => order.indexOf(a.tool) - order.indexOf(b.tool));
}

// A file the user picked: find which tool wrote it.
async function readFile(file: string): Promise<ImportPreview> {
  const fh = await fs.open(file, "r");
  let head: Buffer;
  try {
    const buf = Buffer.alloc(64 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    head = buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
  const text = head.toString("utf8");
  const errors: unknown[] = [];
  for (const imp of IMPORTERS) {
    let ok = false;
    try {
      ok = imp.match(file, head, text);
    } catch {}
    if (!ok) continue;
    try {
      return remember(imp, file, await imp.read(file));
    } catch (e) {
      errors.push(e);
    }
  }
  if (errors.length) throw errors[0];
  throw new Error(t("Não reconheci este arquivo. Formatos aceitos: {list}.", { list: formats().join(", ") }));
}

const formats = (): string[] => IMPORTERS.flatMap((i) => i.formats || [i.label]);

// The chosen connections, with passwords, for the import itself.
function take(token: string, { picks, withPasswords, withQueries }: TakeOptions): TakeResult {
  const r = sessions.get(token);
  if (!r) throw new Error(t("A leitura expirou. Abra a importação de novo."));
  const chosen = new Set(picks);
  return {
    label: r.label,
    connections: r.connections
      .filter((c, i) => chosen.has(i) && !c.skip)
      .map((c) => ({ name: c.name, type: c.type, config: c.config, password: withPasswords ? c.password || "" : "", sshSecret: withPasswords ? c.sshSecret || "" : "" })),
    queries: withQueries ? r.queries : [],
  };
}

export { detect, readFile, take, formats, IMPORTERS };
