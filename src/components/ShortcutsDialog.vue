<script setup lang="ts">
// Every keyboard shortcut, grouped by where it works. Opened from the keyboard
// button (activity bar / connection screen) or Mod+Shift+/ ("Mod+?").
// "Personalizar" lists the actions one by one, to change their keys.
import { ref, computed, onBeforeUnmount } from 'vue'
import { store } from '../lib/store'
import { workspaces } from '../lib/workspaces'
import { settingsSync } from '../lib/settingsSync'
import { t } from '../lib/i18n'
import { key, isMac } from '../lib/keys'
import { ACTIONS, actionIds, addKey, bindings, combos, customized, keyLabels, keymapPrefs, profiles, refusal, removeKey, resetKeys, strokeOf } from '../lib/keymaps'
import type { ActionId } from '../lib/keymaps'
import Modal from './Modal.vue'
import Icon from './Icon.vue'

// Each combo is a list of keys (shown as kbd); `or` lists alternatives. Actions
// the shortcut profile leaves without a key aren't listed.
const all = computed(() => [
  {
    title: t('Geral'),
    items: [
      { keys: combos('quickSearch'), label: t('Busca rápida: tabelas, views e consultas salvas') },
      { keys: combos('newQuery'), label: t('Nova consulta') },
      { keys: combos('closeTab'), label: t('Fechar a aba') },
      { keys: [...combos('nextTab'), ...combos('prevTab')], label: t('Próxima / aba anterior') },
      { keys: combos('toggleSidebar'), label: t('Mostrar ou esconder a barra lateral') },
      { keys: combos('refresh'), label: t('Recarregar a tabela aberta') },
      { keys: combos('commit'), label: t('Commit da transação aberta') },
      { keys: combos('rollback'), label: t('Rollback da transação aberta') },
      { keys: [['mod', 'shift', '?']], label: t('Esta lista de atalhos') },
    ],
  },
  {
    title: t('Conexões'),
    items: [
      { keys: [['mod', '\\']], label: t('Lado a lado: duas conexões ao mesmo tempo') },
      { keys: [['mod', 'alt', '←'], ['mod', 'alt', '→']], label: t('Ir para o painel da esquerda / direita') },
      { keys: [[t('botão do meio')]], label: t('Na aba de uma conexão ou consulta: fecha') },
      { keys: [['Esc']], label: t('Na tela de conexão aberta por cima: volta') },
    ],
  },
  {
    title: t('Editor SQL'),
    items: [
      { keys: combos('run'), label: t('Executar tudo, ou só a seleção') },
      { keys: combos('runHere'), label: t('Executar a seleção, ou a instrução sob o cursor') },
      { keys: combos('runCurrent'), label: t('Executar a instrução sob o cursor') },
      { keys: combos('save'), label: t('Salvar a consulta') },
      { keys: combos('explain'), label: t('Plano de execução da instrução atual') },
      { keys: combos('format'), label: t('Formatar SQL (a seleção ou o script)') },
      { keys: combos('rename'), label: t('Renomear: seleciona todos os usos do nome sob o cursor') },
      { keys: [['ctrl', 'Space']], label: t('Autocompletar tabelas, colunas e snippets') },
      { keys: [['Tab'], ['shift', 'Tab']], label: t('Snippet: próximo / campo anterior (Esc sai)') },
      { keys: [...combos('commentLines'), ...combos('uncommentLines'), ...combos('comment')], label: t('Comentar / descomentar linhas') },
      { keys: [...combos('find'), ...combos('findNext')], label: t('Localizar / próxima ocorrência') },
      { keys: combos('nextOccurrence'), label: t('Selecionar a próxima ocorrência') },
      { keys: combos('expandSelection'), label: t('Expandir a seleção') },
      { keys: [...combos('prevStatement'), ...combos('nextStatement')], label: t('Ir para a instrução anterior / próxima') },
      { keys: [...combos('moveLineUp'), ...combos('moveLineDown')], label: t('Mover a linha') },
      { keys: [...combos('duplicateLineUp'), ...combos('duplicateLineDown')], label: t('Duplicar a linha') },
      { keys: combos('deleteLine'), label: t('Apagar a linha') },
      { keys: [['mod', 'Z'], ...combos('redo')], label: t('Desfazer / refazer') },
    ],
  },
  {
    title: t('Grade de resultados'),
    items: [
      { keys: [['←', '↑', '↓', '→'], ['Tab']], label: t('Mover a célula selecionada') },
      { keys: [['PgUp'], ['PgDn']], label: t('Uma página acima / abaixo') },
      { keys: [['Home'], ['End']], label: t('Primeira / última coluna') },
      { keys: [['mod', 'Home'], ['mod', 'End']], label: t('Primeira / última linha') },
      { keys: [['enter'], ['F2']], label: t('Editar a célula (Enter grava, Esc cancela)') },
      { keys: [['del']], label: t('Definir NULL; no nº da linha, marcar para excluir') },
      { keys: [['shift', t('clique')], ['shift', '↑', '↓', '←', '→']], label: t('Estender a seleção (células, ou linhas pelo nº da linha)') },
      { keys: [['mod', 'A']], label: t('Selecionar todas as linhas') },
      { keys: [['mod', 'C']], label: t('Copiar a célula, a linha ou a seleção (cola em planilhas)') },
      { keys: [['Esc']], label: t('Limpar a seleção') },
    ],
  },
  {
    title: t('Listas e assistente'),
    items: [
      { keys: [['↑'], ['↓'], ['enter']], label: t('Escolher na busca rápida, snippets, schemas e menus') },
      { keys: [['enter']], label: t('Assistente de AI: enviar a mensagem') },
      { keys: [['shift', 'enter']], label: t('Assistente de AI: nova linha') },
      { keys: [['enter']], label: t('Diagrama ER: centralizar a tabela encontrada') },
    ],
  },
])

const groups = computed(() => all.value.map((g) => ({ ...g, items: g.items.filter((i) => i.keys.length) })))

const q = ref('')
const shown = computed(() => {
  const s = q.value.trim().toLowerCase()
  if (!s) return groups.value
  return groups.value
    .map((g) => ({ ...g, items: g.items.filter((i) => i.label.toLowerCase().includes(s) || g.title.toLowerCase().includes(s)) }))
    .filter((g) => g.items.length)
})

// --- changing keys -------------------------------------------------------------
const editing = ref(false)
const LABELS = computed<Record<ActionId, string>>(() => ({
  quickSearch: t('Busca rápida: tabelas, views e consultas salvas'),
  newQuery: t('Nova consulta'),
  closeTab: t('Fechar a aba'),
  nextTab: t('Próxima aba'),
  prevTab: t('Aba anterior'),
  toggleSidebar: t('Mostrar ou esconder a barra lateral'),
  commit: t('Commit da transação aberta'),
  rollback: t('Rollback da transação aberta'),
  refresh: t('Recarregar a tabela aberta'),
  run: t('Executar tudo, ou só a seleção'),
  runHere: t('Executar a seleção, ou a instrução sob o cursor'),
  runCurrent: t('Executar a instrução sob o cursor'),
  save: t('Salvar a consulta'),
  explain: t('Plano de execução da instrução atual'),
  format: t('Formatar SQL (a seleção ou o script)'),
  rename: t('Renomear: seleciona todos os usos do nome sob o cursor'),
  comment: t('Comentar ou descomentar'),
  commentLines: t('Comentar linhas'),
  uncommentLines: t('Descomentar linhas'),
  find: t('Localizar'),
  findNext: t('Próxima ocorrência'),
  nextOccurrence: t('Selecionar a próxima ocorrência'),
  moveLineUp: t('Mover a linha para cima'),
  moveLineDown: t('Mover a linha para baixo'),
  duplicateLineUp: t('Duplicar a linha para cima'),
  duplicateLineDown: t('Duplicar a linha para baixo'),
  redo: t('Refazer'),
  deleteLine: t('Apagar a linha'),
  expandSelection: t('Expandir a seleção'),
  prevStatement: t('Ir para a instrução anterior'),
  nextStatement: t('Ir para a próxima instrução'),
}))
const editGroups = computed(() => [
  { title: t('Geral'), scopes: ['app', 'table'] },
  { title: t('Editor SQL'), scopes: ['editor'] },
].map((g) => ({
  title: g.title,
  items: actionIds
    .filter((a) => g.scopes.includes(ACTIONS[a].scope))
    .map((a) => ({ id: a, label: LABELS.value[a], keys: bindings.value[a].shown, mine: Object.hasOwn(customized.value, a) }))
    .filter((i) => !q.value.trim() || i.label.toLowerCase().includes(q.value.trim().toLowerCase())),
})).filter((g) => g.items.length))
const changes = computed(() => Object.keys(customized.value).length)

// One action at a time listens for keys; a note under it says what happened.
const recording = ref<ActionId | null>(null)
const note = ref<{ id: ActionId; text: string; error?: boolean } | null>(null)

function onRecord(e: KeyboardEvent) {
  const a = recording.value
  if (!a) return
  // Before the app's own handlers: this key is being chosen, not used.
  e.preventDefault()
  e.stopImmediatePropagation()
  if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return stop()
  if (e.getModifierState('AltGraph')) return
  const stroke = strokeOf(e)
  if (!stroke) return // just modifiers so far
  const why = refusal(a, stroke)
  if (why) {
    note.value = {
      id: a,
      error: true,
      text: why === 'reserved' ? t('{key} é reservado (sistema, área de transferência ou atalho fixo do Graphite)', { key: keyLabels(stroke) })
        : why === 'meta' ? t('A tecla Windows é do sistema: use Ctrl ou Alt')
        : isMac ? t('Use junto ⌘, ⌃ ou ⌥, ou uma tecla de função (F1–F12)')
        : t('Use junto Ctrl ou Alt, ou uma tecla de função (F1–F12)'),
    }
    return
  }
  const losers = addKey(a, stroke)
  note.value = losers.length
    ? { id: a, text: t('{key} saiu de: {actions}', { key: keyLabels(stroke), actions: losers.map((b) => LABELS.value[b]).join(', ') }) }
    : null
  stop()
}
function record(a: ActionId) {
  stop()
  note.value = null
  recording.value = a
  window.addEventListener('keydown', onRecord, true)
}
function stop() {
  recording.value = null
  window.removeEventListener('keydown', onRecord, true)
}
onBeforeUnmount(stop)

function remove(a: ActionId, k: string) {
  stop()
  note.value = null
  removeKey(a, k)
}
function reset(a?: ActionId) {
  stop()
  note.value = null
  resetKeys(a)
}

const close = () => (store.shortcuts = false)
// Preferences go to GitHub from the sync dialog.
function openSync() {
  close()
  workspaces.dialog = 'github'
}
</script>

<template>
  <Modal :title="t('Atalhos de teclado')" width="760px" @close="close">
    <div class="top">
      <label class="profile">
        {{ t('Perfil') }}
        <select v-model="keymapPrefs.profile" class="input" @change="stop(), (note = null)">
          <option v-for="p in profiles" :key="p.id" :value="p.id">{{ p.name }}{{ keymapPrefs.custom[p.id] ? ' *' : '' }}</option>
        </select>
      </label>
      <span v-if="changes" class="changes">
        {{ t('{n} atalho alterado|{n} atalhos alterados', { n: changes }) }}
        <button class="btn ghost sm" @click="reset()"><Icon name="undo" :size="12" /> {{ t('Restaurar tudo') }}</button>
      </span>
      <button class="btn sm edit" :class="{ primary: editing }" @click="(editing = !editing), stop(), (note = null)">
        <Icon :name="editing ? 'check' : 'edit'" :size="13" /> {{ editing ? t('Concluir') : t('Personalizar') }}
      </button>
    </div>
    <div class="find">
      <Icon name="search" :size="14" />
      <input v-model="q" class="input" :placeholder="t('Filtrar atalhos')" autofocus @keydown.esc.stop="q ? (q = '') : close()" />
    </div>
    <div v-if="!editing" class="cols">
      <section v-for="g in shown" :key="g.title" class="group">
        <h4>{{ g.title }}</h4>
        <div v-for="(it, i) in g.items" :key="i" class="row">
          <span class="combo">
            <template v-for="(combo, j) in it.keys" :key="j">
              <span v-if="j" class="or">/</span>
              <span v-for="k in combo" :key="k" class="kbd">{{ key(k) }}</span>
            </template>
          </span>
          <span class="label">{{ it.label }}</span>
        </div>
      </section>
      <div v-if="!shown.length" class="none">{{ t('Nenhum atalho encontrado') }}</div>
    </div>
    <div v-else class="edit-list">
      <p class="hint">{{ t('Clique em + e pressione a combinação. As mudanças valem só para este perfil.') }}</p>
      <section v-for="g in editGroups" :key="g.title" class="group">
        <h4>{{ g.title }}</h4>
        <div v-for="it in g.items" :key="it.id" class="erow" :class="{ mine: it.mine }">
          <span class="label">{{ it.label }}</span>
          <span class="keys">
            <span v-for="k in it.keys" :key="k" class="key-chip">
              <span class="kbd">{{ keyLabels(k) }}</span>
              <button class="x" :title="t('Remover')" @click="remove(it.id, k)"><Icon name="close" :size="10" /></button>
            </span>
            <button v-if="recording === it.id" class="btn sm listening" @click="stop()">{{ t('Pressione as teclas… (Esc cancela)') }}</button>
            <button v-else class="btn ghost icon sm" :title="t('Adicionar atalho')" @click="record(it.id)"><Icon name="plus" :size="13" /></button>
            <button v-if="it.mine" class="btn ghost icon sm" :title="t('Voltar ao padrão do perfil')" @click="reset(it.id)"><Icon name="undo" :size="13" /></button>
          </span>
          <div v-if="note?.id === it.id" class="note" :class="{ error: note.error }"><Icon v-if="note.error" name="alert" :size="12" /> {{ note.text }}</div>
        </div>
      </section>
      <div v-if="!editGroups.length" class="none">{{ t('Nenhum atalho encontrado') }}</div>
    </div>
    <template #foot>
      <span class="sync">
        <Icon name="github" :size="13" />
        <a v-if="settingsSync.repo" href="#" @click.prevent="openSync">{{ t('Atalhos sincronizados com {repo}', { repo: settingsSync.repo }) }}</a>
        <a v-else href="#" @click.prevent="openSync">{{ t('Levar os atalhos para outros computadores pelo GitHub…') }}</a>
      </span>
    </template>
  </Modal>
</template>

<style scoped>
.top { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
.profile { display: flex; align-items: center; gap: 8px; color: var(--fg-3); font-size: 12px; }
.changes { display: inline-flex; align-items: center; gap: 6px; color: var(--fg-3); font-size: 12px; }
.edit { margin-left: auto; }
.profile .input { width: auto; }
.find { position: relative; margin-bottom: 12px; }
.find .icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--fg-4); }
.find .input { width: 100%; padding-left: 30px; }
.cols { columns: 2 320px; column-gap: 28px; }
.group { break-inside: avoid; margin-bottom: 16px; }
h4 {
  margin: 0 0 6px; font-size: 11px; font-weight: 600; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--fg-3);
}
.row { display: grid; grid-template-columns: 150px 1fr; align-items: baseline; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--line-2); font-size: 12.5px; }
.combo { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 3px; }
.or { color: var(--fg-4); margin: 0 2px; }
.label { color: var(--fg-2); }
.none { color: var(--fg-3); padding: 12px 0; }
.sync { display: inline-flex; align-items: center; gap: 6px; color: var(--fg-3); font-size: 12px; }
.sync a { color: var(--fg-2); }
.hint { margin: 0 0 12px; color: var(--fg-3); font-size: 12px; }
.erow { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 4px 12px; padding: 4px 0; border-bottom: 1px solid var(--line-2); font-size: 12.5px; }
.erow.mine .label { color: var(--fg); font-weight: 600; }
.keys { display: inline-flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px; }
.key-chip { display: inline-flex; align-items: center; gap: 2px; }
.x { display: grid; place-items: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 3px; background: none; color: var(--fg-4); cursor: pointer; }
.x:hover { background: var(--line-2); color: var(--fg); }
.listening { border-color: var(--fg-2); color: var(--fg); }
.note { grid-column: 1 / -1; color: var(--fg-3); font-size: 11.5px; }
.note.error { color: var(--fg); }
.note .icon { vertical-align: -2px; }
</style>
