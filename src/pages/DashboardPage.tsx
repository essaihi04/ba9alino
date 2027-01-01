import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ShoppingCart, DollarSign, AlertCircle, TrendingUp, Package, Users, TrendingDown, CreditCard, FileText, Calendar } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useLiveSync } from '../lib/useLiveSync'
import { invoicePaid, invoiceRemaining, isBillableInvoice, hasChequePayment } from '../lib/invoiceBalance'
import { loadSalesCosts, salesProfit, localDay } from '../lib/salesProfit'

export default function DashboardPage() {
  const navigate = useNavigate()
  const [stats, setStats] = useState({
    todaySales: 0,
    todayProfit: 0,
    totalCredits: 0,
    lowStockProducts: 0,
    totalStock: 0,
    todaySalesCount: 0,
    supplierDebts: 0,
    monthlyExpenses: 0,
    activeEmployees: 0,
    chequesCount: 0,
    chequesTotal: 0,
    overdueClients: [] as Array<{name: string, debt: number, daysOverdue: number}>,
    chequesList: [] as Array<{
      invoiceNumber: string,
      clientName: string,
      checkNumber: string,
      checkBank: string,
      totalAmount: number,
      paidAmount: number,
      remainingAmount: number
    }>,
    supplierPaymentReminders: [] as Array<{
      purchaseNumber: string
      supplierName: string
      paymentType: 'check' | 'credit'
      amount: number
      dueDate: string
      checkNumber?: string
      bankName?: string
      daysOverdue: number
    }>,
  })
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetchDashboardData()

    const handlePaymentUpdate = () => {
      fetchDashboardData()
    }

    window.addEventListener('payment-updated', handlePaymentUpdate as EventListener)
    window.addEventListener('order-payment-updated', handlePaymentUpdate as EventListener)

    return () => {
      window.removeEventListener('payment-updated', handlePaymentUpdate as EventListener)
      window.removeEventListener('order-payment-updated', handlePaymentUpdate as EventListener)
    }
  }, [])

  // Changement fait ailleurs (autre PC, téléphone) : la liste suit toute seule
  useLiveSync(['invoices', 'payments', 'purchases', 'expenses', 'warehouse_stock'], () => { fetchDashboardData(true) })

  const fetchDashboardData = async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      // Dates LOCALES (toISOString() donnait la date UTC : le 1er du mois
      // devenait le dernier jour du mois précédent au Maroc)
      const today = new Date()
      const todayStr = localDay(today)
      const monthStart = localDay(new Date(today.getFullYear(), today.getMonth(), 1))

      console.log('Dashboard fetch - Today:', todayStr, 'Month start:', monthStart)

      // 1. Ventes du jour
      const { data: todayInvoices, error: err1 } = await supabase
        .from('invoices')
        .select('total_amount, status, items')
        .eq('invoice_date', todayStr)

      if (err1) console.error('❌ Invoices error:', err1)
      else console.log('✅ Invoices fetched:', todayInvoices?.length)

      // Brouillons (mise en attente caisse) et annulées ne sont pas des ventes
      const todayBillable = (todayInvoices || []).filter(isBillableInvoice)
      const todaySales = todayBillable.reduce((sum, inv: any) => sum + (inv.total_amount || 0), 0)
      const todaySalesCount = todayBillable.length

      // 2. Bénéfice du jour
      // 2. Bénéfice du jour : ventes − coût d'achat réel des lignes (même calcul
      // que le rapport des ventes ; avant : 30 % fixe des ventes)
      const todayProductIds = Array.from(new Set(todayBillable.flatMap((inv: any) =>
        (Array.isArray(inv.items) ? inv.items : []).map((it: any) => String(it?.product_id || '')).filter(Boolean))))
      const todayCosts = todayProductIds.length ? await loadSalesCosts(todayProductIds) : null
      const todayProfit = salesProfit(todayBillable, todayCosts).profit

      // 3. Crédits clients
      const { data: allInvoices, error: err2 } = await supabase
        .from('invoices')
        .select('order_id, total_amount, paid_amount, amount_paid, status, payment_method, created_at, client:clients(id, company_name_ar), payments(amount, status, payment_method, order_id)')

      if (err2) console.error('❌ All invoices error:', err2)
      else console.log('✅ All invoices fetched:', allInvoices?.length)

      // Dettes clients = même calcul que la page الديون : reste réel de chaque
      // facture (règle commune), hors brouillons/annulées et hors chèques
      // (suivis à part). Avant : seuls les statuts sent/partial comptaient et
      // le payé ne tenait pas compte des paiements faits ailleurs.
      // Même règle que الديون : le reste réel, chèque ou non (un chèque non
      // encaissé couvre sa part, un chèque rejeté redevient dette).
      const debtInvoices = (allInvoices || []).filter((inv: any) =>
        isBillableInvoice(inv) && invoiceRemaining(inv) > 0.009)
      const totalCredits = debtInvoices.reduce((sum, inv: any) => sum + invoiceRemaining(inv), 0)

      // 4. Stock faible
      const { data: allProducts, error: err3 } = await supabase
        .from('products')
        .select('id, stock')
        // Seulement les produits actifs (avant : les 10 000+ produits archivés aussi)
        .eq('is_active', true)

      if (err3) console.error('❌ Products error:', err3)
      else console.log('✅ Products fetched:', allProducts?.length)

      const lowStockProducts = allProducts?.filter(p => (p.stock || 0) < 10).length || 0
      const totalStock = allProducts?.reduce((sum, p) => sum + (p.stock || 0), 0) || 0

      // 5. Dettes fournisseurs
      const { data: purchases, error: err4 } = await supabase
        .from('purchases')
        .select('supplier_id, total_amount, paid_amount')
        .eq('status', 'received')

      if (err4) console.error('❌ Purchases error:', err4)
      else console.log('✅ Purchases fetched:', purchases?.length)

      const { data: payments, error: err5 } = await supabase
        .from('supplier_payments')
        .select('supplier_id, amount')

      if (err5) console.error('❌ Payments error:', err5)
      else console.log('✅ Payments fetched:', payments?.length)

      // Même calcul que la page ديون الموردين : par fournisseur, ancien crédit +
      // achats reçus − (payé sur les achats + paiements généraux) ; seuls les
      // restes positifs sont des dettes.
      const { data: supplierRows } = await supabase.from('suppliers').select('id, opening_balance')
      const debtBySupplier = new Map<string, number>()
      const addDebt = (id: any, v: number) => {
        const k = String(id || '')
        debtBySupplier.set(k, (debtBySupplier.get(k) || 0) + v)
      }
      for (const s of supplierRows || []) addDebt((s as any).id, Number((s as any).opening_balance) || 0)
      for (const p of purchases || []) {
        const total = Number((p as any).total_amount) || 0
        addDebt((p as any).supplier_id, total - Math.min(Math.max(Number((p as any).paid_amount) || 0, 0), total))
      }
      for (const p of payments || []) addDebt((p as any).supplier_id, -(Number((p as any).amount) || 0))
      const supplierDebts = Array.from(debtBySupplier.values()).reduce((sum, v) => sum + Math.max(0, v), 0)

      // 6. Dépenses du mois (expenses + salaires)
      const [monthExpensesRes, salaryPaymentsRes] = await Promise.all([
        supabase
          .from('expenses')
          .select('amount')
          .gte('date', monthStart)
          .lte('date', todayStr),
        supabase
          .from('employee_transactions')
          .select('amount')
          .eq('transaction_type', 'salary_payment')
          .gte('transaction_date', monthStart)
          .lte('transaction_date', todayStr)
      ])

      if (monthExpensesRes.error) console.error('❌ Expenses error:', monthExpensesRes.error)
      else console.log('✅ Expenses fetched:', monthExpensesRes.data?.length)

      if (salaryPaymentsRes.error) console.error('❌ Salary payments error:', salaryPaymentsRes.error)
      else console.log('✅ Salary payments fetched:', salaryPaymentsRes.data?.length)

      const baseExpenses = monthExpensesRes.data?.reduce((sum, e) => sum + (e.amount || 0), 0) || 0
      const salaryExpenses = salaryPaymentsRes.data?.reduce((sum, s) => sum + (s.amount || 0), 0) || 0
      const monthlyExpenses = baseExpenses + salaryExpenses

      // 7. Employés actifs
      const { data: employees, error: err7 } = await supabase
        .from('employees')
        .select('id')
        .eq('status', 'active')

      if (err7) console.error('❌ Employees error:', err7)
      else console.log('✅ Employees fetched:', employees?.length)

      const activeEmployees = employees?.length || 0

      // 8. Rappels achats (chèques/dettes) - اليوم أو متأخر
      const { data: reminderPurchases, error: err8a } = await supabase
        .from('purchases')
        .select(`
          purchase_number,
          total_amount,
          paid_amount,
          payment_type,
          check_number,
          bank_name,
          check_deposit_date,
          credit_due_date,
          supplier:suppliers(name_ar)
        `)
        .in('payment_type', ['check', 'credit'])
        .not('status', 'in', '(cancelled,canceled)')
        .order('purchase_date', { ascending: false })
        .limit(200)

      if (err8a) console.error('❌ Purchases reminders error:', err8a)

      const supplierPaymentReminders = (reminderPurchases || [])
        .map((p: any) => {
          const dueDate = p.payment_type === 'check' ? p.check_deposit_date : p.credit_due_date
          if (!dueDate) return null
          const daysOverdue = Math.floor((new Date(todayStr).getTime() - new Date(dueDate).getTime()) / (1000 * 60 * 60 * 24))
          if (daysOverdue < 0) return null
          // Reste réellement dû (avant : le total, même si l'achat était payé)
          const due = Math.max(0, Number(p.total_amount || 0) - Number(p.paid_amount || 0))
          if (due <= 0.009) return null
          return {
            purchaseNumber: p.purchase_number,
            supplierName: p.supplier?.name_ar || 'غير محدد',
            paymentType: p.payment_type,
            amount: due,
            dueDate,
            checkNumber: p.check_number || undefined,
            bankName: p.bank_name || undefined,
            daysOverdue,
          }
        })
        .filter(Boolean)
        .sort((a: any, b: any) => (b.daysOverdue - a.daysOverdue) || (b.amount - a.amount))
        .slice(0, 8) as Array<{
          purchaseNumber: string
          supplierName: string
          paymentType: 'check' | 'credit'
          amount: number
          dueDate: string
          checkNumber?: string
          bankName?: string
          daysOverdue: number
        }>

      // 9. Chèques (même source que "الفواتير المدفوعة بشيك" في صفحة Credits)
      // Important: inclure les factures où payment_method peut être sur invoice OU sur payments[0].
      const { data: chequeInvoicesRaw, error: err8 } = await supabase
        .from('invoices')
        .select(`
          id,
          invoice_number,
          created_at,
          total_amount,
          paid_amount,
          payment_method,
          bank_name,
          bank_name_ar,
          check_number,
          check_date,
          check_deposit_date,
          client_name,
          company_name_ar,
          client:clients(company_name_ar),
          status,
          payments(payment_method, status, check_number, check_deposit_date)
        `)
        .order('created_at', { ascending: false })
        .limit(200)

      if (err8) console.error('❌ Cheque invoices error:', err8)

      const chequeInvoices = (chequeInvoicesRaw || []).filter((inv: any) => isBillableInvoice(inv) && hasChequePayment(inv))

      const chequesCount = chequeInvoices.length
      const chequesTotal = chequeInvoices.reduce((sum: number, inv: any) => sum + Number(inv.total_amount || 0), 0)

      // 9. Clients avec dettes en retard (plus de 30 jours) : toutes les
      // factures avec un reste réel (avant : seulement statut partial/credit)
      const overdueLimit = Date.now() - 30 * 24 * 60 * 60 * 1000
      const overdueInvoices = debtInvoices.filter((inv: any) => new Date(inv.created_at).getTime() < overdueLimit)

      // Grouper par client et calculer les dettes en retard
      const clientDebts = new Map<string, {name: string, debt: number, daysOverdue: number}>()
      
      overdueInvoices?.forEach((invoice: any) => {
        const client = invoice.client as any
        const clientId = client?.id
        const clientName = client?.company_name_ar || 'عميل غير معروف'
        const remaining = invoiceRemaining(invoice)
        
        if (remaining > 0 && clientId) {
          const daysOverdue = Math.floor((Date.now() - new Date(invoice.created_at).getTime()) / (1000 * 60 * 60 * 24))
          
          if (clientDebts.has(clientId)) {
            const existing = clientDebts.get(clientId)!
            existing.debt += remaining
            existing.daysOverdue = Math.max(existing.daysOverdue, daysOverdue)
          } else {
            clientDebts.set(clientId, {
              name: clientName,
              debt: remaining,
              daysOverdue: daysOverdue
            })
          }
        }
      })
      
      const overdueClients = Array.from(clientDebts.values()).sort((a, b) => b.debt - a.debt).slice(0, 5) // Top 5

      // Préparer la liste détaillée des chèques (récent)
      const chequesList = chequeInvoices.slice(0, 8).map((inv: any) => {
        const payment = Array.isArray(inv?.payments) ? inv.payments[0] : null
        const clientName =
          inv?.client?.company_name_ar ||
          inv?.company_name_ar ||
          inv?.client_name ||
          'عميل غير معروف'
        const totalAmount = Number(inv?.total_amount ?? 0)
        const paidAmount = invoicePaid(inv, null)
        const remainingAmount = Math.max(0, totalAmount - paidAmount)
        const checkNumber = inv?.check_number || payment?.check_number || 'غير محدد'
        const checkBank =
          inv?.bank_name_ar ||
          inv?.bank_name ||
          'غير محدد'
        const checkDepositDate = inv?.check_deposit_date || payment?.check_deposit_date || null
        return {
          invoiceNumber: inv?.invoice_number || 'غير محدد',
          clientName,
          checkNumber,
          checkBank,
          checkDepositDate,
          totalAmount,
          paidAmount,
          remainingAmount
        }
      })

      console.log('📊 Dashboard stats:', {
        todaySales,
        totalCredits,
        lowStockProducts,
        totalStock,
        supplierDebts,
        monthlyExpenses,
        activeEmployees,
        supplierPaymentReminders,
        chequesCount,
        chequesTotal,
        overdueClients
      })

      setStats({
        todaySales,
        todayProfit,
        totalCredits,
        lowStockProducts,
        totalStock,
        todaySalesCount,
        supplierDebts,
        monthlyExpenses,
        activeEmployees,
        supplierPaymentReminders,
        chequesCount,
        chequesTotal,
        overdueClients,
        chequesList,
      })
    } catch (error) {
      console.error('Error fetching dashboard data:', error)
    } finally {
      setLoading(false)
    }
  }

  const cards = [
    {
      title: 'المبيعات اليوم',
      value: `${stats.todaySales.toFixed(2)} MAD`,
      icon: ShoppingCart,
      color: 'from-green-500 to-green-600',
    },
    {
      title: 'الربح اليوم',
      value: `${stats.todayProfit.toFixed(2)} MAD`,
      icon: TrendingUp,
      color: 'from-blue-500 to-blue-600',
    },
    {
      title: 'المخزون الكلي',
      value: stats.totalStock.toString(),
      icon: Package,
      color: 'from-teal-500 to-teal-600',
    },
    {
      title: 'الديون غير المسددة',
      value: `${stats.totalCredits.toFixed(2)} MAD`,
      icon: DollarSign,
      color: 'from-red-500 to-red-600',
    },
    {
      title: 'منتجات منخفضة المخزون',
      value: stats.lowStockProducts.toString(),
      icon: AlertCircle,
      color: 'from-orange-500 to-orange-600',
    },
    {
      title: 'عدد المبيعات اليوم',
      value: stats.todaySalesCount.toString(),
      icon: ShoppingCart,
      color: 'from-purple-500 to-purple-600',
    },
    {
      title: 'دين الموردين',
      value: `${stats.supplierDebts.toFixed(2)} MAD`,
      icon: CreditCard,
      color: 'from-indigo-500 to-indigo-600',
    },
    {
      title: 'المصروفات هذا الشهر',
      value: `${stats.monthlyExpenses.toFixed(2)} MAD`,
      icon: TrendingDown,
      color: 'from-pink-500 to-pink-600',
    },
    {
      title: 'الموظفين النشطين',
      value: stats.activeEmployees.toString(),
      icon: Users,
      color: 'from-cyan-500 to-cyan-600',
    },
    {
      title: 'الشيكات',
      value: stats.chequesCount.toString(),
      icon: Calendar,
      color: 'from-amber-500 to-amber-600',
    },
  ]

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-gray-500">جاري التحميل...</div>
      </div>
    )
  }

  return (
    <div className="space-y-2" dir="rtl">
      <div className="flex items-center justify-between">
        <h1 className="text-base font-bold text-white flex items-center gap-1">
          <TrendingUp className="text-white" size={18} />
          لوحة التحكم
        </h1>
        <div className="text-xs md:text-sm text-white">
          {new Date().toLocaleDateString('ar-MA', { 
            weekday: 'long', 
            year: 'numeric', 
            month: 'long', 
            day: 'numeric' 
          })}
        </div>
      </div>

      {/* 5 indicateurs clés en grandes cartes */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-1.5">
        {cards.map((card, index) => {
          const Icon = card.icon
          return (
            <div
              key={index}
              className={`bg-gradient-to-br ${card.color} text-white rounded-lg p-2 shadow`}
            >
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <p className="text-white/80 text-[10px] leading-tight">{card.title}</p>
                  <p className="text-sm font-bold">{card.value}</p>
                </div>
                <div className="bg-white/15 p-1 rounded">
                  <Icon size={16} className="text-white" />
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {/* Actions rapides */}
      <div className="bg-white rounded-lg shadow p-2">
        <h2 className="text-sm font-bold text-gray-800 mb-1">إجراءات سريعة</h2>
        <div className="grid grid-cols-3 md:grid-cols-6 gap-1.5">
          <button
            onClick={() => navigate('/pos')}
            className="bg-green-100 hover:bg-green-200 text-green-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <ShoppingCart size={16} />
            فتح الكايس
          </button>
          <button
            onClick={() => navigate('/invoices')}
            className="bg-blue-100 hover:bg-blue-200 text-blue-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <Package size={16} />
            المبيعات
          </button>
          <button
            onClick={() => navigate('/orders')}
            className="bg-indigo-100 hover:bg-indigo-200 text-indigo-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <FileText size={16} />
            الطلبات
          </button>
          <button
            onClick={() => navigate('/credits')}
            className="bg-red-100 hover:bg-red-200 text-red-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <DollarSign size={16} />
            متابعة الديون
          </button>
          <button
            onClick={() => navigate('/products')}
            className="bg-purple-100 hover:bg-purple-200 text-purple-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <Package size={16} />
            المنتجات
          </button>
          <button
            onClick={() => navigate('/products?tab=stock')}
            className="bg-orange-100 hover:bg-orange-200 text-orange-700 p-1.5 rounded font-bold text-xs transition-all duration-200 flex flex-col items-center gap-0.5"
          >
            <AlertCircle size={16} />
            تنبيه المخزون
          </button>
        </div>
      </div>

      {/* Alertes importantes */}
      {stats.lowStockProducts > 0 && (
        <div className="bg-orange-50 border border-orange-200 rounded-lg p-2">
          <div className="flex items-center gap-3">
            <AlertCircle className="text-orange-600" size={20} />
            <div>
              <p className="font-bold text-orange-800">تنبيه المخزون</p>
              <p className="text-orange-700 text-sm">
                لديك {stats.lowStockProducts} منتجات منخفضة المخزون (أقل من 10 pièces)
              </p>
            </div>
          </div>
        </div>
      )}

      {stats.totalCredits > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-2">
          <div className="flex items-center gap-2">
            <DollarSign className="text-red-600" size={16} />
            <div>
              <p className="font-bold text-red-800">الديون المستحقة</p>
              <p className="text-red-700 text-sm">
                المبلغ الإجمالي غير المسدد: {stats.totalCredits.toFixed(2)} MAD
              </p>
            </div>
          </div>
        </div>
      )}

      {stats.overdueClients.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="text-red-600 mt-0.5" size={16} />
            <div className="flex-1">
              <p className="font-bold text-red-800 text-sm">⚠️ عملاء متأخرون في السداد (أكثر من 30 يوم)</p>
              <div className="mt-2 space-y-1">
                {stats.overdueClients.map((client, index) => (
                  <div key={index} className="flex justify-between items-center text-red-700">
                    <span className="font-medium text-sm">{client.name}</span>
                    <span className="text-xs">
                      {client.debt.toFixed(2)} MAD • {client.daysOverdue} يوم
                    </span>
                  </div>
                ))}
              </div>
              {stats.overdueClients.length >= 5 && (
                <p className="text-xs text-red-600 mt-2">+ عملاء آخرون...</p>
              )}
            </div>
          </div>
        </div>
      )}

      {stats.supplierPaymentReminders.length > 0 && (
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-2">
          <div className="flex items-start gap-2">
            <AlertCircle className="text-blue-600 mt-0.5" size={16} />
            <div className="flex-1">
              <p className="font-bold text-blue-800 text-sm">⏰ تذكير: شيكات/ديون الموردين المستحقة</p>
              <div className="mt-2 space-y-2">
                {stats.supplierPaymentReminders.map((r, index) => (
                  <div key={index} className="bg-blue-100 rounded-lg p-2 border border-blue-200">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <p className="font-semibold text-blue-900 text-sm">{r.supplierName}</p>
                        <p className="text-xs text-blue-700">{r.purchaseNumber}</p>
                        <p className="text-xs text-blue-600">
                          {r.paymentType === 'check' ? 'شيك' : 'دين'} • {new Date(r.dueDate).toLocaleDateString('ar-MA')}
                          {r.daysOverdue > 0 ? ` • متأخر ${r.daysOverdue} يوم` : ''}
                        </p>
                        {r.paymentType === 'check' && r.checkNumber && (
                          <p className="text-xs text-blue-600">
                            شيك #{r.checkNumber}{r.bankName ? ` - ${r.bankName}` : ''}
                          </p>
                        )}
                      </div>
                      <div className="text-left">
                        <p className="text-sm font-bold text-blue-900">{r.amount.toFixed(2)} MAD</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {stats.chequesCount > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-2">
          <div className="flex items-start gap-2">
            <Calendar className="text-amber-600 mt-0.5" size={16} />
            <div className="flex-1">
              <p className="font-bold text-amber-800 text-sm">شيكات (الفواتير المدفوعة بشيك)</p>
              <div className="mt-2 space-y-2">
                {stats.chequesList.map((cheque, index) => (
                  <div key={index} className="bg-amber-100 rounded-lg p-2 border border-amber-200">
                    <div className="flex justify-between items-start">
                      <div className="flex-1">
                        <p className="font-semibold text-amber-900 text-sm">{cheque.clientName}</p>
                        <p className="text-xs text-amber-700">فاتورة #{cheque.invoiceNumber}</p>
                        <p className="text-xs text-amber-600">
                          شيك #{cheque.checkNumber} - {cheque.checkBank}
                        </p>
                        {cheque.checkDepositDate && (
                          <p className="text-xs text-blue-600">
                            تاريخ الإيداع: {new Date(cheque.checkDepositDate).toLocaleDateString('ar-MA')}
                          </p>
                        )}
                      </div>
                      <div className="text-left">
                        <p className="text-xs text-amber-700">المبلغ: {cheque.totalAmount.toFixed(2)} MAD</p>
                        <p className="text-xs text-green-700">المدفوع: {cheque.paidAmount.toFixed(2)} MAD</p>
                        <p className="text-xs font-bold text-red-700">المتبقي: {cheque.remainingAmount.toFixed(2)} MAD</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
