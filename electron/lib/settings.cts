// The user's preferences as synced through GitHub: .graphite/settings.yml in a
// private repository. Shortcuts (profile and the keys changed in each), editor
// options and the query row limit; never secrets.
//
// The renderer owns these preferences (localStorage) and checks each value it
// applies; here they are plain data: objects whose leaves are values or arrays.
// Merging goes leaf by leaf, so two machines changing different things keep
// both; when both changed the same one, the later change wins.
import * as YAML from "yaml";

type Obj = Record<string, unknown>;
export type Settings = Obj;

export interface SettingsFile {
  updatedAt: string | null;
  settings: Settings;
}

export const SETTINGS_PATH = ".graphite/settings.yml";
const VERSION = 1;

const isObj = (v: unknown): v is Obj => v != null && typeof v === "object" && !Array.isArray(v);
const stable = (v: unknown): string =>
  Array.isArray(v) ? "[" + v.map(stable).join(",") + "]"
  : isObj(v) ? "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}"
  : JSON.stringify(v ?? null);
export const same = (a: unknown, b: unknown): boolean => stable(a) === stable(b);

/** { a: { b: 1 } } → { "a\u0000b": 1 }: one entry per leaf. */
function flatten(v: Obj, prefix = "", out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue;
    const p = prefix ? prefix + "\u0000" + k : k;
    if (isObj(x)) flatten(x, p, out);
    else out[p] = x;
  }
  return out;
}
function unflatten(flat: Record<string, unknown>): Obj {
  const out: Obj = {};
  for (const [p, v] of Object.entries(flat)) {
    const parts = p.split("\u0000");
    let o = out;
    for (const k of parts.slice(0, -1)) o = (isObj(o[k]) ? o[k] : (o[k] = {})) as Obj;
    o[parts.at(-1)!] = v;
  }
  return out;
}

/**
 * Three-way merge. base: as of the last sync here (null: never synced, and then
 * the repository wins: that's how preferences reach a new machine).
 */
export function merge(base: Settings | null, local: Settings, localAt: string | null, remote: SettingsFile | null): Settings {
  if (!remote) return local;
  const b = base && flatten(base), l = flatten(local), r = flatten(remote.settings);
  const localWins = !!localAt && (!remote.updatedAt || localAt > remote.updatedAt);
  const out: Record<string, unknown> = {};
  for (const p of new Set([...Object.keys(l), ...Object.keys(r)])) {
    let v: unknown;
    if (!b) v = p in r ? r[p] : l[p];
    else if (same(l[p], r[p]) || same(r[p], b[p])) v = l[p];
    else if (same(l[p], b[p])) v = r[p];
    else v = localWins ? l[p] : r[p];
    if (v !== undefined) out[p] = v;
  }
  return unflatten(out);
}

export function serialize(file: SettingsFile): string {
  return "# Graphite preferences: shortcuts, editor and row limit. Change them in the app.\n" +
    YAML.stringify({ graphite: VERSION, updatedAt: file.updatedAt, ...file.settings }, { lineWidth: 0 });
}

export function parse(text: string): SettingsFile {
  const raw: unknown = YAML.parse(text);
  if (!isObj(raw)) throw new Error("not a settings file");
  const { graphite: _version, updatedAt, ...settings } = raw;
  return { updatedAt: typeof updatedAt === "string" ? updatedAt : null, settings };
}
