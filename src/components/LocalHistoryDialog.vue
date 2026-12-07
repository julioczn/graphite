<script setup lang="ts">
// Local history of a query tab: versions of its SQL kept on this machine
// (on run, on save and while typing). Pick one to see what changed against
// the editor and put it back.
import { ref, computed, onMounted } from 'vue'
import { call } from '../lib/api'
import { t, intl } from '../lib/i18n'
import { lineDiff } from '../lib/sqlTools'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const props = defineProps({ historyKey: String, current: String, title: String })
const emit = defineEmits<{ close: []; restore: [sql: string] }>()

interface Version { id: number; title: string | null; sql: string; reason: string | null; created_at: string }

const items = ref<Version[]>([])
const loading = ref(true)
const sel = ref(0)
onMounted(async () => {
  items.value = await call('app/localHistory', { key: props.historyKey }).catch(() => [])
  loading.value = false
})
const REASON: Record<string, string> = { run: t('executada'), save: t('salva'), edit: t('editando'), restore: t('antes de restaurar') }
const when = (ts: string) => new Date(ts.replace(' ', 'T') + 'Z').toLocaleString(intl(), { dateStyle: 'short', timeStyle: 'medium' })
const chosen = computed(() => items.value[sel.value])
// Old version → what the editor has now.
const diff = computed(() => (chosen.value ? lineDiff(chosen.value.sql, props.current!) : []))
const same = computed(() => chosen.value && chosen.value.sql === props.current)
const stats = computed(() => ({ add: diff.value.filter((d) => d.op === '+').length, del: diff.value.filter((d) => d.op === '-').length }))
</script>

<template>
  <Modal :title="t('Histórico local')" :subtitle="t('Versões de “{title}” guardadas nesta máquina', { title })" width="980px" @close="emit('close')">
    <div v-if="loading" class="muted">{{ t('carregando…') }}</div>
    <div v-else-if="!items.length" class="tnote"><Icon name="info" :size="14" /> {{ t('Ainda não há versões: elas são guardadas ao executar, salvar e enquanto você edita.') }}</div>
    <div v-else class="lh">
      <div class="list">
        <button v-for="(h, i) in items" :key="h.id" class="ver" :class="{ on: sel === i }" @click="sel = i">
          <span class="w">{{ when(h.created_at) }}</span>
          <span class="r">{{ REASON[h.reason!] || h.reason || '' }}</span>
        </button>
      </div>
      <div class="diff">
        <div class="dhead">
          <span v-if="same" class="muted">{{ t('Igual ao editor') }}</span>
          <span v-else class="muted">{{ t('Desta versão para o editor: +{add} −{del} linhas', stats) }}</span>
        </div>
        <pre><div v-for="(d, i) in diff" :key="i" :class="['ln', d.op === '+' ? 'add' : d.op === '-' ? 'del' : '']"><span class="m">{{ d.op === '=' ? ' ' : d.op === '+' ? '+' : '−' }}</span>{{ d.text || ' ' }}</div></pre>
      </div>
    </div>
    <template #foot>
      <span class="muted small">{{ t('− só nesta versão · + só no editor') }}</span>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Fechar') }}</button>
      <button class="btn primary" :disabled="!chosen || same" @click="emit('restore', chosen!.sql)"><Icon name="undo" :size="13" /> {{ t('Restaurar esta versão') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.lh { display: grid; grid-template-columns: 220px 1fr; gap: 12px; height: 60vh; }
.list { overflow: auto; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-1); padding: 4px; }
.ver { display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%; padding: 6px 10px; border: 0; border-radius: 6px; background: transparent; color: var(--fg-2); cursor: pointer; text-align: left; }
.ver:hover { background: var(--sel-2); }
.ver.on { background: var(--surface-5); color: var(--fg); }
.w { font: 12px var(--mono); }
.r { font-size: 11px; color: var(--fg-4); }
.diff { display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--line-2); border-radius: 8px; background: var(--bg); overflow: hidden; }
.dhead { padding: 6px 10px; border-bottom: 1px solid var(--line-2); font-size: 12px; }
pre { flex: 1; margin: 0; overflow: auto; padding: 6px 0; font: 12px/1.55 var(--mono); color: var(--fg-3); user-select: text; }
.ln { padding: 0 10px; white-space: pre; }
.ln .m { display: inline-block; width: 16px; color: var(--fg-4); user-select: none; }
.ln.add { background: rgba(255, 255, 255, 0.08); color: var(--fg); }
.ln.del { color: var(--fg-4); text-decoration: line-through; text-decoration-color: rgba(255, 255, 255, 0.25); }
.small { font-size: 12px; }
</style>
