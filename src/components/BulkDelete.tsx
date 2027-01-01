// Cocher des lignes puis les supprimer : pièces communes à toutes les listes.
// Les ventes, commandes et achats ont leur propre fenêtre (DeleteSalesModal).
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Trash2, X } from 'lucide-react'
import { useBackHandler } from '../lib/navigation'
import { isBrowserOffline } from '../lib/offline/network'
import type { DeleteItem, DeleteSpec } from '../lib/deleteRecords'
import { MAX_DELETE } from './DeleteSalesModal'

export interface Selection {
  /** Cochées ET visibles : une ligne cachée par un filtre n'est jamais supprimée */
  ids: string[]
  all: boolean
  has: (id: string) => boolean
  toggle: (id: string) => void
  toggleAll: () => void
  clear: () => void
}

export function useSelection(visibleIds: string[]): Selection {
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const ids = visibleIds.filter(id => picked.has(id))
  const all = visibleIds.length > 0 && ids.length === visibleIds.length
  return {
    ids,
    all,
    has: id => picked.has(id),
    toggle: id => setPicked(prev => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    }),
    toggleAll: () => setPicked(all ? new Set() : new Set(visibleIds)),
    clear: () => setPicked(new Set()),
  }
}

/** À mettre directement dans un <td> / <th> : sur téléphone elle va dans le coin de la carte */
export function SelectBox({ checked, onChange, title = 'تحديد' }: { checked: boolean; onChange: () => void; title?: string }) {
  return (
    <input
      type="checkbox"
      className="w-4 h-4 cursor-pointer"
      title={title}
      aria-label={title}
      checked={checked}
      onClick={e => e.stopPropagation()}
      onChange={onChange}
    />
  )
}

/** Barre des lignes cochées */
export function SelectionBar({ sel, onDelete, label = 'حذف', children }: { sel: Selection; onDelete?: (ids: string[]) => void; label?: string; children?: ReactNode }) {
  if (sel.ids.length === 0) return null
  return (
    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex flex-wrap items-center gap-2" dir="rtl">
      <span className="font-bold text-emerald-900 ml-2">{sel.ids.length} محدد</span>
      {onDelete && (
        <button type="button" onClick={() => onDelete(sel.ids)} className="bg-red-600 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-red-700">
          <Trash2 className="w-4 h-4" /> {label} ({sel.ids.length})
        </button>
      )}
      {children}
      {!sel.all && (
        <button type="button" onClick={sel.toggleAll} className="bg-white border border-gray-300 text-gray-800 px-4 py-2 rounded-lg hover:bg-gray-50">تحديد الكل</button>
      )}
      <button type="button" onClick={sel.clear} className="bg-gray-500 text-white px-4 py-2 rounded-lg flex items-center gap-2 hover:bg-gray-600">
        <X className="w-4 h-4" /> إلغاء التحديد
      </button>
    </div>
  )
}

/** Trop de lignes cochées : sûrement « tout cocher » par erreur */
export const tooMany = (ids: string[]) => {
  if (ids.length <= MAX_DELETE) return false
  alert(`يمكن حذف ${MAX_DELETE} كحد أقصى في كل مرة (محدد : ${ids.length})`)
  return true
}

/** `ask(ids)` ouvre la confirmation ; `modal` est à placer dans la page. */
export function useBulkDelete(spec: DeleteSpec, onDone: (deletedIds: string[]) => void) {
  const [ids, setIds] = useState<string[] | null>(null)
  const ask = (wanted: string[]) => {
    if (wanted.length === 0 || tooMany(wanted)) return
    if (isBrowserOffline()) { alert('الحذف يحتاج الاتصال بالأنترنت'); return }
    setIds(wanted)
  }
  const modal = ids && (
    <BulkDeleteModal spec={spec} ids={ids} onClose={() => setIds(null)} onDone={done => { setIds(null); onDone(done) }} />
  )
  return { ask, modal }
}

function BulkDeleteModal({ spec, ids, onClose, onDone }: { spec: DeleteSpec; ids: string[]; onClose: () => void; onDone: (deletedIds: string[]) => void }) {
  const [items, setItems] = useState<DeleteItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [progress, setProgress] = useState<number | null>(null)
  const [deleted, setDeleted] = useState<string[]>([])
  const busy = progress !== null

  useEffect(() => {
    let stop = false
    spec.load(ids)
      .then(list => { if (!stop) setItems(list) })
      .catch((e: any) => { console.error('delete preview', e); if (!stop) setError(e?.message || 'تعذر تحميل التفاصيل') })
    return () => { stop = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const close = () => {
    if (busy) return
    if (deleted.length) onDone(deleted)
    else onClose()
  }
  useBackHandler(true, close, 50)

  const rest = (items || []).filter(i => !deleted.includes(i.id))
  const left = rest.filter(i => !i.blocked)
  const blocked = rest.filter(i => i.blocked)
  const warning = left.length ? spec.warning?.(left) : null

  const run = async () => {
    setError(null)
    const done = [...deleted]
    const failed: string[] = []
    for (let i = 0; i < left.length; i++) {
      setProgress(i + 1)
      try {
        await spec.remove(left[i].id, reason.trim())
        done.push(left[i].id)
      } catch (e: any) {
        console.error('delete', e)
        failed.push(`${left[i].title} : ${e?.message || 'خطأ غير معروف'}`)
      }
    }
    setProgress(null)
    if (failed.length === 0) { onDone(done); return }
    setDeleted(done)
    setError(`لم يتم حذف :\n${failed.join('\n')}`)
  }

  return createPortal(
    <div className="fixed inset-0 bg-black/50 z-[95] flex items-center justify-center p-2" dir="rtl" onClick={e => { e.stopPropagation(); close() }}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[94vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b bg-red-50 rounded-t-2xl">
          <h2 className="text-lg font-bold text-red-800 flex items-center gap-2">
            <Trash2 size={20} /> حذف {items ? left.length : ids.length} {spec.what}
          </h2>
          <button type="button" onClick={close} disabled={busy} className="p-1.5 rounded-lg hover:bg-red-100 disabled:opacity-40"><X size={20} /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
          {!items && !error && <p className="text-center text-gray-500 py-6">جاري التحميل...</p>}
          {left.length > 0 && (
            <>
              <ul className="border rounded-lg divide-y max-h-56 overflow-y-auto">
                {left.map(i => <ItemRow key={i.id} item={i} />)}
              </ul>
              <ul className="list-disc pr-5 space-y-1 text-gray-700">
                {spec.effects(left).map(t => <li key={t}>{t}</li>)}
              </ul>
              {warning && <p className="bg-amber-50 border border-amber-300 text-amber-900 rounded-lg p-3 font-bold">{warning}</p>}
              <input
                value={reason}
                disabled={busy}
                onChange={e => setReason(e.target.value)}
                placeholder="سبب الحذف (اختياري)"
                className="w-full border rounded-lg px-3 py-2"
              />
            </>
          )}
          {blocked.length > 0 && (
            <div className="bg-gray-50 border border-gray-300 rounded-lg p-3">
              <b>لا يمكن حذفها ({blocked.length}) :</b>
              <ul className="mt-1 space-y-1 max-h-40 overflow-y-auto">
                {blocked.map(i => <li key={i.id}><b>{i.title}</b> : {i.blocked}</li>)}
              </ul>
            </div>
          )}
          {error && <p className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3 whitespace-pre-line">{error}</p>}
        </div>

        <div className="flex gap-2 p-4 border-t">
          <button
            type="button"
            onClick={run}
            disabled={busy || left.length === 0}
            className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold py-3 rounded-lg flex items-center justify-center gap-2"
          >
            <Trash2 size={18} /> {busy ? `جاري الحذف ${progress}/${left.length}...` : `حذف (${left.length})`}
          </button>
          <button type="button" onClick={close} disabled={busy} className="px-5 bg-gray-200 hover:bg-gray-300 disabled:opacity-50 font-bold rounded-lg">رجوع</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function ItemRow({ item }: { item: DeleteItem }) {
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-2">
      <span className="min-w-0">
        <b className="block truncate">{item.title}</b>
        {item.sub && <span className="block text-xs text-gray-500">{item.sub}</span>}
        {item.note && <span className="block text-xs font-bold text-orange-700">{item.note}</span>}
      </span>
      {item.amount != null && <b className="whitespace-nowrap">{item.amount.toFixed(2)} MAD</b>}
    </li>
  )
}
