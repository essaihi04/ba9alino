import { useEffect, useMemo, useState } from 'react'
import { usePageState } from '../../lib/pageState'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useLiveSync } from '../../lib/useLiveSync'
import { clientSellerId, isOwnClient, keepRealClients, realClientsOnly } from '../../lib/commercialClients'
import { getCategoryLabelArabic } from '../../utils/categoryLabels'
import { Search, Plus, Phone, MapPin, Image as ImageIcon, MapPinOff, UserCheck, Users } from 'lucide-react'
import CommercialLayout from '../../components/commercial/CommercialLayout'
import SubmitButton from '../../components/SubmitButton'
import ClientLinkButton from '../../components/ClientLinkButton'
import { searchMatches } from '../../utils/searchNormalize'
import { compressImage } from '../../lib/imageCompress'

const SHOP_PHOTO_BUCKET = import.meta.env.VITE_SHOP_PHOTO_BUCKET || 'magasin'

interface Client {
  id: string
  company_name_ar: string
  company_name_en?: string
  contact_person_name: string
  contact_person_phone: string
  contact_person_email?: string
  address?: string
  city?: string
  subscription_tier: string
  created_by?: string | null
  commercial_id?: string | null
  created_at: string
}

interface Seller {
  id: string
  name: string
  status?: string | null
}

// Filtre par vendeur : tous, sans vendeur, ou l'identifiant d'un vendeur
const ALL_SELLERS = 'all'
const NO_SELLER = 'none'

export default function CommercialClientsPage() {
  const navigate = useNavigate()
  const [clients, setClients] = useState<Client[]>([])
  const [sellers, setSellers] = useState<Seller[]>([])
  const [sellerFilter, setSellerFilter] = usePageState('sellerFilter', ALL_SELLERS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [searchQuery, setSearchQuery] = usePageState('searchQuery', '')
  const [showAddModal, setShowAddModal] = useState(false)
  const [formData, setFormData] = useState({
    company_name_ar: '',
    company_name_en: '',
    contact_person_name: '',
    contact_person_phone: '',
    contact_person_email: '',
    address: '',
    city: '',
    subscription_tier: 'E',
    gps_lat: null as number | null,
    gps_lng: null as number | null,
    shop_photo_url: '',
    credit_limit: ''
  })
  const [locating, setLocating] = useState(false)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [photoError, setPhotoError] = useState<string | null>(null)

  useEffect(() => {
    // Vérifier l'authentification
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) {
      navigate('/login')
      return
    }

    loadClients()
    loadSellers()
  }, [navigate])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['clients'], () => { if (localStorage.getItem('commercial_id')) loadClients(true) }, { intervalMs: 60000 })

  const loadClients = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      // Tous les clients : admin, ce vendeur et les autres vendeurs.
      const { data, error } = await supabase
        .from('clients')
        .select('*')
        .not(...realClientsOnly)
        .order('created_at', { ascending: false })

      if (error) throw error
      setClients(keepRealClients(data as Client[] | null))
    } catch (error) {
      console.error('Error loading clients:', error)
    } finally {
      setLoading(false)
    }
  }

  const loadSellers = async () => {
    try {
      const { data, error } = await supabase
        .from('employees')
        .select('id, name, status')
        .eq('role', 'commercial')
        .order('name')
      if (error) throw error
      setSellers((data || []) as Seller[])
    } catch (error) {
      console.error('Error loading sellers:', error)
    }
  }

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault()
    
    if (!formData.company_name_ar || !formData.contact_person_name || !formData.contact_person_phone) {
      alert('الرجاء إدخال الحقول المطلوبة')
      return
    }

    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) return

    if (saving) return
    setSaving(true)
    try {
      const { error } = await supabase
        .from('clients')
        .insert({
          company_name_ar: formData.company_name_ar,
          company_name_en: formData.company_name_en,
          contact_person_name: formData.contact_person_name,
          contact_person_phone: formData.contact_person_phone,
          contact_person_email: formData.contact_person_email || null,
          address: formData.address || null,
          city: formData.city || null,
          subscription_tier: formData.subscription_tier,
          created_by: commercialId,
          gps_lat: formData.gps_lat,
          gps_lng: formData.gps_lng,
          shop_photo_url: formData.shop_photo_url || null,
          credit_limit: formData.credit_limit ? parseFloat(formData.credit_limit) : 0
        })

      if (error) throw error

      alert('✅ تم إضافة العميل بنجاح')
      setShowAddModal(false)
      setFormData({
        company_name_ar: '',
        company_name_en: '',
        contact_person_name: '',
        contact_person_phone: '',
        contact_person_email: '',
        address: '',
        city: '',
        subscription_tier: 'E',
        gps_lat: null,
        gps_lng: null,
        shop_photo_url: '',
        credit_limit: ''
      })
      setPhotoError(null)
    } catch (error) {
      console.error('Error adding client:', error)
      alert('❌ حدث خطأ أثناء إضافة العميل')
    } finally {
      setSaving(false)
    }
  }

  const handleLocate = () => {
    if (!navigator.geolocation) {
      alert('🌍 جهازك لا يدعم تحديد الموقع')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setFormData(prev => ({
          ...prev,
          gps_lat: Number(position.coords.latitude.toFixed(6)),
          gps_lng: Number(position.coords.longitude.toFixed(6)),
        }))
        setLocating(false)
      },
      () => {
        alert('❌ تعذر الحصول على الموقع الحالي')
        setLocating(false)
      },
      { enableHighAccuracy: true, timeout: 8000 }
    )
  }

  const handlePhotoChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const pickedFile = event.target.files?.[0]
    // Photo réduite avant l'envoi (les photos de téléphone font 3 à 5 Mo)
    const file = pickedFile ? await compressImage(pickedFile) : undefined
    if (!file) return

    setUploadingPhoto(true)
    setPhotoError(null)
    try {
      const fileExt = file.name.split('.').pop()?.toLowerCase() || 'jpg'
      if (!SHOP_PHOTO_BUCKET) {
        throw new Error('SHOP_PHOTO_BUCKET not configured')
      }

      const filePath = `shops/${crypto.randomUUID?.() || Date.now()}-${file.name}`
      const { error: uploadError } = await supabase.storage
        .from(SHOP_PHOTO_BUCKET)
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: true,
          contentType: file.type || `image/${fileExt}`,
        })

      if (uploadError) throw uploadError

      const { data: publicUrlData } = supabase.storage
        .from(SHOP_PHOTO_BUCKET)
        .getPublicUrl(filePath)

      if (!publicUrlData?.publicUrl) throw new Error('No public URL returned')

      setFormData(prev => ({ ...prev, shop_photo_url: publicUrlData.publicUrl }))
    } catch (error: any) {
      console.error('Error uploading photo:', error)
      if (error?.message?.includes('Bucket not found')) {
        setPhotoError(`لم يتم العثور على حاوية التخزين "${SHOP_PHOTO_BUCKET}". تأكد من إنشائها في Supabase أو عدل المتغير VITE_SHOP_PHOTO_BUCKET.`)
      } else if (error?.message === 'SHOP_PHOTO_BUCKET not configured') {
        setPhotoError('لم يتم ضبط حاوية تخزين الصور. حدِّد VITE_SHOP_PHOTO_BUCKET في ملف البيئة.')
      } else {
        setPhotoError('تعذر رفع الصورة، حاول مرة أخرى')
      }
    } finally {
      setUploadingPhoto(false)
    }
  }

  const myId = localStorage.getItem('commercial_id')
  const sellerNames = useMemo(() => new Map(sellers.map(s => [s.id, s.name])), [sellers])
  const sellerCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of clients) {
      const key = clientSellerId(c, sellerNames) || NO_SELLER
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return counts
  }, [clients, sellerNames])
  // Moi d'abord, puis les vendeurs actifs ; un ancien vendeur reste s'il a des clients
  const sellerChips = [
    { id: ALL_SELLERS, label: 'الكل', count: clients.length },
    ...sellers
      .filter(s => s.id === myId || s.status === 'active' || sellerCounts.has(s.id))
      .sort((a, b) => Number(b.id === myId) - Number(a.id === myId))
      .map(s => ({ id: s.id, label: s.id === myId ? 'عملائي' : s.name, count: sellerCounts.get(s.id) || 0 })),
    { id: NO_SELLER, label: 'بدون بائع', count: sellerCounts.get(NO_SELLER) || 0 },
  ]
  // Filtre mémorisé d'un vendeur qui n'existe plus : tout afficher
  const activeSeller = sellerChips.some(c => c.id === sellerFilter) ? sellerFilter : ALL_SELLERS

  const filteredClients = clients.filter(client =>
    (activeSeller === ALL_SELLERS || (clientSellerId(client, sellerNames) || NO_SELLER) === activeSeller) &&
    searchMatches(searchQuery, client.company_name_ar, (client as any).company_name_en, client.contact_person_name, client.contact_person_phone, (client as any).address, (client as any).city)
  )

  return (
    <CommercialLayout
      title="العملاء"
      subtitle={`${clients.length} عميل`}
      headerRight={
        <button
          onClick={() => setShowAddModal(true)}
          className="bg-white/20 p-2 rounded-xl active:bg-white/30 transition-colors"
        >
          <Plus size={20} />
        </button>
      }
    >
      <div className="space-y-3">
        {/* Search — fixe en haut (ne passe plus sous l'en-tête en défilant) */}
        <div className="sticky top-0 z-20 -mx-3 -mt-3 px-3 pt-3 pb-2 bg-gray-100">
        <div className="relative">
          <Search className="absolute right-3 top-3.5 text-gray-400" size={18} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-white pr-10 pl-4 py-3 rounded-xl border border-gray-200 text-gray-800 focus:outline-none focus:ring-2 focus:ring-emerald-300"
            placeholder="ابحث عن عميل..."
          />
        </div>
        {sellers.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pt-2">
            {sellerChips.map(chip => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setSellerFilter(chip.id)}
                className={`flex-shrink-0 px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                  activeSeller === chip.id
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-gray-600 border-gray-200'
                }`}
              >
                {chip.label} ({chip.count})
              </button>
            ))}
          </div>
        )}
        </div>
        {/* Clients List */}
        <div className="space-y-2">
        {loading ? (
          <div className="text-center py-12 text-gray-500">
            جاري التحميل...
          </div>
        ) : filteredClients.length === 0 ? (
          <div className="text-center py-12">
            <Users className="mx-auto text-gray-400 mb-4" size={48} />
            <p className="text-gray-500 mb-4">لا يوجد عملاء</p>
            <button
              onClick={() => setShowAddModal(true)}
              className="bg-blue-600 text-white px-6 py-3 rounded-lg font-bold hover:bg-blue-700 transition-colors"
            >
              إضافة عميل جديد
            </button>
          </div>
        ) : (
          filteredClients.map((client) => {
            const sellerId = clientSellerId(client, sellerNames)
            const own = isOwnClient(client, myId)
            return (
            <div
              key={client.id}
              className="bg-white rounded-xl shadow-md p-4 hover:shadow-lg transition-shadow"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex-1">
                  <h3 className="font-bold text-gray-800 text-lg mb-1">
                    {client.company_name_ar}
                  </h3>
                  <p className="text-sm text-gray-600 mb-2">
                    {client.contact_person_name}
                  </p>
                </div>
                <div className="bg-blue-100 text-blue-700 px-3 py-1 rounded-full text-xs font-medium">
                  {getCategoryLabelArabic(client.subscription_tier) || client.subscription_tier}
                </div>
              </div>

              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2 text-gray-600">
                  <Phone size={16} />
                  <a href={`tel:${client.contact_person_phone}`} className="hover:text-blue-600">
                    {client.contact_person_phone}
                  </a>
                </div>
                {client.address && (
                  <div className="flex items-center gap-2 text-gray-600">
                    <MapPin size={16} />
                    <span>{client.address}</span>
                  </div>
                )}
                {sellerId && (
                  <div className="flex items-center gap-2 text-emerald-700">
                    <UserCheck size={16} />
                    <span>البائع: {sellerNames.get(sellerId)}</span>
                  </div>
                )}
              </div>

              <div className="mt-3 pt-3 border-t grid grid-cols-2 gap-2">
                <button
                  onClick={() => navigate(`/commercial/orders/new?client=${client.id}`)}
                  className={`bg-green-600 text-white py-2 rounded-lg font-medium hover:bg-green-700 transition-colors ${own ? '' : 'col-span-2'}`}
                >
                  طلب جديد
                </button>
                {own && (
                  <button
                    onClick={() => navigate(`/commercial/clients/${client.id}/edit`)}
                    className="bg-blue-600 text-white py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors"
                  >
                    تعديل البيانات
                  </button>
                )}
                <div className="col-span-2 flex justify-center">
                  <ClientLinkButton client={client} />
                </div>
              </div>
            </div>
            )
          })
        )}
      </div>

      {/* Add Client Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="sticky top-0 bg-gradient-to-r from-blue-600 to-blue-700 text-white p-4 rounded-t-xl">
              <h2 className="text-xl font-bold">إضافة عميل جديد</h2>
            </div>
            
            <form onSubmit={handleAddClient} className="p-4 space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">اسم الشركة (عربي) *</label>
                <input
                  type="text"
                  required
                  value={formData.company_name_ar}
                  onChange={(e) => setFormData({ ...formData, company_name_ar: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="أدخل اسم الشركة..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">اسم الشركة (English)</label>
                <input
                  type="text"
                  value={formData.company_name_en}
                  onChange={(e) => setFormData({ ...formData, company_name_en: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="Company name..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">اسم جهة الاتصال *</label>
                <input
                  type="text"
                  required
                  value={formData.contact_person_name}
                  onChange={(e) => setFormData({ ...formData, contact_person_name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="أدخل اسم جهة الاتصال..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">رقم الهاتف *</label>
                <input
                  type="tel"
                  required
                  value={formData.contact_person_phone}
                  onChange={(e) => setFormData({ ...formData, contact_person_phone: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="06xxxxxxxx"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">البريد الإلكتروني</label>
                <input
                  type="email"
                  value={formData.contact_person_email}
                  onChange={(e) => setFormData({ ...formData, contact_person_email: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="email@example.com"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">العنوان</label>
                <input
                  type="text"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="العنوان الكامل..."
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">المدينة</label>
                <input
                  type="text"
                  value={formData.city}
                  onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="المدينة..."
                />
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium">موقع المتجر</label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs text-gray-500">خط العرض</label>
                    <input
                      type="number"
                      step="0.000001"
                      value={formData.gps_lat ?? ''}
                      onChange={(e) => setFormData({ ...formData, gps_lat: e.target.value ? parseFloat(e.target.value) : null })}
                      className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="مثال: 34.023451"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-gray-500">خط الطول</label>
                    <input
                      type="number"
                      step="0.000001"
                      value={formData.gps_lng ?? ''}
                      onChange={(e) => setFormData({ ...formData, gps_lng: e.target.value ? parseFloat(e.target.value) : null })}
                      className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      placeholder="مثال: -6.835210"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLocate}
                  className="flex items-center justify-center gap-2 w-full px-3 py-2 rounded-lg border border-blue-500 text-blue-600 font-medium hover:bg-blue-50 transition-colors"
                  disabled={locating}
                >
                  {locating ? (
                    <>
                      <MapPinOff size={16} className="animate-pulse" />
                      جاري تحديد الموقع...
                    </>
                  ) : (
                    <>
                      <MapPin size={16} />
                      تحديد الموقع الحالي
                    </>
                  )}
                </button>
                {(formData.gps_lat && formData.gps_lng) && (
                  <p className="text-xs text-green-600">✅ تم حفظ الإحداثيات</p>
                )}
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium">صورة المتجر</label>
                <div className="flex items-center gap-3">
                  <label className="flex-1 flex items-center justify-center gap-2 px-3 py-2 border-2 border-dashed rounded-lg cursor-pointer hover:bg-gray-50">
                    <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoChange} />
                    <ImageIcon size={18} className="text-gray-500" />
                    <span className="text-sm font-medium text-gray-600">اختر صورة</span>
                  </label>
                  {uploadingPhoto && <span className="text-xs text-blue-600">جاري الرفع...</span>}
                </div>
                {photoError && <p className="text-xs text-red-500">{photoError}</p>}
                {formData.shop_photo_url && (
                  <div className="relative border rounded-lg overflow-hidden">
                    <img src={formData.shop_photo_url} alt="صورة المتجر" className="w-full h-32 object-cover" />
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, shop_photo_url: '' })}
                      className="absolute top-1 left-1 bg-white/80 text-red-600 text-xs px-2 py-0.5 rounded"
                    >
                      إزالة
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">فئة الاشتراك</label>
                <select
                  value={formData.subscription_tier}
                  onChange={(e) => setFormData({ ...formData, subscription_tier: e.target.value })}
                  className="w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="A">{getCategoryLabelArabic('A') || 'A'}</option>
                  <option value="B">{getCategoryLabelArabic('B') || 'B'}</option>
                  <option value="C">{getCategoryLabelArabic('C') || 'C'}</option>
                  <option value="D">{getCategoryLabelArabic('D') || 'D'}</option>
                  <option value="E">{getCategoryLabelArabic('E') || 'E'}</option>
                </select>
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 bg-gray-200 text-gray-700 py-3 rounded-lg font-bold hover:bg-gray-300 transition-colors"
                >
                  إلغاء
                </button>
                <SubmitButton
                  type="submit"
                  loading={saving}
                  className="flex-1 bg-blue-600 text-white py-3 rounded-lg font-bold hover:bg-blue-700 transition-colors"
                  disabled={uploadingPhoto || locating}
                >
                  حفظ
                </SubmitButton>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </CommercialLayout>
  )
}
