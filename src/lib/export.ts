import { bridge, call } from './api'
import { toast } from './store'
import { t } from './i18n'

function csvCell(v: unknown) {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function exportRows(fields: string[], rows: unknown[][], format: 'csv' | 'json' | 'xlsx', baseName: string) {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const name = `${baseName.replace(/[^\w.-]+/g, '_')}_${stamp}.${format}`
  const done = (path: string) => toast(t('{n} linha exportada para {path}|{n} linhas exportadas para {path}', { n: rows.length, path }), 'success', 4500)
  if (format === 'xlsx') {
    // Written by the utility process (zip + XML), straight to the chosen file.
    const path = await bridge.choosePath({ mode: 'save', title: t('Salvar exportação'), defaultName: name, filters: [{ name: 'Excel', extensions: ['xlsx'] }] })
    if (!path) return
    try {
      await call('export/rows', { file: path, fields, rows, name: baseName })
      done(path)
    } catch (e) {
      toast(e.message, 'error', 6000)
    }
    return
  }
  const content = format === 'csv'
    ? [fields.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n')
    : JSON.stringify(rows.map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i]]))), null, 2)
  const path = await bridge.saveFile({
    defaultName: name,
    content,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  })
  if (path) done(path)
}
