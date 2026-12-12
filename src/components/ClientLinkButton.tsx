// Bouton « رابط الطلب » d'un client : envoie par WhatsApp le lien de la page de
// commande du client (prix de son niveau), avec un message en darija. Le menu
// permet aussi de copier le lien, d'en faire un nouveau (l'ancien ne marche
// plus) ou de le désactiver.
import { useState } from 'react'
import { Copy, Link2, Loader2, MessageCircle, RefreshCw, Ban, X } from 'lucide-react'
import { clientLinkUrl, getClientLinkToken, revokeClientLink, sendClientLinkWhatsApp, whatsappPhone } from '../lib/clientLink'

interface ClientLike {
  id: string
  company_name_ar?: string | null
  contact_person_name?: string | null
  contact_person_phone?: string | null
}

const errorText = (e: any) => String(e?.message || e?.details || e || '')

export default function ClientLinkButton({ client, compact = false }: { client: ClientLike; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const name = client.company_name_ar || client.contact_person_name || ''
  const hasPhone = !!whatsappPhone(client.contact_person_phone)

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    try { await fn() } catch (e) {
      console.error('Lien client :', e)
      alert('❌ ما تمّش : ' + errorText(e))
    } finally { setBusy(null) }
  }

  const send = (regenerate = false) => run(regenerate ? 'regen' : 'send', async () => {
    if (regenerate && !confirm('غادي يتصاوب رابط جديد، والرابط القديم ما يبقاش خدام. نكمّلو؟')) return
    await sendClientLinkWhatsApp(client, regenerate)
    setOpen(false)
  })

  const copy = () => run('copy', async () => {
    const url = clientLinkUrl(await getClientLinkToken(client.id))
    try { await navigator.clipboard.writeText(url); alert('✅ تم نسخ الرابط') } catch { prompt('الرابط :', url) }
  })

  const revoke = () => run('revoke', async () => {
    if (!confirm(`إلغاء رابط الطلب ديال ${name}؟ الرابط ما يبقاش خدام.`)) return
    await revokeClientLink(client.id)
    alert('✅ تم إلغاء الرابط')
    setOpen(false)
  })

  return (
    <>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen(true) }}
        title="رابط الطلب عبر واتساب"
        className={compact
          ? 'p-2 text-green-600 hover:bg-green-50 rounded-lg transition'
          : 'flex items-center gap-1 px-3 py-1.5 rounded-lg bg-green-50 text-green-700 text-sm font-bold hover:bg-green-100'}
      >
        <MessageCircle size={18} />
        {!compact && 'رابط الطلب'}
      </button>

      {open && (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4" dir="rtl" onClick={() => setOpen(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-extrabold text-gray-900 flex items-center gap-2"><Link2 size={18} /> رابط الطلب</h3>
                <p className="text-sm text-gray-600 mt-0.5">{name}</p>
                <p className="text-xs text-gray-500" dir="ltr">{client.contact_person_phone || '—'}</p>
              </div>
              <button onClick={() => setOpen(false)} className="text-gray-400 p-1"><X size={20} /></button>
            </div>
            <p className="text-xs text-gray-500">
              الزبون كيشوف السلعة بالأثمنة ديالو، كيختار ويصيفط الطلب. الطلب كيبان فصفحة الطلبات مع علامة « من رابط العميل ».
            </p>
            {!hasPhone && (
              <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2">ما كاينش رقم صالح : واتساب غادي يتحل باش تختار الرقم بيدك.</p>
            )}
            <button onClick={() => send(false)} disabled={!!busy} className="w-full flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded-xl py-3 font-bold">
              {busy === 'send' ? <Loader2 size={18} className="animate-spin" /> : <MessageCircle size={18} />}
              صيفط الرابط فواتساب
            </button>
            <button onClick={copy} disabled={!!busy} className="w-full flex items-center justify-center gap-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-xl py-2.5 font-bold">
              {busy === 'copy' ? <Loader2 size={16} className="animate-spin" /> : <Copy size={16} />}
              نسخ الرابط
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => send(true)} disabled={!!busy} className="flex items-center justify-center gap-1 border border-amber-300 text-amber-700 rounded-xl py-2 text-sm font-bold">
                {busy === 'regen' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                رابط جديد
              </button>
              <button onClick={revoke} disabled={!!busy} className="flex items-center justify-center gap-1 border border-red-300 text-red-600 rounded-xl py-2 text-sm font-bold">
                {busy === 'revoke' ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
                إلغاء الرابط
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
