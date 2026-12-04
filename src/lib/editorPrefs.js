// Editor preferences kept on this machine: Vim key bindings and lint hints.
import { reactive, watch } from 'vue'

const KEY = 'graphite.editor'
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}')
  } catch {
    return {}
  }
})()

export const editorPrefs = reactive({ vim: false, lint: true, ...saved })
watch(editorPrefs, (v) => localStorage.setItem(KEY, JSON.stringify(v)), { deep: true })
