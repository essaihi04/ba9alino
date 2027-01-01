// Compte de connexion d'un employé : création, nouveau mot de passe et envoi par
// WhatsApp. Le mot de passe n'est gardé nulle part en clair : il n'est visible
// qu'au moment où il est créé.
import { supabase } from './supabase'
import { whatsappPhone } from './clientLink'

const LOGIN_URL = 'https://ba9alino.ma/login'

export interface AccountInfo { login: string; password: string }
export interface EmployeeAccount { id: string; name: string; role: string }

/** Espace ouvert par le compte. null = administrateur : jamais créé automatiquement. */
export const accountRoleFor = (employeeRole: string): 'commercial' | 'employee' | null =>
  employeeRole === 'admin' ? null : employeeRole === 'commercial' ? 'commercial' : 'employee'

/** Identifiant proposé : le numéro de téléphone, sans espaces (0612345678). */
export const loginFromPhone = (phone: string) => {
  const international = whatsappPhone(phone)
  return international?.startsWith('212') ? `0${international.slice(3)}` : String(phone || '').replace(/\D/g, '')
}

/** Mot de passe proposé : premier mot du nom + 2027 (« Omar aftis » → omar2027). */
export const passwordFromName = (name: string) => {
  const first = String(name || '').trim().split(/\s+/)[0].toLowerCase()
  return first.length >= 2 ? `${first}2027` : newPassword()
}

/** 8 caractères au hasard, sans ceux qui se confondent (0/o, 1/l/i). */
export const newPassword = () => {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  const out: string[] = []
  while (out.length < 8) {
    const n = crypto.getRandomValues(new Uint8Array(1))[0]
    if (n < 248) out.push(letters[n % letters.length]) // 248 = 8 × 31 : tirage égal
  }
  return out.join('')
}

const call = async (fn: string, args: Record<string, unknown>) => {
  // Paramètre demandé par la fonction mais non utilisé : les droits viennent de la connexion
  const { data, error } = await supabase.rpc(fn, { p_admin_password: '', ...args })
  if (error) throw String((error as any).code) === '23505' ? new Error('name_exists') : error
  return data as any
}

export async function findEmployeeAccount(employeeId: string): Promise<EmployeeAccount | null> {
  const rows = await call('virtual_list_accounts', {})
  const row = (Array.isArray(rows) ? rows : []).find((a: any) => a.employee_id === employeeId)
  return row ? { id: row.id, name: row.name, role: row.role } : null
}

/** Employé supprimé : ses comptes ne doivent plus ouvrir l'application. */
export async function deleteEmployeeAccounts(employeeId: string): Promise<void> {
  const rows = await call('virtual_list_accounts', {})
  for (const a of (Array.isArray(rows) ? rows : []).filter((r: any) => r.employee_id === employeeId)) await deleteAccount(a.id)
}

export async function deleteAccount(id: string): Promise<void> {
  const removed = await call('virtual_delete_account', { p_id: id })
  if (!removed?.success && removed?.error !== 'not_found') throw new Error(String(removed?.error || 'failed'))
}

export const listAccounts = async (): Promise<any[]> => {
  const rows = await call('virtual_list_accounts', {})
  return Array.isArray(rows) ? rows : []
}

export async function createEmployeeAccount(employeeId: string, role: string, login: string, password: string): Promise<AccountInfo> {
  const name = login.trim().toLowerCase()
  const result = await call('virtual_create_account', { p_name: name, p_password: password, p_role: role, p_employee_id: employeeId })
  if (!result?.success) throw new Error(String(result?.error || 'failed'))
  return { login: name, password }
}

/** Nouveau mot de passe : le compte est refait avec le même identifiant et les mêmes droits. */
export async function resetEmployeePassword(employeeId: string, account: EmployeeAccount, password: string): Promise<AccountInfo> {
  const removed = await call('virtual_delete_account', { p_id: account.id })
  if (!removed?.success) throw new Error(String(removed?.error || 'failed'))
  return createEmployeeAccount(employeeId, account.role, account.name, password)
}

export const accountErrorText = (e: any) => {
  const msg = String(e?.message || e || '')
  return msg === 'name_exists' ? 'اسم الدخول هذا مستعمل من قبل. اختر اسما آخر.' : msg || 'خطأ غير معروف'
}

/** Sans mot de passe (`null`) : rappel de l'identifiant et du lien, le mot de passe ne change pas. */
export const accountMessage = (employeeName: string, a: { login: string; password: string | null }) => [
  `السلام عليكم ${employeeName.trim()} 👋`,
  'هذه معلومات الدخول إلى تطبيق Ba9alino:',
  `الرابط: ${LOGIN_URL}`,
  `الاسم: ${a.login}`,
  ...(a.password
    ? [`كلمة المرور: ${a.password}`, 'لا تشارك هذه المعلومات مع أي شخص.']
    : ['كلمة المرور لم تتغير. إذا نسيتها فاطلب كلمة جديدة من الإدارة.']),
].join('\n')

export const accountWhatsAppUrl = (phone: string, employeeName: string, a: { login: string; password: string | null }) =>
  `https://wa.me/${whatsappPhone(phone) || ''}?text=${encodeURIComponent(accountMessage(employeeName, a))}`
