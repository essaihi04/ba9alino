// Barre de progression des remises sur la commande (promotions « global / discount »).
// Les paliers viennent des promotions actives : quantité minimale → % de remise.

interface Step { min: number; percent: number }

interface Props {
  /** Quantité actuelle de la commande (même règle que le calcul des promotions). */
  quantity: number
  steps: Step[]
}

export default function PromoProgress({ quantity, steps }: Props) {
  const sorted = [...steps].filter(s => s.min > 0 && s.percent > 0).sort((a, b) => a.min - b.min)
  if (sorted.length === 0) return null
  const max = sorted[sorted.length - 1].min
  const pct = Math.min(100, (quantity / max) * 100)
  const reached = sorted.filter(s => quantity >= s.min).pop()
  const next = sorted.find(s => quantity < s.min)

  return (
    <div className="bg-white px-4 pt-3 pb-2">
      <div className="flex items-center justify-between text-xs mb-1">
        <span className="flex items-center gap-1.5 font-bold text-gray-700">
          <span className="w-3 h-3 rounded-full bg-amber-400 inline-block" />
          {Number(quantity.toFixed(2))} مادة
        </span>
        <span className={reached ? 'font-bold text-emerald-600' : 'text-gray-500'}>
          {reached
            ? `خصم ${reached.percent}% ✓`
            : next ? `باقي ${Number((next.min - quantity).toFixed(2))} للخصم ${next.percent}%` : ''}
        </span>
      </div>
      <div className="relative h-2.5 rounded-full bg-gray-100 overflow-visible">
        <div className="h-full rounded-full bg-gradient-to-l from-amber-400 to-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        {sorted.map(s => (
          <span
            key={s.min}
            className={`absolute -top-0.5 w-0.5 h-3.5 ${quantity >= s.min ? 'bg-emerald-600' : 'bg-gray-300'}`}
            style={{ right: `${(s.min / max) * 100}%` }}
          />
        ))}
      </div>
      <div className="relative h-8 text-[11px] font-bold text-gray-500">
        {sorted.map(s => (
          <span
            key={s.min}
            className="absolute top-1 -translate-x-1/2 text-center leading-tight"
            style={{ right: `${(s.min / max) * 100}%`, transform: 'translateX(50%)' }}
          >
            {s.min}
            <br />
            <span className={quantity >= s.min ? 'text-emerald-600' : 'text-gray-400'}>{s.percent}%</span>
          </span>
        ))}
      </div>
    </div>
  )
}
