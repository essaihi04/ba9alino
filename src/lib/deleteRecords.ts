// Supprimer des fiches cochées (clients, fournisseurs, employés, dépenses...).
//
// Règle : une fiche qui a un historique (ventes, paiements, stock...) n'est pas
// effacée, elle est DÉSACTIVÉE et disparaît des listes. L'effacer détacherait ses
// factures (client_id vidé) ou emporterait ses paiements (ON DELETE CASCADE).
// Une fiche sans historique est effacée, sa copie va dans `deleted_records`.
import { supabase } from './supabase'
import { cancelReturn, currentActor } from './returns'
import { invoiceRemaining, isBillableInvoice } from './invoiceBalance'
import { revokeClientLink } from './clientLink'
import { deleteAccount, deleteEmployeeAccounts, listAccounts } from './employeeAccount'
import { isGenericClientName, GENERAL_CLIENT_NAME } from './generalClient'

export interface DeleteItem {
  id: string
  title: string
  sub?: string
  amount?: number
  /** Signalé en orange sous la ligne */
  note?: string
  /** Raison pour laquelle cette ligne ne sera pas supprimée */
  blocked?: string
}

export interface DeleteSpec {
  /** « حذف 3 … » */
  what: string
  load: (ids: string[]) => Promise<DeleteItem[]>
  effects: (items: DeleteItem[]) => string[]
  warning?: (items: DeleteItem[]) => string | null
  remove: (id: string, reason: string) => Promise<void>
}

/** Fiches affichées : is_active est NULL pour beaucoup de clients, ils sont actifs. */
export const isActiveRow = (row: any) => row?.is_active !== false

const KEPT_NOTE = 'له سجل : يخفى من اللوائح ولا يمسح'
const JOURNAL_MISSING = ['42P01', 'PGRST205', 'PGRST204']

/** Efface UNE ligne après en avoir gardé une copie (qui, quand, pourquoi). */
export async function removeRow(table: string, id: string, label: string, reason: string) {
  const { data: row, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle()
  if (error) throw error
  if (!row) return // déjà effacée (autre poste)
  const { password_hash: _secret, ...copy } = row as any
  const actor = await currentActor()
  const { error: logErr } = await supabase.from('deleted_records').insert({
    entity: table, entity_id: id, label, reason: reason || null, row_data: copy,
    actor_id: actor.id || null, actor_name: actor.name, actor_role: actor.role,
  })
  if (logErr) {
    // Table pas encore créée sur le serveur (migration 2027-01-01) : comme avant, sans copie
    if (!JOURNAL_MISSING.includes(String((logErr as any).code || ''))) throw logErr
    console.warn('deleted_records absent : suppression sans copie')
  }
  const { data: gone, error: delErr } = await supabase.from(table).delete().eq('id', id).select('id')
  if (delErr) throw delErr
  if (!gone || gone.length === 0) throw new Error('لم يتم الحذف (صلاحيات غير كافية)')
}

/** Parmi `ids`, ceux cités dans au moins une des colonnes [table, colonne]. */
async function usedIds(ids: string[], places: [string, string][]): Promise<Set<string>> {
  const out = new Set<string>()
  await Promise.all(places.map(async ([table, column]) => {
    const { data, error } = await supabase.from(table).select(column).in(column, ids)
    if (error) throw error
    for (const r of (data || []) as any[]) out.add(String(r[column]))
  }))
  return out
}

const fetchRows = async (table: string, ids: string[]): Promise<any[]> => {
  const { data, error } = await supabase.from(table).select('*').in('id', ids)
  if (error) throw error
  return (data || []) as any[]
}

const setFields = async (table: string, id: string, fields: Record<string, unknown>) => {
  const { data, error } = await supabase.from(table).update(fields).eq('id', id).select('id')
  if (error) throw error
  if (!data || data.length === 0) throw new Error('لم يتم الحفظ (صلاحيات غير كافية)')
}

export const restoreRow = (table: 'clients' | 'warehouses', id: string) => setFields(table, id, { is_active: true })

const keepOrErase = (items: DeleteItem[], erased: string) => {
  const kept = items.filter(i => i.note).length
  return [
    ...(kept < items.length ? [erased] : []),
    ...(kept ? [`${kept} لها سجل (فواتير، دفعات...) : تخفى من اللوائح ويبقى سجلها وديونها كما هي.`] : []),
  ]
}

// ─── Clients ──────────────────────────────────────────────────────────────
const CLIENT_PLACES: [string, string][] = [
  ['orders', 'client_id'], ['invoices', 'client_id'], ['payments', 'client_id'], ['returns', 'client_id'],
  ['visits', 'client_id'], ['coupon_usage', 'client_id'],
]
const clientName = (c: any) => String(c?.company_name_ar || c?.contact_person_name || 'بدون اسم')

/** Le client de passage utilisé par la caisse (la fiche la plus ancienne). */
async function generalClient(): Promise<string | null> {
  const { data, error } = await supabase.from('clients').select('id').eq('company_name_ar', GENERAL_CLIENT_NAME)
    .order('created_at', { ascending: true, nullsFirst: true }).limit(1)
  if (error) throw error
  return data?.[0]?.id ? String(data[0].id) : null
}

export const clientsSpec: DeleteSpec = {
  what: 'زبون',
  load: async ids => {
    const [rows, used, general, inv] = await Promise.all([
      fetchRows('clients', ids),
      usedIds(ids, CLIENT_PLACES),
      generalClient(),
      supabase.from('invoices').select('client_id, order_id, status, total_amount, paid_amount, amount_paid, payment_method, payments(amount, status, order_id)').in('client_id', ids),
    ])
    if (inv.error) throw inv.error
    const debt = new Map<string, number>()
    for (const i of ((inv.data || []) as any[]).filter(isBillableInvoice)) {
      debt.set(i.client_id, (debt.get(i.client_id) || 0) + invoiceRemaining(i))
    }
    return rows.map(c => {
      const owed = debt.get(c.id) || 0
      return {
        id: c.id,
        title: clientName(c),
        sub: [c.contact_person_phone, c.city || c.address].filter(Boolean).join(' · ') || undefined,
        note: used.has(c.id) ? (owed > 0.009 && !isGenericClientName(c.company_name_ar) ? `عليه دين ${owed.toFixed(2)} MAD · ${KEPT_NOTE}` : KEPT_NOTE) : undefined,
        blocked: c.id === general ? 'زبون عام تستعمله الكايس' : c.is_active === false ? 'محذوف من قبل' : undefined,
      }
    })
  },
  effects: items => [...keepOrErase(items, 'تمسح بطاقة الزبون الذي ليس له أي سجل.'), 'يتوقف رابط الطلب الخاص بالزبون.'],
  warning: items => (items.some(i => i.note?.startsWith('عليه دين')) ? 'بعض الزبناء عليهم ديون : تبقى الديون في صفحة الديون.' : null),
  remove: async (id, reason) => {
    const [used, rows, general] = await Promise.all([usedIds([id], CLIENT_PLACES), fetchRows('clients', [id]), generalClient()])
    if (id === general) throw new Error('زبون عام تستعمله الكايس')
    if (used.has(id)) {
      await revokeClientLink(id)
      await setFields('clients', id, { is_active: false })
    } else await removeRow('clients', id, clientName(rows[0]), reason)
  },
}

// ─── Fournisseurs ─────────────────────────────────────────────────────────
const SUPPLIER_PLACES: [string, string][] = [['purchases', 'supplier_id'], ['supplier_payments', 'supplier_id'], ['stock', 'supplier_id']]

async function supplierKept(rows: any[]) {
  const used = await usedIds(rows.map(s => s.id), SUPPLIER_PLACES)
  for (const s of rows) if (Number(s.opening_balance) > 0) used.add(s.id)
  return used
}

export const suppliersSpec: DeleteSpec = {
  what: 'مورد',
  load: async ids => {
    const rows = await fetchRows('suppliers', ids)
    const used = await supplierKept(rows)
    return rows.map(s => ({
      id: s.id,
      title: String(s.name_ar || s.name_en || ''),
      sub: s.contact_person_phone || s.phone || undefined,
      note: used.has(s.id) ? KEPT_NOTE : undefined,
      blocked: used.has(s.id) && s.is_active === false ? 'غير نشط من قبل وله سجل' : undefined,
    }))
  },
  effects: items => keepOrErase(items, 'تمسح بطاقة المورد الذي ليس له أي سجل.'),
  remove: async (id, reason) => {
    const rows = await fetchRows('suppliers', [id])
    if (rows.length === 0) return
    if ((await supplierKept(rows)).has(id)) await setFields('suppliers', id, { is_active: false })
    else await removeRow('suppliers', id, String(rows[0].name_ar || ''), reason)
  },
}

// ─── Employés ─────────────────────────────────────────────────────────────
const EMPLOYEE_PLACES: [string, string][] = [
  ['payments', 'collected_by'], ['employee_transactions', 'employee_id'], ['invoices', 'employee_id'], ['invoices', 'created_by'],
  ['orders', 'employee_id'], ['orders', 'created_by'], ['clients', 'commercial_id'], ['clients', 'created_by'],
  ['visits', 'commercial_id'], ['cash_sessions', 'employee_id'], ['expenses', 'employee_id'],
]

export const employeesSpec: DeleteSpec = {
  what: 'موظف',
  load: async ids => {
    const [rows, used] = await Promise.all([fetchRows('employees', ids), usedIds(ids, EMPLOYEE_PLACES)])
    return rows.map(e => ({
      id: e.id,
      title: String(e.name || ''),
      sub: e.phone || undefined,
      note: used.has(e.id) ? KEPT_NOTE : undefined,
      blocked: used.has(e.id) && e.status === 'inactive' ? 'غير نشط من قبل وله سجل' : undefined,
    }))
  },
  effects: items => [...keepOrErase(items, 'تمسح بطاقة الموظف الذي ليس له أي سجل.'), 'يحذف حساب الدخول الخاص به : لن يستطيع الدخول إلى التطبيق.'],
  remove: async (id, reason) => {
    const [rows, used] = await Promise.all([fetchRows('employees', [id]), usedIds([id], EMPLOYEE_PLACES)])
    if (rows.length === 0) return
    await deleteEmployeeAccounts(id)
    if (used.has(id)) await setFields('employees', id, { status: 'inactive', updated_at: new Date().toISOString() })
    else await removeRow('employees', id, String(rows[0].name || ''), reason)
  },
}

// ─── Dépôts ───────────────────────────────────────────────────────────────
const WAREHOUSE_PLACES: [string, string][] = [
  ['orders', 'warehouse_id'], ['invoices', 'warehouse_id'], ['purchases', 'warehouse_id'], ['returns', 'warehouse_id'],
  ['stock_movements', 'warehouse_id'], ['cash_sessions', 'warehouse_id'],
  ['stock_transfers', 'from_warehouse_id'], ['stock_transfers', 'to_warehouse_id'],
]

async function warehouseState(ids: string[]) {
  const [rows, used, stock, active] = await Promise.all([
    fetchRows('warehouses', ids),
    usedIds(ids, WAREHOUSE_PLACES),
    supabase.from('warehouse_stock').select('warehouse_id').in('warehouse_id', ids).gt('quantity', 0),
    supabase.from('warehouses').select('id').eq('is_active', true),
  ])
  if (stock.error) throw stock.error
  if (active.error) throw active.error
  const full = new Set(((stock.data || []) as any[]).map(s => String(s.warehouse_id)))
  const others = (id: string) => ((active.data || []) as any[]).some(w => w.id !== id)
  const blocked = (w: any) => full.has(w.id) ? 'فيه سلعة : انقلها أو بعها أولا'
    : w.is_default ? 'المخزن الرئيسي'
    : !others(w.id) ? 'آخر مخزن نشط'
    : used.has(w.id) && w.is_active === false ? 'محذوف من قبل' : undefined
  return { rows, used, blocked }
}

export const warehousesSpec: DeleteSpec = {
  what: 'مخزن',
  load: async ids => {
    const { rows, used, blocked } = await warehouseState(ids)
    return rows.map(w => ({ id: w.id, title: String(w.name || ''), sub: w.address || undefined, note: used.has(w.id) ? KEPT_NOTE : undefined, blocked: blocked(w) }))
  },
  effects: items => keepOrErase(items, 'يمسح المخزن الذي ليس له أي سجل.'),
  remove: async (id, reason) => {
    const { rows, used, blocked } = await warehouseState([id])
    if (rows.length === 0) return
    const why = blocked(rows[0])
    if (why) throw new Error(why)
    if (used.has(id)) await setFields('warehouses', id, { is_active: false })
    else await removeRow('warehouses', id, String(rows[0].name || ''), reason)
  },
}

// ─── Dépenses (dont les salaires, lus dans employee_transactions) ─────────
const expenseSource = (id: string) => id.startsWith('salary-')
  ? { table: 'employee_transactions', rowId: id.slice('salary-'.length) }
  : { table: 'expenses', rowId: id }
const expenseLabel = (row: any, salary: boolean) => String(row?.description || row?.notes || (salary ? 'راتب الموظف' : 'مصروف'))

export const expensesSpec: DeleteSpec = {
  what: 'مصروف',
  load: async ids => {
    const all = ids.map(id => ({ id, ...expenseSource(id) }))
    const out: DeleteItem[] = []
    for (const table of ['expenses', 'employee_transactions']) {
      const mine = all.filter(x => x.table === table)
      if (!mine.length) continue
      const rows = await fetchRows(table, mine.map(x => x.rowId))
      for (const x of mine) {
        const r = rows.find(y => y.id === x.rowId)
        if (r) out.push({ id: x.id, title: expenseLabel(r, table !== 'expenses'), sub: String(r.date || r.transaction_date || '').slice(0, 10), amount: Number(r.amount) || 0 })
      }
    }
    return out
  },
  effects: items => ['تحذف المصاريف ولا تحسب بعد في المجموع.', ...(items.some(i => i.id.startsWith('salary-')) ? ['يحذف أيضا أداء الراتب من حساب الموظف.'] : [])],
  remove: async (id, reason) => {
    const { table, rowId } = expenseSource(id)
    const rows = await fetchRows(table, [rowId])
    if (rows.length) await removeRow(table, rowId, expenseLabel(rows[0], table !== 'expenses'), reason)
  },
}

// ─── Promotions, coupons ──────────────────────────────────────────────────
export const promotionsSpec: DeleteSpec = {
  what: 'عرض',
  load: async ids => (await fetchRows('promotions', ids)).map(p => ({ id: p.id, title: String(p.title || 'عرض') })),
  effects: () => ['يتوقف العرض في الكايس وعند التجار. الفواتير القديمة لا تتغير.'],
  remove: async (id, reason) => {
    const rows = await fetchRows('promotions', [id])
    if (rows.length) await removeRow('promotions', id, String(rows[0].title || ''), reason)
  },
}

export const couponsSpec: DeleteSpec = {
  what: 'كوبون',
  load: async ids => {
    const [rows, used] = await Promise.all([fetchRows('coupons', ids), usedIds(ids, [['coupon_usage', 'coupon_id']])])
    return rows.map(c => ({
      id: c.id, title: String(c.code || ''), sub: c.description_ar || undefined,
      note: used.has(c.id) ? 'استعمل من قبل : يتوقف ولا يمسح' : undefined,
      blocked: used.has(c.id) && c.is_active === false ? 'متوقف من قبل' : undefined,
    }))
  },
  effects: () => ['لا يمكن استعمال الكوبون بعد الحذف. الفواتير القديمة لا تتغير.'],
  remove: async (id, reason) => {
    const [rows, used] = await Promise.all([fetchRows('coupons', [id]), usedIds([id], [['coupon_usage', 'coupon_id']])])
    if (rows.length === 0) return
    if (used.has(id)) await setFields('coupons', id, { is_active: false })
    else await removeRow('coupons', id, String(rows[0].code || ''), reason)
  },
}

// ─── Comptes de connexion ─────────────────────────────────────────────────
export const accountsSpec: DeleteSpec = {
  what: 'حساب',
  load: async ids => (await listAccounts()).filter(a => ids.includes(a.id)).map(a => ({ id: a.id, title: String(a.name || '') })),
  effects: () => ['لن يستطيع صاحب الحساب الدخول إلى التطبيق.', 'لا تحذف بطاقة الموظف ولا مبيعاته.'],
  remove: id => deleteAccount(id),
}

export const usersSpec: DeleteSpec = {
  what: 'مستخدم',
  load: async ids => {
    const [rows, me] = await Promise.all([fetchRows('user_accounts', ids), supabase.auth.getUser()])
    const user = me.data?.user
    return rows.map(u => ({
      id: u.id,
      title: String(u.full_name || u.username || ''),
      sub: u.email || undefined,
      blocked: user && (u.auth_user_id === user.id || u.id === user.id || (u.email && u.email === user.email)) ? 'هذا حسابك' : undefined,
    }))
  },
  effects: () => ['يحذف حساب المستخدم. قد يبقى مسجلا في نظام المصادقة.'],
  remove: async (id, reason) => {
    const rows = await fetchRows('user_accounts', [id])
    if (rows.length) await removeRow('user_accounts', id, String(rows[0].username || ''), reason)
  },
}

// ─── Retours ──────────────────────────────────────────────────────────────
export const returnsSpec: DeleteSpec = {
  what: 'مرتجع',
  load: async ids => (await fetchRows('returns', ids)).map(r => ({
    id: r.id,
    title: String(r.client_name || 'زبون نقدي'),
    sub: `${r.return_number || ''}${r.invoice_number ? ` · ${r.invoice_number}` : ''}`,
    amount: Number(r.total_amount) || 0,
    note: r.status === 'validated' && Number(r.cash_amount) > 0 ? `استرجع الزبون ${Number(r.cash_amount).toFixed(2)} MAD نقدا` : undefined,
    blocked: !['pending', 'validated'].includes(r.status) ? 'ملغى من قبل'
      : r.status === 'validated' && r.settlement === 'ticket' ? `سطر في الفاتورة ${r.invoice_number || ''} : احذف السطر من الفاتورة` : undefined,
  })),
  effects: () => ['تخرج السلعة المرجعة من المخزون.', 'يرجع الدين على الزبون ويلغى الرصيد (avoir).', 'يبقى المرتجع في السجل مع سبب الإلغاء.'],
  warning: items => (items.some(i => i.note) ? 'استرجع من الزبون المبلغ الذي أعطي له نقدا.' : null),
  remove: (id, reason) => cancelReturn(id, reason || 'حذف'),
}

// ─── Transferts de stock ──────────────────────────────────────────────────
export const transfersSpec: DeleteSpec = {
  what: 'طلب نقل',
  load: async ids => (await fetchRows('stock_transfers', ids)).map(t => ({
    id: t.id,
    title: `طلب نقل ${String(t.created_at || '').slice(0, 10)}`,
    blocked: t.status === 'completed' ? 'تم نقل السلعة : سجل نقلا معاكسا لإرجاعها' : t.status === 'cancelled' ? 'ملغى من قبل' : undefined,
  })),
  effects: () => ['يلغى طلب النقل. لا يتغير المخزون.'],
  remove: async id => {
    // Seulement s'il attend encore : il a pu être validé entre-temps sur un autre poste
    const { data, error } = await supabase.from('stock_transfers').update({ status: 'cancelled' }).eq('id', id).eq('status', 'pending').select('id')
    if (error) throw error
    if (!data || data.length === 0) throw new Error('تغيرت حالة هذا الطلب : أعد تحميل الصفحة')
  },
}
