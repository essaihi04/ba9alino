import { useEffect, useState } from 'react'
import { usePageState } from '../lib/pageState'
import { Plus, Search, Edit2, Trash2, Eye, Wallet, MapPin, Camera } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useLiveSync } from '../lib/useLiveSync'
import { useInputPad } from '../components/useInputPad'
import SubmitButton from '../components/SubmitButton'
import ClientLinkButton from '../components/ClientLinkButton'
import GlobalPaymentModal from '../components/GlobalPaymentModal'
import ClientPlaceFields, { ClientPlaceModal, EMPTY_CLIENT_PLACE, clientPlaceOf, hasPosition, mapsUrlOf, type ClientPlace } from '../components/ClientPlaceFields'
import { getCategoryLabelArabic } from '../utils/categoryLabels'
import { searchMatches } from '../utils/searchNormalize'
import { SelectBox, SelectionBar, useBulkDelete, useSelection } from '../components/BulkDelete'
import { clientsSpec, isActiveRow, restoreRow } from '../lib/deleteRecords'

interface Client {
  id: string
  company_name_ar: string
  company_name_en?: string
  contact_person_name: string
  contact_person_email: string
  contact_person_phone: string
  address?: string
  subscription_tier: string
  created_at?: string
  gps_lat?: number | null
  gps_lng?: number | null
  shop_photo_url?: string | null
  is_active?: boolean | null
}

const samePlace = (a: ClientPlace, b: ClientPlace) => a.gps_lat === b.gps_lat && a.gps_lng === b.gps_lng && a.shop_photo_url === b.shop_photo_url

export default function ClientsPage() {
  const inputPad = useInputPad()
  const [clients, setClients] = useState<Client[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [searchTerm, setSearchTerm] = usePageState('searchTerm', '')
  const [showModal, setShowModal] = useState(false)
  const [showDeleted, setShowDeleted] = useState(false)
  const [placeClient, setPlaceClient] = useState<Client | null>(null)
  const [place, setPlace] = useState<ClientPlace>(EMPTY_CLIENT_PLACE)
  const [placeBusy, setPlaceBusy] = useState(false)
  const [globalClient, setGlobalClient] = useState<{ id: string; name: string } | null>(null)
  const [editingClient, setEditingClient] = useState<string | null>(null)
  const [formData, setFormData] = useState({
    company_name_ar: '',
    company_name_en: '',
    contact_person_name: '',
    contact_person_email: '',
    contact_person_phone: '',
    address: '',
    subscription_tier: 'A',
  })

  useEffect(() => {
    fetchClients()
  }, [])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['clients'], () => { fetchClients(true) })

  const fetchClients = async (silent = false) => {
    try {
      if (!silent) setLoading(true)
      const { data, error } = await supabase
        .from('clients')
        .select('*')
        .order('created_at', { ascending: false })
      
      if (error) throw error
      setClients(data || [])
    } catch (error) {
      console.error('Error fetching clients:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving || placeBusy) return
    setSaving(true)
    try {
      if (editingClient) {
        // Update existing client
        const { error } = await supabase
          .from('clients')
          // Position / photo envoyées seulement si elles ont changé ici
          .update(samePlace(place, clientPlaceOf(clients.find(c => c.id === editingClient))) ? formData : { ...formData, ...place })
          .eq('id', editingClient)
        
        if (error) throw error
      } else {
        // Add new client
        const { error } = await supabase
          .from('clients')
          .insert([{ ...formData, ...place }])
        
        if (error) throw error
      }
      
      resetForm()
      setShowModal(false)
      fetchClients()
    } catch (error) {
      console.error('Error saving client:', error)
      alert('❌ لم يتم حفظ الزبون، حاول مرة أخرى')
    } finally {
      setSaving(false)
    }
  }

  const resetForm = () => {
    setFormData({
      company_name_ar: '',
      company_name_en: '',
      contact_person_name: '',
      contact_person_email: '',
      contact_person_phone: '',
      address: '',
      subscription_tier: 'A',
    })
    setPlace(EMPTY_CLIENT_PLACE)
    setPlaceBusy(false)
    setEditingClient(null)
  }

  const handleEditClient = (client: Client) => {
    setFormData({
      company_name_ar: client.company_name_ar,
      company_name_en: client.company_name_en || '',
      contact_person_name: client.contact_person_name,
      contact_person_email: client.contact_person_email,
      contact_person_phone: client.contact_person_phone,
      address: client.address || '',
      subscription_tier: client.subscription_tier,
    })
    setPlace(clientPlaceOf(client))
    setEditingClient(client.id)
    setShowModal(true)
  }

  const deletedCount = clients.filter(c => !isActiveRow(c)).length
  const filteredClients = clients.filter(client =>
    isActiveRow(client) !== (showDeleted && deletedCount > 0) &&
    searchMatches(searchTerm, client.company_name_ar, client.company_name_en, (client as any).contact_person_name, (client as any).contact_person_phone, (client as any).address, (client as any).city, (client as any).ice)
  )

  const sel = useSelection(filteredClients.map(x => x.id))
  const del = useBulkDelete(clientsSpec, () => { sel.clear(); fetchClients(true) })
  const restoreClient = async (client: Client) => {
    try {
      await restoreRow('clients', client.id)
      await fetchClients(true)
    } catch (e: any) {
      alert(`تعذر الاسترجاع : ${e?.message || ''}`)
    }
  }

  const getCategoryColor = (category: string) => {
    const colors: Record<string, string> = {
      'A': 'bg-green-100 text-green-800',
      'B': 'bg-blue-100 text-blue-800',
      'C': 'bg-yellow-100 text-yellow-800',
      'D': 'bg-orange-100 text-orange-800',
      'E': 'bg-red-100 text-red-800',
    }
    return colors[category] || 'bg-gray-100 text-gray-800'
  }

  return (
    <div className="space-y-6" dir="rtl">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">إدارة الزبناء</h1>
          <p className="text-white mt-2">قائمة بجميع زبنائك</p>
        </div>
        <button
          onClick={() => setShowModal(true)}
          className="flex items-center space-x-2 bg-gradient-to-r from-indigo-600 to-purple-600 text-white px-6 py-3 rounded-lg hover:shadow-lg transition"
        >
          <Plus size={20} />
          <span>إضافة زبون</span>
        </button>
      </div>

      {/* Search */}
      <div className="sticky top-0 z-20 bg-white rounded-xl shadow-md p-4">
        <div className="flex items-center space-x-3 bg-gray-50 rounded-lg px-4 py-3">
          <Search size={20} className="text-gray-400" />
          <input
            type="text"
            placeholder="ابحث عن زبون..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="flex-1 bg-transparent outline-none text-gray-800"
          />
        </div>
      </div>

      {deletedCount > 0 && (
        <button type="button" onClick={() => setShowDeleted(v => !v)} className="bg-white border border-gray-300 text-gray-800 px-4 py-2 rounded-lg hover:bg-gray-50 font-bold">
          {showDeleted ? 'الرجوع إلى الزبناء' : `الزبناء المحذوفون (${deletedCount})`}
        </button>
      )}
      {!showDeleted && <SelectionBar sel={sel} onDelete={del.ask} />}

      {/* Clients Table */}
      <div className="bg-white rounded-xl shadow-md overflow-hidden">
        {loading ? (
          <div className="p-8 text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto"></div>
            <p className="text-gray-600 mt-4">جاري التحميل...</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="phone-cards w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="py-4 px-3 text-center"><SelectBox checked={sel.all} onChange={sel.toggleAll} title="تحديد الكل" /></th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">اسم الشركة</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">جهة الاتصال</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">البريد الإلكتروني</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">الهاتف</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">العنوان</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">الفئة</th>
                  <th className="text-right py-4 px-6 font-semibold text-gray-700">الإجراءات</th>
                </tr>
              </thead>
              <tbody>
                {filteredClients.map((client) => (
                  <tr key={client.id} className="border-b border-gray-100 hover:bg-gray-50 transition">
                    <td className="py-4 px-3 text-center"><SelectBox checked={sel.has(client.id)} onChange={() => sel.toggle(client.id)} /></td>
                    <td className="py-4 px-6 text-gray-800 font-medium">
                      <div className="flex items-center gap-2">
                        {client.shop_photo_url && (
                          <img src={client.shop_photo_url} alt="" loading="lazy" onClick={() => setPlaceClient(client)} className="w-10 h-10 rounded-lg object-cover border border-gray-200 cursor-pointer flex-shrink-0" />
                        )}
                        <span>{client.company_name_ar}</span>
                        {hasPosition(client) && (
                          <a href={mapsUrlOf(client)} target="_blank" rel="noreferrer" title="فتح الخريطة" className="text-blue-600"><MapPin size={16} /></a>
                        )}
                      </div>
                    </td>
                    <td className="py-4 px-6 text-gray-800">{client.contact_person_name}</td>
                    <td className="py-4 px-6 text-gray-600">{client.contact_person_email}</td>
                    <td className="py-4 px-6 text-gray-600">{client.contact_person_phone}</td>
                    <td className="py-4 px-6 text-gray-600">{client.address || '-'}</td>
                    <td className="py-4 px-6">
                      <span className={`px-3 py-1 rounded-full text-sm font-medium ${getCategoryColor(client.subscription_tier)}`}>
                        {getCategoryLabelArabic(client.subscription_tier)}
                      </span>
                    </td>
                    <td className="py-4 px-6">
                      <div className="flex flex-wrap items-center gap-1">
                        <button className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition">
                          <Eye size={18} />
                        </button>
                        <button
                          type="button"
                          title="الديون والدفعات"
                          onClick={() => setGlobalClient({ id: client.id, name: client.company_name_ar })}
                          className="p-2 text-green-700 hover:bg-green-50 rounded-lg transition"
                        >
                          <Wallet size={18} />
                        </button>
                        <button
                          type="button"
                          title="موقع وصورة المحل"
                          onClick={() => setPlaceClient(client)}
                          className="p-2 text-orange-600 hover:bg-orange-50 rounded-lg transition"
                        >
                          <Camera size={18} />
                        </button>
                        <ClientLinkButton client={client} compact />
                        <button 
                          onClick={() => handleEditClient(client)}
                          className="p-2 text-green-600 hover:bg-green-50 rounded-lg transition"
                        >
                          <Edit2 size={18} />
                        </button>
                        {isActiveRow(client) ? (
                          <button
                            type="button"
                            title="حذف"
                            onClick={() => del.ask([client.id])}
                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition"
                          >
                            <Trash2 size={18} />
                          </button>
                        ) : (
                          <button type="button" onClick={() => restoreClient(client)} className="px-3 py-1.5 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-bold">استرجاع</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {globalClient && (
        <GlobalPaymentModal
          id={globalClient.id}
          name={globalClient.name}
          onClose={() => setGlobalClient(null)}
        />
      )}

      {placeClient && (
        <ClientPlaceModal
          client={placeClient}
          onClose={() => setPlaceClient(null)}
          onSaved={(p) => setClients(prev => prev.map(c => (c.id === placeClient.id ? { ...c, ...p } : c)))}
        />
      )}

      {/* Add Client Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl p-4 sm:p-6 lg:p-8 max-w-md sm:max-w-lg w-full max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4 sm:mb-6">
              <h2 className="text-xl sm:text-2xl font-bold text-gray-800">
                {editingClient ? 'تعديل الزبون' : 'إضافة زبون جديد'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  resetForm()
                  setShowModal(false)
                }}
                className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
              >
                <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            
            <form onSubmit={handleAddClient} className="space-y-3 sm:space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم الشركة (عربي)</label>
                <input
                  type="text"
                  value={formData.company_name_ar}
                  onChange={(e) => setFormData({ ...formData, company_name_ar: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base"
                  placeholder="أدخل اسم الشركة بالعربي..."
                  required
                />
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم الشركة (English)</label>
                <input
                  type="text"
                  value={formData.company_name_en}
                  onChange={(e) => setFormData({ ...formData, company_name_en: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base"
                  placeholder="Enter company name in English..."
                />
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">اسم جهة الاتصال</label>
                <input
                  type="text"
                  value={formData.contact_person_name}
                  onChange={(e) => setFormData({ ...formData, contact_person_name: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base"
                  placeholder="أدخل اسم جهة الاتصال..."
                  required
                />
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">البريد الإلكتروني</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'البريد الإلكتروني',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: formData.contact_person_email || '',
                      onConfirm: (v) => setFormData({ ...formData, contact_person_email: v }),
                    })
                  }
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base text-left"
                >
                  {formData.contact_person_email || 'example@email.com'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">الهاتف</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'الهاتف',
                      mode: 'alphanumeric',
                      dir: 'ltr',
                      initialValue: formData.contact_person_phone || '',
                      onConfirm: (v) => setFormData({ ...formData, contact_person_phone: v }),
                    })
                  }
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base text-left"
                >
                  {formData.contact_person_phone || '06xxxxxxxx ou 07xxxxxxxx'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">العنوان</label>
                <button
                  type="button"
                  onClick={() =>
                    inputPad.open({
                      title: 'العنوان',
                      mode: 'text',
                      initialValue: formData.address || '',
                      onConfirm: (v) => setFormData({ ...formData, address: v }),
                    })
                  }
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base text-right whitespace-pre-wrap min-h-[76px]"
                >
                  {formData.address || 'أدخل العنوان الكامل...'}
                </button>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1 sm:mb-2">الفئة</label>
                <select
                  value={formData.subscription_tier}
                  onChange={(e) => setFormData({ ...formData, subscription_tier: e.target.value })}
                  className="w-full px-3 sm:px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-sm sm:text-base"
                >
                  <option value="A">زبون خاص (A)</option>
                  <option value="B">الجملة (B)</option>
                  <option value="C">نصف الجملة (C)</option>
                  <option value="D">مول الحانوت (D)</option>
                  <option value="E">التقسيط (E)</option>
                </select>
              </div>
              
              <ClientPlaceFields value={place} onChange={(p) => setPlace((prev) => ({ ...prev, ...p }))} onBusy={setPlaceBusy} />

              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 pt-3 sm:pt-4">
                <SubmitButton
                  type="submit"
                  loading={saving}
                  disabled={placeBusy}
                  className="flex-1 bg-indigo-600 text-white py-2 px-3 sm:px-4 rounded-lg hover:bg-indigo-700 transition font-medium text-sm sm:text-base"
                >
                  {editingClient ? 'تحديث' : 'إضافة'}
                </SubmitButton>
                <button
                  type="button"
                  onClick={() => {
                    resetForm()
                    setShowModal(false)
                  }}
                  className="flex-1 bg-gray-200 text-gray-800 py-2 px-3 sm:px-4 rounded-lg hover:bg-gray-300 transition font-medium text-sm sm:text-base"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {inputPad.Modal}
      {del.modal}
    </div>
  )
}
