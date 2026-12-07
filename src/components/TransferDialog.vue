<script setup lang="ts">
// Copy tables (or a query's result) from this connection to another open
// one, possibly of another engine. Missing tables are created there.
import { reactive, ref, computed, watch } from 'vue'
import type { PropType } from 'vue'
import { call } from '../lib/api'
import { startJob, toast, tableKey, useSession, store, sessionLabel } from '../lib/store'
import type { Session, TableRef } from '../lib/store'
import { t } from '../lib/i18n'
import Icon from './Icon.vue'
import Modal from './Modal.vue'


const props = defineProps({
  tables: { type: Array as PropType<TableRef[]>, default: () => [] }, // preselected [{ name, schema }]
  query: { type: String, default: '' }, // copy this query's result instead
})
const emit = defineEmits<{ close: [] }>()
const sess = useSession()

const others = computed(() => store.sessions.filter((x) => x.key !== sess.key && x.connection.caps?.sql !== false))
const all = sess.tables.filter((x) => x.type === 'table' || x.type === 'view')
const key = (x: TableRef) => `${x.schema ?? ''}.${x.name}`
const form = reactive<{
  target: Session['key'] | null
  schema: string | null
  selected: string[]
  queryTable: string
  mode: 'append' | 'truncate' | 'replace'
  create: boolean
  atomic: boolean
  busy: boolean
}>({
  target: others.value[0]?.key ?? null,
  schema: null,
  selected: props.tables.map(key),
  queryTable: 'resultado',
  mode: 'append',
  create: true,
  atomic: true,
  busy: false,
})
const filter = ref('')
const schemas = ref<string[]>([])
const targetSess = computed(() => store.sessions.find((x) => x.key === form.target))
const isQuery = computed(() => !!props.query)
const chosen = computed(() => all.filter((x) => form.selected.includes(key(x))))
const shown = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return all.filter((x) => !q || tableKey(x, sess).toLowerCase().includes(q))
})
// Tables that already exist on the other side (by name).
const existing = computed(() => new Set((targetSess.value?.tables || []).map((x) => x.name.toLowerCase())))

watch(() => form.target, async () => {
  const ts = targetSess.value
  form.schema = ts?.connection.schema ?? null
  schemas.value = []
  if (!ts || !ts.connection.caps?.schemas || ts.connection.dialect === 'sqlite') return
  schemas.value = (await call('conn/listSchemas', { sId: ts.key }).catch(() => [])).filter((s: { system?: boolean }) => !s.system).map((s: { name: string }) => s.name)
}, { immediate: true })

function setAllShown(on: boolean) {
  const keys = new Set(shown.value.map(key))
  form.selected = on ? [...new Set([...form.selected, ...keys])] : form.selected.filter((k) => !keys.has(k))
}

const canStart = computed(() => form.target && !form.busy && (isQuery.value ? form.queryTable.trim() : chosen.value.length))

async function start() {
  const replacing = form.mode === 'replace' && chosen.value.filter((x) => existing.value.has(x.name.toLowerCase()))
  if (replacing && replacing.length && !confirm(t('Apagar e recriar {n} tabela no destino?|Apagar e recriar {n} tabelas no destino?', { n: replacing.length }) + `\n\n${replacing.map((x) => x.name).join(', ')}`)) return
  form.busy = true
  try {
    const items = isQuery.value
      ? [{ query: props.query, targetTable: form.queryTable.trim(), targetSchema: form.schema }]
      : chosen.value.map((x) => ({ table: x.name, schema: x.schema ?? null, targetTable: x.name, targetSchema: form.schema }))
    await startJob(sess, 'transfer/start', { targetSId: form.target, items, mode: form.mode, create: form.create, atomic: form.atomic })
    emit('close')
  } catch (e) {
    toast(e.message, 'error', 6000)
  } finally {
    form.busy = false
  }
}
</script>

<template>
  <Modal :title="isQuery ? t('Copiar resultado para outra conexão') : t('Copiar tabelas para outra conexão')"
         :subtitle="t('De {from} para outra conexão aberta, mesmo de outro banco', { from: sessionLabel(sess) })" width="600px" @close="emit('close')">
    <div v-if="!others.length" class="tnote"><Icon name="info" :size="14" /> {{ t('Abra a conexão de destino (em outra aba ou no painel ao lado) e volte aqui.') }}</div>
    <template v-else>
      <div class="tf">
        <label>{{ t('Destino') }}</label>
        <div class="tf-row">
          <select v-model="form.target" class="input">
            <option v-for="o in others" :key="o.key" :value="o.key">{{ sessionLabel(o) }} · {{ o.connection.engine || o.connection.dialect }}{{ o.connection.database ? ` · ${o.connection.database}` : '' }}</option>
          </select>
          <select v-if="schemas.length" v-model="form.schema" class="input" :title="t('Schema de destino')">
            <option v-for="s in schemas" :key="s" :value="s">{{ s }}</option>
          </select>
        </div>
      </div>

      <div v-if="isQuery" class="tf">
        <label>{{ t('Consulta') }}</label>
        <pre class="tpre" style="max-height: 120px">{{ query }}</pre>
        <label style="margin-top: 10px">{{ t('Tabela de destino') }}</label>
        <input v-model="form.queryTable" class="input mono" spellcheck="false" />
      </div>
      <div v-else class="tf">
        <label>{{ t('Tabelas') }} <span class="count">{{ t('{n} selecionada|{n} selecionadas', { n: chosen.length }) }}</span></label>
        <div class="tpicker">
          <div class="tpicker-head">
            <input v-model="filter" class="input" :placeholder="t('Filtrar')" />
            <button class="btn ghost sm" @click="setAllShown(true)">{{ t('Marcar') }}</button>
            <button class="btn ghost sm" @click="setAllShown(false)">{{ t('Desmarcar') }}</button>
          </div>
          <div class="tpicker-list">
            <label v-for="x in shown" :key="key(x)" class="check">
              <input v-model="form.selected" type="checkbox" :value="key(x)" />
              <Icon :name="x.type === 'view' ? 'view' : 'table'" :size="12" /> {{ tableKey(x, sess) }}
              <span v-if="existing.has(x.name.toLowerCase())" class="tbadge" :title="t('Já existe no destino')">{{ t('existe') }}</span>
            </label>
          </div>
        </div>
      </div>

      <div class="tf">
        <label>{{ t('Se a tabela já existir') }}</label>
        <div class="tseg">
          <button :class="{ on: form.mode === 'append' }" @click="form.mode = 'append'">{{ t('Acrescentar linhas') }}</button>
          <button :class="{ on: form.mode === 'truncate' }" @click="form.mode = 'truncate'">{{ t('Apagar linhas e copiar') }}</button>
          <button :class="{ on: form.mode === 'replace' }" @click="form.mode = 'replace'">{{ t('Recriar a tabela') }}</button>
        </div>
      </div>
      <div class="topts">
        <label class="check"><input v-model="form.create" type="checkbox" /> {{ t('Criar tabelas que faltam') }}</label>
        <label class="check" :title="t('Cada tabela vai inteira ou não vai')"><input v-model="form.atomic" type="checkbox" /> {{ t('Uma transação por tabela') }}</label>
      </div>
      <p class="muted" style="font-size: 12px; margin: 0">{{ t('Tipos são convertidos entre bancos; índices e chaves estrangeiras não são copiados.') }}</p>
    </template>

    <template #foot>
      <span class="grow" />
      <button class="btn" @click="emit('close')">{{ t('Cancelar') }}</button>
      <button class="btn primary" :disabled="!canStart" @click="start"><Icon name="transfer" :size="13" /> {{ t('Copiar') }}</button>
    </template>
  </Modal>
</template>
