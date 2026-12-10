// Familles de produits en cartes horizontales, chacune avec son icône et sa couleur
// (page commande du commercial).
import {
  Apple, Backpack, Bath, Bean, Beef, CakeSlice, Candy, Cherry, Citrus, Coffee, Cookie,
  CupSoda, Droplet, Egg, Fish, FlaskConical, GlassWater, Hammer, IceCream2, LayoutGrid,
  Leaf, Lollipop, Milk, Nut, Package, Pizza, ScrollText, Shirt, ShoppingBasket,
  Smartphone, Sparkles, SprayCan, UtensilsCrossed, Wheat,
  type LucideIcon,
} from 'lucide-react'

interface Category { id: string; name_ar: string }

export interface FamilyStyle {
  icon: LucideIcon
  /** Couleur de l'icône et du contour actif */
  color: string
  /** Dégradé doux du fond de l'icône */
  from: string
  to: string
}

const S = (icon: LucideIcon, color: string, from: string, to: string): FamilyStyle => ({ icon, color, from, to })

// Mot-clé (arabe ou français) → icône + couleur. L'ordre compte : le plus précis d'abord.
const FAMILIES: Array<[RegExp, FamilyStyle]> = [
  [/مشروبات غازية|غاز|soda/i, S(CupSoda, '#E11D48', '#FFE4E6', '#FECDD3')],
  [/عصير|jus/i, S(Citrus, '#EA580C', '#FFEDD5', '#FED7AA')],
  [/مياه|ماء|eau/i, S(GlassWater, '#0284C7', '#E0F2FE', '#BAE6FD')],
  [/مشروب|boisson/i, S(CupSoda, '#DB2777', '#FCE7F3', '#FBCFE8')],
  [/مشتقات الحليب|ياغورت|yaourt/i, S(Milk, '#7C3AED', '#EDE9FE', '#DDD6FE')],
  [/فرماج|جبن|fromage/i, S(Pizza, '#CA8A04', '#FEF9C3', '#FDE68A')],
  [/حليب|lait/i, S(Milk, '#2563EB', '#DBEAFE', '#BFDBFE')],
  [/زيت|huile/i, S(Droplet, '#CA8A04', '#FEF9C3', '#FEF08A')],
  [/خل|vinaigre/i, S(FlaskConical, '#65A30D', '#ECFCCB', '#D9F99D')],
  [/دقيق|قمح|سميدة|farine|semoule/i, S(Wheat, '#D97706', '#FEF3C7', '#FDE68A')],
  [/عجائن|عجين|شعرية|كسكس|pâte|pate/i, S(UtensilsCrossed, '#EA580C', '#FFEDD5', '#FED7AA')],
  [/حبوب|قطاني|عدس|لوبية|légum/i, S(Bean, '#92400E', '#FEF3C7', '#FCD34D')],
  [/فواكه جافة|كركاع|لوز|fruits secs/i, S(Nut, '#B45309', '#FFEDD5', '#FDBA74')],
  [/فواكه|خضر|fruit|légume/i, S(Apple, '#16A34A', '#DCFCE7', '#BBF7D0')],
  [/سمك|سردين|طون|poisson|thon|sardine/i, S(Fish, '#0891B2', '#CFFAFE', '#A5F3FC')],
  [/مصبرات|معلبات|conserve/i, S(Package, '#0D9488', '#CCFBF1', '#99F6E4')],
  [/لحوم|viande/i, S(Beef, '#DC2626', '#FEE2E2', '#FECACA')],
  [/بيض|oeuf|œuf/i, S(Egg, '#D97706', '#FFFBEB', '#FEF3C7')],
  [/شاي|اتاي|أتاي|thé/i, S(Leaf, '#15803D', '#DCFCE7', '#BBF7D0')],
  [/قهوة|نسكافي|café|cafe/i, S(Coffee, '#78350F', '#F5E6D3', '#E7CBA9')],
  [/سكر|sucre/i, S(Candy, '#DB2777', '#FCE7F3', '#FBCFE8')],
  [/شوكولا|شكلاط|chocolat/i, S(Candy, '#7C2D12', '#F5E6D3', '#E7CBA9')],
  [/مربى|confiture/i, S(Cherry, '#BE123C', '#FFE4E6', '#FECDD3')],
  [/بسكويت|biscuit/i, S(Cookie, '#B45309', '#FEF3C7', '#FDE68A')],
  [/حلويات|خمار|فلون|gâteau|gateau|flan/i, S(CakeSlice, '#C026D3', '#FAE8FF', '#F5D0FE')],
  [/بيمو|سلعة رقيقة|bonbon/i, S(Lollipop, '#E11D48', '#FFE4E6', '#FBCFE8')],
  [/مثلجات|glace/i, S(IceCream2, '#0EA5E9', '#E0F2FE', '#BAE6FD')],
  [/توابل|épice|epice/i, S(Leaf, '#C2410C', '#FFEDD5', '#FDBA74')],
  [/الورق الصحي|ورق|papier/i, S(ScrollText, '#64748B', '#F1F5F9', '#E2E8F0')],
  [/شمبوان|shampo/i, S(Bath, '#9333EA', '#F3E8FF', '#E9D5FF')],
  [/صابون|معجون|savon|dentifrice/i, S(Bath, '#0891B2', '#CFFAFE', '#A5F3FC')],
  [/تنظيف|منظف|جافيل|nettoy|deterg/i, S(SprayCan, '#0EA5E9', '#E0F2FE', '#BAE6FD')],
  [/تجميل|cosm/i, S(Sparkles, '#DB2777', '#FCE7F3', '#FBCFE8')],
  [/مطبخ|cuisine/i, S(UtensilsCrossed, '#475569', '#F1F5F9', '#E2E8F0')],
  [/مدرسي|scolaire/i, S(Backpack, '#4F46E5', '#E0E7FF', '#C7D2FE')],
  [/إلكترونيات|الكترونيات|électron|electron/i, S(Smartphone, '#334155', '#E2E8F0', '#CBD5E1')],
  [/ملابس|vêtement/i, S(Shirt, '#7C3AED', '#EDE9FE', '#DDD6FE')],
  [/البناء|construction/i, S(Hammer, '#57534E', '#F5F5F4', '#E7E5E4')],
  [/مواد غذائية|بقالة|alimentation|épicerie/i, S(ShoppingBasket, '#059669', '#D1FAE5', '#A7F3D0')],
]

const DEFAULT_STYLE = S(Package, '#64748B', '#F1F5F9', '#E2E8F0')
export const ALL_STYLE = S(LayoutGrid, '#059669', '#D1FAE5', '#6EE7B7')

export const familyStyle = (name: string): FamilyStyle =>
  FAMILIES.find(([re]) => re.test(name))?.[1] || DEFAULT_STYLE

/** Pastille d'icône moderne : carré arrondi en dégradé doux. */
export function FamilyBadge({ style, size = 52 }: { style: FamilyStyle; size?: number }) {
  const Icon = style.icon
  return (
    <span
      className="flex items-center justify-center rounded-2xl shadow-sm"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${style.from}, ${style.to})`,
        boxShadow: `0 4px 10px -4px ${style.color}55`,
      }}
    >
      <Icon size={Math.round(size * 0.52)} color={style.color} strokeWidth={2.2} />
    </span>
  )
}

interface Props {
  categories: Category[]
  selected: string | null
  onSelect: (id: string | null) => void
  counts: Record<string, number>
}

export default function CategoryChips({ categories, selected, onSelect, counts }: Props) {
  const visible = categories.filter(c => (counts[c.id] || 0) > 0)
  const chip = (style: FamilyStyle, active: boolean, key: string, label: string, onClick: () => void) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      className="flex-shrink-0 w-[88px] rounded-2xl flex flex-col items-center gap-1.5 px-1 pt-2.5 pb-2 border-2 transition-all"
      style={{
        background: active ? style.from : '#FFFFFF',
        borderColor: active ? style.color : '#F1F5F9',
      }}
    >
      <FamilyBadge style={style} />
      <span
        className="text-[12px] font-bold leading-tight text-center line-clamp-2 min-h-[30px]"
        style={{ color: active ? style.color : '#475569' }}
      >
        {label}
      </span>
    </button>
  )
  return (
    <div className="flex gap-2 overflow-x-auto px-3 py-2" style={{ scrollbarWidth: 'none' }}>
      {chip(ALL_STYLE, selected === null, '__all__', 'جميع المنتوجات', () => onSelect(null))}
      {visible.map(c => chip(familyStyle(c.name_ar), selected === c.id, c.id, c.name_ar, () => onSelect(c.id)))}
    </div>
  )
}
