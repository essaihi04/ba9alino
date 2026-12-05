import { Search, X } from 'lucide-react'

// Barre de recherche des listes de choix (clients, produits...).
// Affichée en haut des fenêtres de sélection pour éviter de défiler.
export default function ListSearchInput({
  value,
  onChange,
  placeholder = 'ابحث...',
  autoFocus = false,
  className = '',
  count,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  autoFocus?: boolean
  className?: string
  count?: number
}) {
  return (
    <div className={`relative ${className}`} dir="rtl">
      <Search className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        className="w-full pr-10 pl-16 py-2.5 border-2 border-gray-200 rounded-lg focus:border-blue-500 focus:outline-none text-gray-800 bg-white"
      />
      <div className="absolute left-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
        {typeof count === 'number' && value && (
          <span className="text-xs text-gray-500">{count}</span>
        )}
        {value && (
          <button type="button" onClick={() => onChange('')} className="p-1 text-gray-400 hover:text-gray-600" aria-label="مسح">
            <X size={16} />
          </button>
        )}
      </div>
    </div>
  )
}
