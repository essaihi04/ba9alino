// Position GPS et photo de l'épicerie d'un client (clients.gps_lat / gps_lng /
// shop_photo_url) : les mêmes champs que ceux remplis par les commerciaux.
import { useEffect, useRef, useState } from 'react'
import { Camera, ExternalLink, Image as ImageIcon, MapPin, Trash2, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { compressImage } from '../lib/imageCompress'
import SubmitButton from './SubmitButton'

const SHOP_PHOTO_BUCKET = import.meta.env.VITE_SHOP_PHOTO_BUCKET || 'magasin'

export interface ClientPlace {
  gps_lat: number | null
  gps_lng: number | null
  shop_photo_url: string | null
}

export const EMPTY_CLIENT_PLACE: ClientPlace = { gps_lat: null, gps_lng: null, shop_photo_url: null }

const coord = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

export const clientPlaceOf = (c: any): ClientPlace => ({
  gps_lat: coord(c?.gps_lat),
  gps_lng: coord(c?.gps_lng),
  shop_photo_url: c?.shop_photo_url || null,
})

export const hasPosition = (p: { gps_lat?: any; gps_lng?: any } | null | undefined) => coord(p?.gps_lat) !== null && coord(p?.gps_lng) !== null

export const mapsUrlOf = (p: { gps_lat?: any; gps_lng?: any }) => `https://www.google.com/maps/search/?api=1&query=${p.gps_lat},${p.gps_lng}`

/** « 33.57, -7.61 » ou lien Google Maps complet -> coordonnées. */
export function parsePosition(text: string): { gps_lat: number; gps_lng: number } | null {
  let s = String(text || '').trim()
  try { s = decodeURIComponent(s) } catch {}
  const n = '(-?\\d{1,3}(?:\\.\\d+)?)'
  const m = s.match(new RegExp(`!3d${n}!4d${n}`)) // le lieu lui-même
    || s.match(new RegExp(`(?:[?&](?:q|query|ll|destination)=|geo:|/search/|/place/)(?:loc:)?${n},[\\s+]*${n}`))
    || s.match(new RegExp(`@${n},${n}`)) // centre de la carte
    || s.match(new RegExp(`^\\(?${n}\\s*[,;\\s]\\s*${n}\\)?$`))
  if (!m) return null
  const lat = Number(m[1]), lng = Number(m[2])
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null
  return { gps_lat: Number(lat.toFixed(6)), gps_lng: Number(lng.toFixed(6)) }
}

interface FieldsProps {
  value: ClientPlace
  onChange: (patch: Partial<ClientPlace>) => void
  /** Photo en cours d'envoi ou position en recherche : ne pas enregistrer maintenant. */
  onBusy?: (busy: boolean) => void
}

export default function ClientPlaceFields({ value, onChange, onBusy }: FieldsProps) {
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const [locating, setLocating] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [photoError, setPhotoError] = useState('')
  const [pasted, setPasted] = useState('')
  const located = hasPosition(value)

  // Fenêtre fermée pendant l'envoi : le résultat est abandonné, sinon la photo
  // d'un client arriverait sur le client ouvert ensuite.
  const alive = useRef(true)
  const busyRef = useRef(onBusy)
  busyRef.current = onBusy
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; busyRef.current?.(false) }
  }, [])

  const locate = () => {
    if (!navigator.geolocation) { setNote({ ok: false, text: 'هذا الجهاز لا يدعم تحديد الموقع. ألصق رابط Google Maps.' }); return }
    setLocating(true); onBusy?.(true); setNote(null)
    const done = () => { setLocating(false); onBusy?.(false) }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!alive.current) return
        done()
        onChange({ gps_lat: Number(coords.latitude.toFixed(6)), gps_lng: Number(coords.longitude.toFixed(6)) })
        setPasted('')
        const m = Math.round(coords.accuracy || 0)
        setNote(m > 150
          ? { ok: false, text: `الموقع غير دقيق (± ${m} متر). استعمل الهاتف أمام المحل، أو ألصق رابط Google Maps.` }
          : { ok: true, text: `تم تحديد الموقع (± ${m} متر)` })
      },
      (err) => {
        if (!alive.current) return
        done()
        setNote({ ok: false, text: err.code === 1
          ? 'الوصول إلى الموقع مرفوض. اسمح به من إعدادات الهاتف أو المتصفح، أو ألصق رابط Google Maps.'
          : 'تعذر تحديد الموقع. شغّل GPS وأعد المحاولة، أو ألصق رابط Google Maps.' })
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    )
  }

  const readPasted = (text: string) => {
    setPasted(text)
    if (!text.trim()) { setNote(null); return }
    const pos = parsePosition(text)
    if (pos) { onChange(pos); setNote({ ok: true, text: 'تم حفظ الموقع من الرابط' }); return }
    setNote({ ok: false, text: /goo\.gl/.test(text)
      ? 'الرابط القصير لا يحتوي على الإحداثيات. افتحه في المتصفح ثم انسخ الرابط الطويل من شريط العنوان.'
      : 'لم أجد الإحداثيات. مثال: 33.573110, -7.589843' })
  }

  const pickPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0]
    e.target.value = '' // la même photo peut être reprise
    if (!picked) return
    setUploading(true); onBusy?.(true); setPhotoError('')
    try {
      const file = await compressImage(picked)
      const ext = (file.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '')
      const path = `shops/${crypto.randomUUID?.() || `${Date.now()}-${Math.floor(Math.random() * 1e6)}`}.${ext}`
      const { error } = await supabase.storage.from(SHOP_PHOTO_BUCKET)
        .upload(path, file, { cacheControl: '3600', contentType: file.type || 'image/jpeg' })
      if (error) throw error
      const url = supabase.storage.from(SHOP_PHOTO_BUCKET).getPublicUrl(path).data?.publicUrl
      if (!url) throw new Error('URL')
      if (alive.current) onChange({ shop_photo_url: url })
    } catch (err) {
      console.error('Photo épicerie:', err)
      setPhotoError(navigator.onLine === false ? 'لا يوجد اتصال: الصورة تحتاج إلى الإنترنت.' : 'تعذر رفع الصورة، حاول مرة أخرى.')
    } finally {
      if (alive.current) { setUploading(false); onBusy?.(false) }
    }
  }

  return (
    <div className="space-y-3" dir="rtl">
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-bold text-gray-800 flex items-center gap-1"><MapPin size={16} className="text-blue-600" /> موقع المحل</span>
          {located && (
            <span className="flex items-center gap-3">
              <a href={mapsUrlOf(value)} target="_blank" rel="noreferrer" className="text-xs font-bold text-blue-700 flex items-center gap-1"><ExternalLink size={13} /> فتح الخريطة</a>
              <button type="button" onClick={() => { onChange({ gps_lat: null, gps_lng: null }); setPasted(''); setNote(null) }} className="text-red-600 p-1" title="حذف الموقع" aria-label="حذف الموقع"><Trash2 size={15} /></button>
            </span>
          )}
        </div>
        {located && <div className="text-xs font-bold text-green-700" dir="ltr">{value.gps_lat}, {value.gps_lng}</div>}
        <button type="button" onClick={locate} disabled={locating} className="w-full flex items-center justify-center gap-2 rounded-lg border-2 border-blue-500 bg-white text-blue-700 font-bold text-sm py-2 hover:bg-blue-50 disabled:opacity-60">
          <MapPin size={16} className={locating ? 'animate-pulse' : ''} />
          {locating ? 'جاري تحديد الموقع...' : located ? 'تحديث بالموقع الحالي' : 'أنا أمام المحل: حدد الموقع الحالي'}
        </button>
        <input
          type="text"
          dir="ltr"
          value={pasted}
          onChange={e => readPasted(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
          placeholder="أو ألصق رابط Google Maps / 33.57, -7.58"
          className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white"
        />
        {note && <p className={`text-xs font-bold ${note.ok ? 'text-green-700' : 'text-amber-700'}`}>{note.text}</p>}
      </div>

      <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-2">
        <span className="text-sm font-bold text-gray-800 flex items-center gap-1"><Camera size={16} className="text-green-700" /> صورة المحل</span>
        {value.shop_photo_url && (
          <div className="relative">
            <a href={value.shop_photo_url} target="_blank" rel="noreferrer">
              <img src={value.shop_photo_url} alt="صورة المحل" className="w-full h-40 object-cover rounded-lg border border-gray-200" />
            </a>
            <button type="button" onClick={() => onChange({ shop_photo_url: null })} className="absolute top-2 left-2 bg-white text-red-600 rounded-lg p-1.5 shadow" title="حذف الصورة" aria-label="حذف الصورة"><Trash2 size={16} /></button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => cameraRef.current?.click()} disabled={uploading} className="flex items-center justify-center gap-2 rounded-lg bg-green-600 text-white font-bold text-sm py-2 hover:bg-green-700 disabled:opacity-60">
            <Camera size={16} /> {uploading ? 'جاري الرفع...' : 'التقاط صورة'}
          </button>
          <button type="button" onClick={() => galleryRef.current?.click()} disabled={uploading} className="flex items-center justify-center gap-2 rounded-lg border-2 border-gray-300 bg-white text-gray-700 font-bold text-sm py-2 hover:bg-gray-50 disabled:opacity-60">
            <ImageIcon size={16} /> اختيار صورة
          </button>
        </div>
        {/* capture : ouvre directement l'appareil photo du téléphone */}
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={pickPhoto} />
        <input ref={galleryRef} type="file" accept="image/*" className="hidden" onChange={pickPhoto} />
        {photoError && <p className="text-xs font-bold text-red-600">{photoError}</p>}
      </div>
    </div>
  )
}

/** Fenêtre « position et photo » d'un client existant (caisse, commandes, liste). */
export function ClientPlaceModal({ client, onClose, onSaved }: {
  client: { id: string; company_name_ar?: string | null }
  onClose: () => void
  onSaved?: (place: ClientPlace) => void
}) {
  const [place, setPlace] = useState<ClientPlace | null>(null)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Toujours relu : certaines listes n'ont pas ces colonnes, et enregistrer des
  // champs vides effacerait la photo prise par le commercial.
  useEffect(() => {
    let cancelled = false
    supabase.from('clients').select('gps_lat, gps_lng, shop_photo_url').eq('id', client.id).maybeSingle()
      .then(({ data, error: err }) => {
        if (cancelled) return
        if (err || !data) setError('تعذر تحميل بيانات العميل. أغلق النافذة وأعد المحاولة.')
        else setPlace(clientPlaceOf(data))
      })
    return () => { cancelled = true }
  }, [client.id])

  const save = async () => {
    if (saving || busy || !place) return
    setSaving(true); setError('')
    try {
      const { data, error: err } = await supabase.from('clients').update(place).eq('id', client.id).select('id')
      if (err) throw err
      if (!data || data.length === 0) throw new Error('0 ligne modifiée')
      onSaved?.(place)
      onClose()
    } catch (e: any) {
      console.error('Position / photo du client:', e)
      setError(`❌ لم يتم الحفظ: ${e?.message || ''}`)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-3" dir="rtl">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <div>
            <div className="text-xs text-gray-500">موقع وصورة المحل</div>
            <div className="font-bold text-gray-900">{client.company_name_ar || ''}</div>
          </div>
          <button type="button" onClick={onClose} className="p-2 text-gray-500 hover:bg-gray-100 rounded-lg" aria-label="إغلاق"><X size={20} /></button>
        </div>
        <div className="p-4 overflow-y-auto">
          {place
            ? <ClientPlaceFields value={place} onChange={p => setPlace(prev => (prev ? { ...prev, ...p } : prev))} onBusy={setBusy} />
            : !error && <p className="py-8 text-center text-gray-500">جاري التحميل...</p>}
          {error && <p className="mt-2 text-sm font-bold text-red-600">{error}</p>}
        </div>
        <div className="flex gap-2 p-3 border-t">
          <SubmitButton type="button" loading={saving} disabled={busy || !place} onClick={save} className="flex-1 bg-green-600 text-white py-2 rounded-lg font-bold hover:bg-green-700 disabled:opacity-60">حفظ</SubmitButton>
          <button type="button" onClick={onClose} className="px-5 bg-gray-200 text-gray-800 py-2 rounded-lg font-bold">إلغاء</button>
        </div>
      </div>
    </div>
  )
}
