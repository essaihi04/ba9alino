import {
  FileText, ShoppingCart, Package, Box, Users, BarChart3, Boxes, Banknote, DollarSign,
  ArrowRight, CreditCard, Building, TrendingDown, UserCheck, Warehouse, Key, Undo2,
  type LucideIcon,
} from 'lucide-react'

// Pages de l'interface admin (grille d'accueil + barre de raccourcis).
export interface AdminMenuItem {
  label: string
  path: string
  icon: LucideIcon
  color: string
}

export const ADMIN_MENU: AdminMenuItem[] = [
  { label: 'لوحة التحكم', path: '/dashboard', icon: BarChart3, color: 'text-indigo-600' },
  { label: 'كايس', path: '/pos', icon: ShoppingCart, color: 'text-green-600' },
  { label: 'المبيعات', path: '/invoices', icon: FileText, color: 'text-blue-600' },
  { label: 'الطلبات', path: '/orders', icon: FileText, color: 'text-indigo-600' },
  { label: 'المرتجعات', path: '/returns', icon: Undo2, color: 'text-orange-600' },
  { label: 'الديون', path: '/credits', icon: DollarSign, color: 'text-red-600' },
  { label: 'أرصدة لمزود', path: '/supplier-credits', icon: CreditCard, color: 'text-purple-600' },
  { label: 'المصاريف', path: '/expenses', icon: TrendingDown, color: 'text-red-600' },
  { label: 'الأداء', path: '/payments', icon: Banknote, color: 'text-emerald-600' },
  { label: 'الموظفين', path: '/employees', icon: UserCheck, color: 'text-indigo-600' },
  { label: 'إحصائيات البائعين', path: '/seller-stats', icon: BarChart3, color: 'text-purple-600' },
  { label: 'الحسابات', path: '/user-accounts', icon: Key, color: 'text-red-600' },
  { label: 'المنتوجات', path: '/products', icon: Package, color: 'text-purple-600' },
  { label: 'العائلات', path: '/families', icon: Box, color: 'text-purple-600' },
  { label: 'المخازن', path: '/warehouses', icon: Warehouse, color: 'text-blue-600' },
  { label: 'المخزون', path: '/stock', icon: Boxes, color: 'text-teal-600' },
  { label: 'نقل المخزون', path: '/stock-transfers', icon: ArrowRight, color: 'text-orange-600' },
  { label: 'لشرا', path: '/purchases', icon: Boxes, color: 'text-orange-600' },
  { label: 'لمزود', path: '/suppliers', icon: Building, color: 'text-gray-600' },
  { label: 'الزبناء', path: '/clients', icon: Users, color: 'text-cyan-600' },
  { label: 'العروض', path: '/promotions', icon: BarChart3, color: 'text-emerald-600' },
]

/** Page du menu correspondant à une adresse (/invoices/12/edit -> /invoices). */
export function menuPathFor(pathname: string): string | null {
  let best: AdminMenuItem | null = null
  for (const item of ADMIN_MENU) {
    if (pathname === item.path || pathname.startsWith(item.path + '/')) {
      if (!best || item.path.length > best.path.length) best = item
    }
  }
  return best ? best.path : null
}
