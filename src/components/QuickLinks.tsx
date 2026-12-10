import { useMemo } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { shortcutsFor } from '../lib/pageUsage'

// Barre de raccourcis (admin, PC) : les pages qu'on ouvre le plus souvent depuis
// la page courante, apprises de l'historique d'ouverture. Ctrl + clic (ou clic
// molette) ouvre la page dans une nouvelle fenêtre / un nouvel onglet, pour
// garder plusieurs pages ouvertes en même temps.

interface QuickLinksProps {
  max?: number
  className?: string
  /** Version compacte (icône + texte court) pour la caisse */
  compact?: boolean
}

export default function QuickLinks({ max = 7, className = '', compact = false }: QuickLinksProps) {
  const { pathname } = useLocation()
  const items = useMemo(() => shortcutsFor(pathname, max), [pathname, max])
  if (items.length === 0) return null

  return (
    <nav className={`flex items-center gap-1 overflow-x-auto ${className}`} aria-label="اختصارات">
      {items.map((item) => {
        const Icon = item.icon
        return (
          <Link
            key={item.path}
            to={item.path}
            title={`${item.label} — Ctrl + clic : نافذة جديدة`}
            className={`flex items-center gap-1 whitespace-nowrap rounded-lg border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 transition-colors ${compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1 text-sm'}`}
          >
            <Icon size={compact ? 14 : 16} className={item.color} />
            <span className="font-semibold text-gray-700">{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}
