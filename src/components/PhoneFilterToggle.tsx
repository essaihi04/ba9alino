import { SlidersHorizontal, ChevronDown } from 'lucide-react'

/** Téléphone seulement : ouvre / replie les filtres pour laisser la place à la liste. */
export default function PhoneFilterToggle({ open, onToggle, count = 0 }: { open: boolean; onToggle: () => void; count?: number }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="phone-keep hidden phone:flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-sm font-bold"
    >
      <SlidersHorizontal size={16} />
      {open ? 'إخفاء التصفية' : 'التصفية'}
      {count > 0 && <span className="bg-blue-600 text-white rounded-full px-2 text-xs">{count}</span>}
      <ChevronDown size={16} className={open ? 'rotate-180' : ''} />
    </button>
  )
}
