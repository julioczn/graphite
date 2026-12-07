// Editor preferences kept on this machine: Vim key bindings and lint hints.
import { reactive, watch } from 'vue'

export interface EditorPrefs {
  vim: boolean
  lint: boolean
}

const KEY = 'graphite.editor'
const saved: Partial<EditorPrefs> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}')
  } catch {
    return {}
  }
})()

export const editorPrefs = reactive<EditorPrefs>({ vim: false, lint: true, ...saved })
watch(editorPrefs, (v) => localStorage.setItem(KEY, JSON.stringify(v)), { deep: true })
