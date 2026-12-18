// Keyboard shortcut profiles: Graphite's own keys, or the ones people already
// know from another client. Picked in the shortcuts dialog, kept on this machine.
//
// Keys use CodeMirror's syntax ("Mod-Shift-Enter"; Mod is Cmd on macOS, Ctrl
// elsewhere; "Mod-k Mod-c" is a sequence, editor only). A profile lists just
// what differs. Its keys win; Graphite's keep working where they are still free.
import { reactive, computed, watch } from 'vue'
import { isMac, isWindows, key } from './keys'

// Where a shortcut works: anywhere, in the SQL editor or in a table tab. The
// last two are never on screen together, so they may share keys.
type Scope = 'app' | 'editor' | 'table'
export type Platform = 'mac' | 'win' | 'linux'
// One key everywhere, or per platform (null: none there).
type Key = string | ({ key: string } & { [P in Platform]?: string | null })

interface Action {
  scope: Scope
  keys: Key[]
  also?: Key[] // accepted too, but not shown
}

const action = (scope: Scope, keys: Key[] = [], also?: Key[]): Action => ({ scope, keys, also })

export const ACTIONS = {
  quickSearch: action('app', ['Mod-p', 'Mod-k'], ['Mod-Shift-p']),
  newQuery: action('app', ['Mod-t']),
  closeTab: action('app', ['Mod-w'], ['Mod-Shift-w']),
  nextTab: action('app', ['Ctrl-Tab'], ['Mod-Tab']),
  prevTab: action('app', ['Ctrl-Shift-Tab'], ['Mod-Shift-Tab']),
  toggleSidebar: action('app', ['Mod-b'], ['Mod-Shift-b']),
  commit: action('app'),
  rollback: action('app'),

  refresh: action('table'),

  run: action('editor', ['Mod-Enter']),
  runCurrent: action('editor', ['Mod-Shift-Enter']),
  runHere: action('editor'), // the selection, or the statement under the cursor
  save: action('editor', ['Mod-s']),
  explain: action('editor', ['Mod-e']),
  format: action('editor', ['Shift-Alt-f']),
  rename: action('editor', ['F2']),

  // Already in CodeMirror's keymaps: listed so profiles can move them.
  comment: action('editor', ['Mod-/']),
  find: action('editor', ['Mod-f']),
  findNext: action('editor', ['Mod-g']),
  nextOccurrence: action('editor', ['Mod-d']),
  moveLineUp: action('editor', ['Alt-ArrowUp']),
  moveLineDown: action('editor', ['Alt-ArrowDown']),
  duplicateLineUp: action('editor', ['Shift-Alt-ArrowUp']),
  duplicateLineDown: action('editor', ['Shift-Alt-ArrowDown']),
  redo: action('editor', [{ key: 'Mod-y', mac: 'Mod-Shift-z' }]),
  // Only in some profiles.
  commentLines: action('editor'),
  uncommentLines: action('editor'),
  deleteLine: action('editor'),
  expandSelection: action('editor'),
  prevStatement: action('editor'),
  nextStatement: action('editor'),
} satisfies Record<string, Action>

export type ActionId = keyof typeof ACTIONS
export const actionIds = Object.keys(ACTIONS) as ActionId[]

interface Profile {
  name: string
  keys: { [A in ActionId]?: Key[] }
  off?: Key[] // keys that mean something else there: better nothing than a surprise
}

export const PROFILES = {
  graphite: { name: 'Graphite', keys: {} },
  // dbeaver/dbeaver plugin.xml files, plus the Eclipse defaults it inherits.
  dbeaver: {
    name: 'DBeaver',
    keys: {
      runHere: ['Mod-Enter'],
      run: ['Alt-x'],
      explain: ['Mod-Shift-e'],
      format: ['Mod-Shift-f'],
      rename: ['Mod-F2'],
      deleteLine: ['Mod-d'],
      duplicateLineUp: ['Mod-Alt-ArrowUp'],
      duplicateLineDown: ['Mod-Alt-ArrowDown'],
      prevStatement: ['Alt-ArrowUp'],
      nextStatement: ['Alt-ArrowDown'],
      newQuery: ['Mod-]', 'Mod-F3'],
      nextTab: [{ key: 'Mod-PageDown', mac: 'Ctrl-PageDown' }],
      prevTab: [{ key: 'Mod-PageUp', mac: 'Ctrl-PageUp' }],
      quickSearch: ['Mod-Shift-d'],
      refresh: ['F5'],
      commit: [{ key: 'Ctrl-4', win: 'Ctrl-Alt-Shift-k' }],
      rollback: [{ key: 'Ctrl-8', win: 'Ctrl-Alt-Shift-r' }],
    },
  },
  // mysql/mysql-workbench res/wbdata/main_menu.xml
  workbench: {
    name: 'MySQL Workbench',
    keys: {
      runCurrent: ['Mod-Enter'],
      run: ['Mod-Shift-Enter'],
      explain: ['Mod-Alt-x'],
      format: ['Mod-b'],
      nextTab: ['Ctrl-Tab', 'Ctrl-Shift-PageDown'],
      prevTab: ['Ctrl-Shift-Tab', 'Ctrl-Shift-PageUp'],
    },
  },
  // JetBrains' predefined Windows and macOS keymaps.
  datagrip: {
    name: 'DataGrip',
    keys: {
      runHere: ['Mod-Enter'],
      format: ['Mod-Alt-l'],
      rename: ['Shift-F6'],
      deleteLine: [{ key: 'Mod-y', mac: 'Mod-Backspace' }],
      redo: ['Mod-Shift-z'],
      duplicateLineDown: ['Mod-d'],
      moveLineUp: ['Shift-Alt-ArrowUp'],
      moveLineDown: ['Shift-Alt-ArrowDown'],
      nextOccurrence: [{ key: 'Alt-j', mac: 'Ctrl-g' }],
      expandSelection: [{ key: 'Mod-w', mac: 'Alt-ArrowUp' }],
      newQuery: [{ key: 'Mod-Shift-q', mac: null }], // Cmd+Shift+Q logs out of macOS
      closeTab: [{ key: 'Mod-F4', mac: 'Mod-w' }],
      nextTab: [{ key: 'Alt-ArrowRight', mac: 'Mod-Shift-]' }],
      prevTab: [{ key: 'Alt-ArrowLeft', mac: 'Mod-Shift-[' }],
      refresh: [{ key: 'Mod-F5', mac: 'Mod-r' }],
    },
  },
  // learn.microsoft.com/ssms/sql-server-management-studio-keyboard-shortcuts
  ssms: {
    name: 'SQL Server Management Studio',
    keys: {
      run: ['F5'],
      explain: ['Mod-l'],
      commentLines: ['Mod-k Mod-c'],
      uncommentLines: ['Mod-k Mod-u'],
      moveLineDown: ['Shift-Alt-t'],
      newQuery: ['Mod-n'],
      closeTab: ['Mod-F4'],
      toggleSidebar: ['F8'],
      refresh: ['F5'],
    },
    off: ['Mod-w', 'Mod-Shift-w'], // Ctrl+W selects the word there
  },
} satisfies Record<string, Profile>

export type ProfileId = keyof typeof PROFILES
export const profiles = (Object.keys(PROFILES) as ProfileId[]).map((id) => ({ id, name: PROFILES[id].name }))

const forPlatform = (keys: Key[], p: Platform) =>
  keys.map((k) => (typeof k === 'string' ? k : k[p] !== undefined ? k[p] : k.key)).filter((k) => k != null)

const overlap = (a: Scope, b: Scope) => a === b || a === 'app' || b === 'app'

// The same stroke written the same way, whatever the platform or modifier order.
function canonical(stroke: string, p: Platform) {
  const mods = stroke.split(/-(?!$)/)
  const k = mods.pop()!
  return [...mods.map((m) => (m === 'Mod' ? (p === 'mac' ? 'Cmd' : 'Ctrl') : m)).sort(), k].join('-')
}

export interface Binding {
  shown: string[]
  all: string[]
  own: string[] // set by the profile
}

/** Every action's keys in a profile: each key ends up with one action per place. */
export function resolve(id: ProfileId, p: Platform): Record<ActionId, Binding> {
  const profile: Profile = PROFILES[id]
  const taken: { key: string; scope: Scope; by: ActionId | null }[] = []
  // A sequence takes its first stroke.
  const first = (k: string) => canonical(k.split(' ')[0], p)
  for (const k of forPlatform(profile.off || [], p)) taken.push({ key: first(k), scope: 'app', by: null })
  for (const a of actionIds)
    for (const k of forPlatform(profile.keys[a] || [], p)) taken.push({ key: first(k), scope: ACTIONS[a].scope, by: a })

  return Object.fromEntries(actionIds.map((a) => {
    const def: Action = ACTIONS[a]
    const own = forPlatform(profile.keys[a] || [], p)
    const free = (k: string) => !taken.some((x) => x.key === first(k) && overlap(x.scope, def.scope))
    const shown = [...own, ...forPlatform(def.keys, p).filter(free)]
    return [a, { own, shown, all: [...shown, ...forPlatform(def.also || [], p).filter(free)] }]
  })) as Record<ActionId, Binding>
}

// --- the profile in use ------------------------------------------------------
const KEY = 'graphite.keymap'
const isProfile = (id: string | null): id is ProfileId => !!id && Object.hasOwn(PROFILES, id)
const saved = (() => {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
})()

export const keymapPrefs = reactive<{ profile: ProfileId }>({ profile: isProfile(saved) ? saved : 'graphite' })
watch(() => keymapPrefs.profile, (id) => localStorage.setItem(KEY, id))

const platform: Platform = isMac ? 'mac' : isWindows ? 'win' : 'linux'
export const bindings = computed(() => resolve(keymapPrefs.profile, platform))

const SHIFTED: Record<string, string> = { '[': '{', ']': '}' }

function pressed(e: KeyboardEvent, stroke: string) {
  const mods = stroke.split(/-(?!$)/)
  const k = mods.pop()!
  const has = (m: string) => mods.includes(m)
  // Mod takes Ctrl or Cmd on every platform, as the app always has.
  if (has('Mod') ? !(e.ctrlKey || e.metaKey) : e.ctrlKey !== has('Ctrl') || e.metaKey) return false
  if (e.shiftKey !== has('Shift') || e.altKey !== has('Alt')) return false
  if (e.key.toLowerCase() === k.toLowerCase() || (e.shiftKey && e.key === SHIFTED[k])) return true
  // Alt and Shift change the character: go by the physical key.
  if (/^\d$/.test(k)) return e.code === `Digit${k}`
  return e.altKey && /^[a-z]$/.test(k) && e.code === `Key${k.toUpperCase()}`
}

/** The action a key press means outside the SQL editor (which has its own keymap). */
export function actionFor(e: KeyboardEvent, scope: 'app' | 'table'): ActionId | undefined {
  if (e.getModifierState('AltGraph')) return // typing a character
  return actionIds.find((a) => ACTIONS[a].scope === scope && bindings.value[a].all.some((k) => pressed(e, k)))
}

// --- labels --------------------------------------------------------------------
const NAMES: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', PageUp: 'PgUp', PageDown: 'PgDn', Backspace: '⌫' }
const MODS: Record<string, string> = { Mod: 'mod', Ctrl: 'ctrl', Shift: 'shift', Alt: 'alt', Enter: 'enter' }
const labels = (stroke: string) => stroke.split(/-(?!$)/).map((k) => key(MODS[k] ?? NAMES[k] ?? k))

/** Keys of an action to show one by one: [['Ctrl', 'P'], ['Ctrl', 'K']]. */
export const combos = (a: ActionId) => bindings.value[a].shown.map((k) => k.split(' ').flatMap(labels))

/** Its main shortcut as text ("Ctrl+Enter"), or '' when it has none. */
export const keyHint = (a: ActionId) =>
  (bindings.value[a].shown[0] ?? '').split(' ').filter(Boolean).map((s) => labels(s).join(isMac ? '' : '+')).join(' ')

/** "Run (Ctrl+Enter)", or just "Run". */
export const withHint = (text: string, a: ActionId) => (keyHint(a) ? `${text} (${keyHint(a)})` : text)

/** What "run the current statement" answers to: some profiles run the selection first. */
export const currentAction = computed<ActionId>(() => (bindings.value.runHere.shown.length ? 'runHere' : 'runCurrent'))
