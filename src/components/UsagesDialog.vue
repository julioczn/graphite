<script setup lang="ts">
// Where a table, view or function is used: views, functions, procedures and
// triggers of the database whose code mentions it, plus saved queries.
import { ref, onMounted } from 'vue'
import { call } from '../lib/api'
import { useSession, openObjectSource, openTableTab, newQueryTab, toast } from '../lib/store'
import { activeId } from '../lib/workspaces'
import { t } from '../lib/i18n'
import Icon from './Icon.vue'
import Modal from './Modal.vue'

const props = defineProps({ name: { type: String, required: true }, schema: { type: String, default: null } })
const emit = defineEmits<{ close: [] }>()
const sess = useSession()

const loading = ref(true)
interface Usage {
  kind: string
  name: string
  schema?: string | null
  id?: number
  args?: string | null
  table?: string | null
  line?: string
}
interface UsagesResult {
  objects: Usage[]
  saved: Usage[]
  error?: string
}

const result = ref<UsagesResult | null>(null)
const KIND: Record<string, string> = { view: t('view'), matview: t('view materializada'), function: t('função'), procedure: t('procedure'), trigger: t('trigger'), event: t('evento'), package: t('pacote'), macro: t('macro'), saved: t('consulta salva') }
const ICON: Record<string, string> = { view: 'view', matview: 'matview', function: 'fn', procedure: 'fn', trigger: 'trigger', event: 'calendar', package: 'package', macro: 'fn', saved: 'bookmark' }

onMounted(async () => {
  try {
    result.value = await call('objects/usages', { sId: sess.key, name: props.name, schema: props.schema, workspaceId: activeId() })
  } catch (e) {
    result.value = { objects: [], saved: [], error: e.message }
  } finally {
    loading.value = false
  }
})

async function open(u: Usage) {
  if (u.kind === 'saved') {
    const q = (await call('app/savedQueries', { workspaceId: activeId() })).find((x: { id: number }) => x.id === u.id)
    if (!q) return toast(t('Consulta não encontrada'), 'error')
    newQueryTab(sess, q.sql, q.title, q.id)
  } else if (u.kind === 'matview') {
    openTableTab(sess, { name: u.name, schema: u.schema, type: 'view' })
  } else openObjectSource(sess, u)
  emit('close')
}
const label = (u: Usage) => (u.args !== undefined && u.args !== null && (u.kind === 'function' || u.kind === 'procedure') ? `${u.name}(${u.args})` : u.name)
</script>

<template>
  <Modal :title="t('Usos de {name}', { name })" :subtitle="t('Código no banco (views, funções, procedures, triggers) e consultas salvas que citam esse nome')" width="680px" @close="emit('close')">
    <div v-if="loading" class="muted">{{ t('Procurando…') }}</div>
    <template v-else>
      <div v-if="result!.error" class="tnote"><Icon name="alert" :size="14" /> {{ t('Não deu para ler o código do banco: {error}', { error: result!.error }) }}</div>
      <div v-if="!result!.objects.length && !result!.saved.length" class="tnote"><Icon name="info" :size="14" /> {{ t('Nenhum uso encontrado.') }}</div>
      <div v-else class="list">
        <button v-for="(u, i) in [...result!.objects, ...result!.saved]" :key="i" class="use" @click="open(u)">
          <Icon :name="ICON[u.kind] || 'code'" :size="14" />
          <div class="txt">
            <div class="head"><b>{{ label(u) }}</b> <span class="tbadge">{{ KIND[u.kind] || u.kind }}</span><span v-if="u.table" class="muted"> {{ t('em {table}', { table: u.table }) }}</span></div>
            <code v-if="u.line">{{ u.line }}</code>
          </div>
        </button>
      </div>
      <p class="muted small">{{ t('A busca é por nome, em texto: confira cada resultado antes de mudar algo.') }}</p>
    </template>
    <template #foot>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Fechar') }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.list { display: flex; flex-direction: column; gap: 4px; max-height: 420px; overflow: auto; }
.use { display: flex; gap: 10px; align-items: flex-start; width: 100%; padding: 8px 10px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--surface-2); color: var(--fg-2); text-align: left; cursor: pointer; }
.use:hover { background: var(--sel-2); color: var(--fg); }
.use .icon { margin-top: 2px; color: var(--fg-3); }
.txt { min-width: 0; flex: 1; }
.head { display: flex; gap: 6px; align-items: center; font-size: 12.5px; }
code { display: block; margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11.5px var(--mono); color: var(--fg-3); }
.small { font-size: 12px; margin: 10px 0 0; }
</style>
