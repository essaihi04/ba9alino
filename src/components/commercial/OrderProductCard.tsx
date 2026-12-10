// Carte produit de la page commande du commercial : image, nom, prix de l'unité
// choisie (carton, pièce, kilo…), contenu du carton, prix de la pièce, offre,
// et gros bouton « ajouter ».
import { BadgePercent, Coins, Gift, Minus, Package, Plus, ShoppingCart } from 'lucide-react'
import { SALE_UNIT_ICONS } from '../SaleUnitsEditor'
import { unitLabel } from '../../utils/units'

export interface CardUnit {
  unit: string
  price: number
  /** Pièces contenues (carton, paquet, sac) ; 1 sinon. */
  pieces: number
}

interface Props {
  name: string
  imageUrl?: string
  outOfStock: boolean
  units: CardUnit[]
  selectedUnit: string
  onSelectUnit: (unit: string) => void
  /** Prix d'une pièce (pour « ثمن 1 pièce »). */
  piecePrice: number
  promoText?: string | null
  inCartQty: number
  onAdd: () => void
  onInc: () => void
  onDec: () => void
  onEditQty: () => void
}

const money = (n: number) => `${Number(n || 0).toFixed(2)} دم`

export default function OrderProductCard(props: Props) {
  const { name, imageUrl, outOfStock, units, selectedUnit, piecePrice, promoText, inCartQty } = props
  const current = units.find(u => u.unit === selectedUnit) || units[0]
  const isPack = !!current && current.pieces > 1

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-3">
      <div className="flex gap-3">
        {/* Image + unité */}
        <div className="w-28 flex-shrink-0 flex flex-col items-center gap-2">
          <div className="relative w-28 h-24 flex items-center justify-center">
            {imageUrl ? (
              <img src={imageUrl} alt={name} className="max-w-full max-h-full object-contain" loading="lazy" />
            ) : (
              <Package size={44} className="text-gray-300" />
            )}
            {outOfStock && (
              <span className="absolute inset-0 bg-black/45 rounded-xl flex items-center justify-center text-white text-xs font-bold">
                نفذ المخزون
              </span>
            )}
          </div>
          <div className="text-xl font-extrabold text-gray-900 whitespace-nowrap">{money(current?.price || 0)}</div>
          <div className="w-full text-center text-sm font-bold text-gray-600 bg-gray-100 rounded-lg py-1">
            {unitLabel(current?.unit || 'unit')}
          </div>
        </div>

        {/* Détails */}
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <h3 className="text-[15px] font-bold text-gray-900 leading-snug line-clamp-2">{name}</h3>

          {/* Choix de l'unité */}
          {units.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {units.map(u => {
                const Icon = SALE_UNIT_ICONS[u.unit]
                const active = u.unit === current?.unit
                return (
                  <button
                    key={u.unit}
                    type="button"
                    onClick={() => props.onSelectUnit(u.unit)}
                    className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold border transition-colors ${
                      active ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-white text-gray-600 border-gray-200'
                    }`}
                  >
                    {Icon && <Icon size={13} />}
                    {unitLabel(u.unit)}
                  </button>
                )
              })}
            </div>
          )}

          {/* Contenu du carton + prix de la pièce */}
          {isPack && (
            <div className="grid grid-cols-2 gap-1.5">
              <div className="bg-amber-50 rounded-xl px-2 py-1.5 flex items-center gap-1.5">
                <Gift size={20} className="text-amber-500 flex-shrink-0" />
                <span className="text-lg font-extrabold text-gray-800">{current.pieces}</span>
                <span className="text-[11px] font-bold text-gray-600 leading-tight">pièce في ال{unitLabel(current.unit)}</span>
              </div>
              <div className="bg-emerald-50 rounded-xl px-2 py-1.5 flex items-center gap-1.5">
                <Coins size={20} className="text-amber-500 flex-shrink-0" />
                <span className="text-sm font-extrabold text-gray-800 whitespace-nowrap">{money(piecePrice || current.price / current.pieces)}</span>
                <span className="text-[11px] font-bold text-gray-600 leading-tight">ثمن 1 pièce</span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 mt-auto">
            {promoText && (
              <span className="flex items-center gap-1 text-sm font-bold text-orange-600 whitespace-nowrap">
                <BadgePercent size={20} className="text-orange-500" />
                {promoText}
              </span>
            )}
            {inCartQty > 0 ? (
              <div className="flex-1 flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-full p-1">
                <button type="button" onClick={props.onInc} className="w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center">
                  <Plus size={20} />
                </button>
                <button type="button" onClick={props.onEditQty} className="flex-1 text-center text-lg font-extrabold text-gray-800">
                  {Number(inCartQty.toFixed(3))}
                </button>
                <button type="button" onClick={props.onDec} className="w-10 h-10 rounded-full bg-white border border-gray-200 text-gray-700 flex items-center justify-center">
                  <Minus size={20} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={props.onAdd}
                disabled={outOfStock}
                className="flex-1 flex items-center justify-center gap-2 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white py-3 text-base font-extrabold disabled:bg-gray-300 transition-colors"
              >
                <ShoppingCart size={20} />
                أضف إلى السلة
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
