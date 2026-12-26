import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useLiveSync } from '../../lib/useLiveSync'
import { commercialClientsFilter } from '../../lib/commercialClients'
import { fetchInvoiceBalance, addToInvoicePaid, invoicePaid, invoiceRemaining, isBillableInvoice, newPaymentNumber } from '../../lib/invoiceBalance'
import { DollarSign, CheckCircle } from 'lucide-react'
import CommercialLayout from '../../components/commercial/CommercialLayout'
import ListSearchInput from '../../components/ListSearchInput'
import { recordMatches } from '../../utils/searchNormalize'
import { insertPaymentRow, paymentMetaColumns, todayLocal } from '../../lib/paymentMeta'
import PaymentMetaFields from '../../components/PaymentMetaFields'
import PaymentHistory from '../../components/PaymentHistory'
import GlobalPaymentModal from '../../components/GlobalPaymentModal'

interface Client {
  id: string
  company_name_ar: string
  contact_person_name: string
  credit_limit?: number
}

interface Invoice {
  id: string
  invoice_number: string
  client_id: string
  total_amount: number
  amount_paid: number
  amount_due: number
  status: string
  clients?: Client
}

export default function CommercialPaymentsPage() {
  const navigate = useNavigate()
  const [clients, setClients] = useState<Client[]>([])
  const [clientSearch, setClientSearch] = useState('')
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [selectedClient, setSelectedClient] = useState<Client | null>(null)
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null)
  const [loading, setLoading] = useState(true)
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    payment_method: 'cash' as 'cash' | 'transfer' | 'check' | 'card' | 'other',
    payment_date: todayLocal(),
    payer: '',
    notes: ''
  })

  useEffect(() => {
    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) {
      navigate('/login')
      return
    }

    loadClients(commercialId)
  }, [navigate])

  // Client présélectionné via ?client=<id> (bouton « تسجيل دفعة » de la fiche client)
  const [showGlobalPayment, setShowGlobalPayment] = useState(false)
  const [searchParams] = useSearchParams()
  const preselectedClientId = searchParams.get('client')
  const preselectDone = useRef(false)
  useEffect(() => {
    if (preselectDone.current || !preselectedClientId || clients.length === 0) return
    const found = clients.find(c => c.id === preselectedClientId)
    if (found) {
      preselectDone.current = true
      handleSelectClient(found)
    }
  }, [preselectedClientId, clients])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['clients', 'invoices', 'payments'], () => { const cid = localStorage.getItem('commercial_id'); if (cid) loadClients(cid, true) }, { intervalMs: 60000 })

  const loadClients = async (commercialId: string, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('*')
        .or(commercialClientsFilter(commercialId))
        .order('company_name_ar')

      if (error) throw error
      console.log('Clients loaded for payments:', data?.length, 'clients')
      setClients(data || [])
    } catch (error) {
      console.error('Error loading clients:', error)
    } finally {
      setLoading(false)
    }
  }

  const loadClientInvoices = async (clientId: string) => {
    try {
      const { data, error } = await supabase
        .from('invoices')
        .select(`
          *,
          clients (
            company_name_ar,
            contact_person_name,
            credit_limit
          ),
          payments (amount, status, order_id, payment_method)
        `)
        .eq('client_id', clientId)
        .order('created_at', { ascending: false })

      if (error) throw error
      // Reste à payer selon la règle commune (avant : seulement amount_due /
      // status, que les paiements faits côté admin ne mettaient pas à jour)
      const open = (data || [])
        .filter((inv: any) => isBillableInvoice(inv) && invoiceRemaining(inv) > 0.009)
        .map((inv: any) => ({
          ...inv,
          amount_paid: invoicePaid(inv),
          amount_due: invoiceRemaining(inv),
        }))
      setInvoices(open)
    } catch (error) {
      console.error('Error loading invoices:', error)
    }
  }

  const handleSelectClient = async (client: Client) => {
    setSelectedClient(client)
    await loadClientInvoices(client.id)
  }

  const handlePaymentSubmit = async () => {
    if (!selectedInvoice || !paymentForm.amount) {
      alert('الرجاء إدخال المبلغ')
      return
    }

    const amount = parseFloat(paymentForm.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      alert('الرجاء إدخال مبلغ صحيح')
      return
    }

    if (amount > selectedInvoice.amount_due) {
      alert('⚠️ المبلغ المدخل أكبر من المبلغ المستحق')
      return
    }

    const commercialId = localStorage.getItem('commercial_id')
    if (!commercialId) return

    try {
      // Solde AVANT le paiement (règle commune) ; numéro de paiement unique
      // (« dernier + 1 » créait des doublons, comme pour les commandes)
      const before = await fetchInvoiceBalance(selectedInvoice.id)
      if (!before) throw new Error('Invoice not found')
      if (amount > before.total - before.paid + 0.01) {
        alert('⚠️ المبلغ المدخل أكبر من المبلغ المستحق')
        return
      }
      const paymentNumber = newPaymentNumber()

      // Créer le paiement
      const { error: paymentError } = await insertPaymentRow('payments', {
          payment_number: paymentNumber,
          invoice_id: selectedInvoice.id,
          order_id: before.order_id || null,
          client_id: selectedInvoice.client_id,
          amount: amount,
          status: 'completed',
          payment_method: paymentForm.payment_method,
          payment_date: paymentForm.payment_date,
          notes: paymentForm.notes || null,
          collected_by: commercialId,
          payment_source: 'commercial',
          ...paymentMetaColumns(paymentForm.payer),
        })

      if (paymentError) throw paymentError

      // Facture (tous les champs de solde + statut) et statut de sa commande
      const { error: invoiceError } = await addToInvoicePaid(before, amount)

      if (invoiceError) throw invoiceError

      alert('✅ تم تسجيل الدفع بنجاح')
      setShowPaymentModal(false)
      setPaymentForm({
        amount: '',
        payment_method: 'cash',
        payment_date: todayLocal(),
        payer: '',
        notes: ''
      })
      
      if (selectedClient) {
        await loadClientInvoices(selectedClient.id)
      }
    } catch (error) {
      console.error('Error saving payment:', error)
      alert('❌ حدث خطأ أثناء تسجيل الدفع')
    }
  }

  return (
    <CommercialLayout
      title="تحصيل المدفوعات"
      subtitle={selectedClient ? selectedClient.company_name_ar : 'اختر العميل'}
    >

      {/* Client Selection */}
      {!selectedClient ? (
        <div className="p-4 space-y-3">
          <h2 className="font-bold text-gray-800 mb-3">اختر العميل</h2>
          <div className="sticky top-0 z-10 bg-gray-50 pb-2">
            <ListSearchInput
              value={clientSearch}
              onChange={setClientSearch}
              placeholder="ابحث عن عميل (الاسم، الهاتف، المدينة...)"
              count={clients.filter(c => recordMatches(c, clientSearch)).length}
            />
          </div>
          {loading ? (
            <div className="text-center py-12 text-gray-500">جاري التحميل...</div>
          ) : clients.length === 0 ? (
            <div className="text-center py-12 text-gray-500">لا يوجد عملاء</div>
          ) : clients.filter(c => recordMatches(c, clientSearch)).length === 0 ? (
            <div className="text-center py-12 text-gray-500">لا يوجد عميل مطابق</div>
          ) : (
            clients.filter(c => recordMatches(c, clientSearch)).map((client) => (
              <button
                key={client.id}
                onClick={() => handleSelectClient(client)}
                className="w-full bg-white rounded-xl shadow-md p-4 hover:shadow-lg transition-shadow text-right"
              >
                <h3 className="font-bold text-gray-800 text-lg">{client.company_name_ar}</h3>
                <p className="text-sm text-gray-600">{client.contact_person_name}</p>
                {client.credit_limit && (
                  <p className="text-xs text-blue-600 mt-1">
                    سقف الدين: {client.credit_limit.toFixed(2)} MAD
                  </p>
                )}
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="p-4 space-y-3">
          {/* Back to clients */}
          <button
            onClick={() => {
              setSelectedClient(null)
              setInvoices([])
            }}
            className="text-blue-600 hover:text-blue-700 text-sm font-medium"
          >
            ← العودة لقائمة العملاء
          </button>

          {/* Un seul versement réparti sur toutes les dettes du client */}
          {invoices.length > 0 && (
            <button
              type="button"
              onClick={() => setShowGlobalPayment(true)}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-lg font-bold"
            >
              دفعة إجمالية على كل الديون ({invoices.reduce((s, i) => s + i.amount_due, 0).toFixed(2)} MAD)
            </button>
          )}
          <PaymentHistory key={selectedClient.id} kind="client" id={selectedClient.id} />

          {/* Unpaid Invoices */}
          <h2 className="font-bold text-gray-800 mb-3">الفواتير غير المدفوعة</h2>
          
          {invoices.length === 0 ? (
            <div className="bg-green-50 border border-green-200 rounded-xl p-6 text-center">
              <CheckCircle className="mx-auto text-green-600 mb-3" size={48} />
              <p className="text-green-700 font-medium">لا توجد فواتير معلقة</p>
              <p className="text-green-600 text-sm mt-1">جميع الفواتير مدفوعة</p>
            </div>
          ) : (
            invoices.map((invoice) => (
              <div
                key={invoice.id}
                className="bg-white rounded-xl shadow-md p-4 hover:shadow-lg transition-shadow"
              >
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <h3 className="font-bold text-gray-800">#{invoice.invoice_number}</h3>
                    <p className="text-sm text-gray-600">
                      المبلغ الإجمالي: {invoice.total_amount.toFixed(2)} MAD
                    </p>
                    <p className="text-sm text-gray-600">
                      المدفوع: {invoice.amount_paid.toFixed(2)} MAD
                    </p>
                  </div>
                  <div className="text-left">
                    <p className="text-xs text-gray-500 mb-1">المتبقي</p>
                    <p className="text-2xl font-bold text-red-600">
                      {invoice.amount_due.toFixed(2)} MAD
                    </p>
                  </div>
                </div>

                <button
                  onClick={() => {
                    setSelectedInvoice(invoice)
                    setPaymentForm(prev => ({ ...prev, amount: invoice.amount_due.toString(), payment_date: todayLocal(), payer: '' }))
                    setShowPaymentModal(true)
                  }}
                  className="w-full bg-green-600 text-white py-3 rounded-lg font-bold hover:bg-green-700 transition-colors flex items-center justify-center gap-2"
                >
                  <DollarSign size={20} />
                  تسجيل دفع
                </button>
                <PaymentHistory className="mt-2" kind="invoice" id={invoice.id} paid={invoice.amount_paid} />
              </div>
            ))
          )}
        </div>
      )}

      {showGlobalPayment && selectedClient && (
        <GlobalPaymentModal
          id={selectedClient.id}
          name={selectedClient.company_name_ar}
          commercialId={localStorage.getItem('commercial_id')}
          onClose={() => setShowGlobalPayment(false)}
          onSaved={() => loadClientInvoices(selectedClient.id)}
        />
      )}

      {/* Payment Modal */}
      {showPaymentModal && selectedInvoice && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-md max-h-[92vh] overflow-y-auto">
            <div className="bg-gradient-to-r from-green-600 to-green-700 text-white p-4 rounded-t-xl">
              <h2 className="text-xl font-bold">تسجيل دفع</h2>
              <p className="text-green-100 text-sm">#{selectedInvoice.invoice_number}</p>
            </div>

            <div className="p-4 space-y-4">
              <div className="bg-gray-50 p-3 rounded-lg">
                <p className="text-sm text-gray-600">المبلغ المستحق</p>
                <p className="text-2xl font-bold text-red-600">
                  {selectedInvoice.amount_due.toFixed(2)} MAD
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">المبلغ المدفوع *</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={paymentForm.amount}
                  onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                  className="w-full px-3 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                  placeholder="0.00"
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">طريقة الدفع *</label>
                <select
                  value={paymentForm.payment_method}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value as any })}
                  className="w-full px-3 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                >
                  <option value="cash">نقدي</option>
                  <option value="transfer">تحويل بنكي</option>
                  <option value="check">شيك</option>
                  <option value="card">بطاقة</option>
                  <option value="other">أخرى</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">تاريخ الدفع *</label>
                <input
                  type="date"
                  required
                  value={paymentForm.payment_date}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
                  className="w-full px-3 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                />
              </div>

              <PaymentMetaFields
                showDate={false}
                value={{ date: paymentForm.payment_date, payer: paymentForm.payer }}
                onChange={(m) => setPaymentForm({ ...paymentForm, payer: m.payer })}
              />

              <div>
                <label className="block text-sm font-medium mb-1">ملاحظات</label>
                <textarea
                  value={paymentForm.notes}
                  onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border-2 border-gray-200 rounded-lg focus:border-green-500 focus:outline-none"
                  rows={3}
                  placeholder="ملاحظات اختيارية..."
                />
              </div>

              <div className="flex gap-3 pt-4">
                <button
                  onClick={() => setShowPaymentModal(false)}
                  className="flex-1 bg-gray-200 text-gray-700 py-3 rounded-lg font-bold hover:bg-gray-300"
                >
                  إلغاء
                </button>
                <button
                  onClick={handlePaymentSubmit}
                  className="flex-1 bg-green-600 text-white py-3 rounded-lg font-bold hover:bg-green-700"
                >
                  تأكيد الدفع
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </CommercialLayout>
  )
}
