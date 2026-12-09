// Proposition automatique du conditionnement d'achat d'un produit.
//
// Le commerçant ne devrait presque jamais avoir à choisir : on pré-remplit la
// ligne d'achat, et il corrige seulement si la proposition est fausse.
// Ordre de confiance :
//   1. le dernier achat connu du produit ;
//   2. le nom : gros sac (« 10كغ ») -> au kilo, en sacs de ce poids ;
//   3. la famille du produit (blé au kilo, huile en carton ou au litre…) ;
//   4. un emballage avec poids ou code-barres -> à la pièce ;
//   5. sinon au kilo (vrac).
// Le nombre de pièces par carton n'est jamais deviné (il varie selon la marque),
// ni le poids pour carton / paquet / sac (il multiplierait le stock).

import type { PackagingMode, RememberedPurchaseUnit, UnitType } from './units'

export interface ProductSize {
  /** Contenu d'une pièce, en kilo ou en litre. */
  amount: number
  measure: 'kilo' | 'litre'
}

const SIZE_UNITS: Array<{ names: string[]; measure: 'kilo' | 'litre'; toBase: number }> = [
  { names: ['kg', 'kgs', 'kilo', 'كغ', 'كلغ', 'كغم', 'كلغم', 'كيلو'], measure: 'kilo', toBase: 1 },
  { names: ['g', 'gr', 'grs', 'غ', 'غم', 'غرام', 'جرام'], measure: 'kilo', toBase: 0.001 },
  { names: ['ml', 'مل'], measure: 'litre', toBase: 0.001 },
  { names: ['cl', 'سل'], measure: 'litre', toBase: 0.01 },
  { names: ['l', 'lt', 'litre', 'litres', 'لتر'], measure: 'litre', toBase: 1 },
]

const LETTERS = 'a-z\\u00C0-\\u024F\\u0621-\\u064A'
const SIZE_NAMES = SIZE_UNITS.flatMap(u => u.names).sort((a, b) => b.length - a.length)
const SIZE_REGEX = new RegExp(
  `(?:(\\d{1,3})\\s*[x×*]\\s*)?(\\d+(?:[.,]\\d+)?)\\s*(${SIZE_NAMES.join('|')})(?![${LETTERS}])`,
  'i'
)

/** Lit le poids ou la contenance dans le nom : « 200g », « 10كغ », « 4 x 125 g », « 25 cl ». */
export const parseSizeFromName = (name?: string | null): ProductSize | null => {
  const match = SIZE_REGEX.exec(String(name || ''))
  if (!match) return null
  const unit = SIZE_UNITS.find(u => u.names.includes(match[3].toLowerCase()))
  if (!unit) return null
  const count = match[1] ? Number(match[1]) : 1
  const amount = Number((count * Number(match[2].replace(',', '.')) * unit.toBase).toFixed(4))
  return amount > 0 ? { amount, measure: unit.measure } : null
}

// --- Familles de produits ---

type FamilyKind =
  /** Denrée vendue au poids : au kilo sans emballage marqué, sinon à la pièce. */
  | 'weighed'
  /** Liquide : en carton quand il est en bouteilles, au litre quand il est en vrac. */
  | 'liquid'
  /** Produit emballé acheté par carton. */
  | 'carton'
  /** Petits sachets vendus par paquet ou bande. */
  | 'sachet'

interface ProductFamily {
  kind: FamilyKind
  label: string
  words: string[]
}

// L'ordre compte : la première famille trouvée gagne (« زيتون » avant « زيت »).
const FAMILIES: ProductFamily[] = [
  { kind: 'sachet', label: 'أكياس صغيرة', words: ['ساشي', 'ساشيات', 'sachet', 'sachets', 'stick', 'sticks', 'dosette', 'dosettes'] },
  {
    kind: 'weighed',
    label: 'يباع بالميزان',
    words: [
      // céréales et farines
      'قمح', 'شعير', 'ذرة', 'دقيق', 'طحين', 'فرينة', 'فارينا', 'سميد', 'سميدة', 'نخالة', 'ble', 'orge', 'mais', 'farine', 'semoule', 'son',
      // légumineuses et riz
      'عدس', 'حمص', 'فول', 'لوبيا', 'جلبانة', 'قطاني', 'ارز', 'روز', 'lentilles', 'lentille', 'pois', 'feves', 'haricots', 'riz',
      // sucre et sel en vrac
      'سنيدة', 'سكر', 'ملح', 'sucre', 'sel',
      // épices
      'توابل', 'عطرية', 'كمون', 'ابزار', 'كركم', 'قرفة', 'زنجبيل', 'سكينجبير', 'تحميرة', 'فلفل', 'epices', 'cumin', 'poivre', 'curcuma', 'cannelle', 'gingembre', 'paprika',
      // fruits secs et olives
      'لوز', 'كركاع', 'جوز', 'تمر', 'زبيب', 'كاوكاو', 'فستق', 'سمسم', 'جنجلان', 'زيتون', 'amandes', 'noix', 'dattes', 'raisins', 'cacahuetes', 'sesame', 'olives',
      // fruits et légumes
      'خضر', 'فواكه', 'بطاطس', 'بطاطا', 'بصل', 'ثوم', 'جزر', 'legumes', 'fruits', 'pommes', 'oignons', 'ail', 'carottes',
    ],
  },
  {
    kind: 'liquid',
    label: 'سائل',
    words: ['زيت', 'خل', 'جافيل', 'ماء الزهر', 'huile', 'vinaigre', 'javel'],
  },
  {
    kind: 'carton',
    label: 'يشترى بالكرتون',
    words: [
      // boissons et laitages
      'مشروب', 'مشروبات', 'عصير', 'حليب', 'لبن', 'رايب', 'ياغورت', 'دانون', 'ماء', 'مونادا', 'boisson', 'boissons', 'soda', 'jus', 'lait', 'yaourt', 'eau', 'raib',
      // conserves
      'مصبرات', 'معلبات', 'طون', 'سردين', 'مطيشة', 'مربى', 'conserve', 'conserves', 'thon', 'sardines', 'sardine', 'tomate', 'confiture', 'mayonnaise', 'ketchup', 'moutarde', 'مايونيز', 'موطارد', 'كاتشب',
      // épicerie sèche emballée
      'بسكويت', 'شوكولاتة', 'حلويات', 'شيبس', 'اتاي', 'شاي', 'قهوة', 'اندومي', 'biscuit', 'biscuits', 'chocolat', 'chips', 'the', 'cafe', 'bonbons',
      // hygiène et entretien
      'صابون', 'تيد', 'مسحوق', 'شامبو', 'حفاضات', 'savon', 'lessive', 'detergent', 'shampoing', 'shampooing', 'couches',
      // œufs
      'بيض', 'oeufs', 'oeuf',
    ],
  },
]

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا') // أ إ آ -> ا
    .replace(/ى/g, 'ي') // ى -> ي
    .replace(/œ/g, 'oe')
    .normalize('NFD')
    .replace(/[̀-ًͯ-ٕـ]/g, '')

// Mot entier, avec l'article arabe « ال » et les préfixes « و / ب / ل » tolérés.
const FAMILY_MATCHERS = FAMILIES.map(family => ({
  family,
  regex: new RegExp(
    `(?:^|[^${LETTERS}])(?:و|ب|ل)?(?:ال)?(?:${family.words.map(normalize).join('|')})(?![${LETTERS}])`,
    'i'
  ),
}))

export const detectProductFamily = (text?: string | null): ProductFamily | null => {
  const normalized = normalize(String(text || ''))
  return FAMILY_MATCHERS.find(m => m.regex.test(normalized))?.family || null
}

// --- Proposition ---

export interface PurchaseUnitSuggestion extends RememberedPurchaseUnit {
  /** 'history' : repris du dernier achat. 'auto' : deviné d'après le produit. */
  source: 'history' | 'auto'
  /** Explication courte montrée au commerçant. */
  reason: string
  size: ProductSize | null
}

/** À partir de ce poids, le produit est traité comme un sac vendu au kilo. */
const BULK_SACK_MIN_KG = 5
/** À partir de cette contenance, un liquide est traité comme du vrac au litre. */
const BULK_LIQUID_MIN_L = 20

const looksLikeBarcode = (sku?: string | null) => /^\d{8}$|^\d{12,14}$/.test(String(sku || '').trim())

const auto = (
  unit_type: UnitType,
  reason: string,
  size: ProductSize | null,
  packaging_mode: PackagingMode = 'none',
  weight_per_unit: number | null = null
): PurchaseUnitSuggestion => ({ unit_type, units_per_carton: null, weight_per_unit, packaging_mode, source: 'auto', reason, size })

export const suggestPurchaseUnit = (
  product: { name_ar?: string | null; sku?: string | null; category_name?: string | null },
  last?: RememberedPurchaseUnit | null
): PurchaseUnitSuggestion => {
  const size = parseSizeFromName(product.name_ar)
  if (last) return { ...last, source: 'history', reason: 'كما في آخر شراء لهذا المنتج', size }

  if (size?.measure === 'kilo' && size.amount >= BULK_SACK_MIN_KG) {
    return auto('kilo', `كيس ${size.amount} كغ — الثمن بالكيلو`, size, 'sachet', size.amount)
  }
  if (size?.measure === 'litre' && size.amount >= BULK_LIQUID_MIN_L) {
    return auto('litre', `وعاء ${size.amount} لتر — الثمن باللتر`, size, 'sachet', size.amount)
  }

  // Le nom décide d'abord ; la catégorie ne sert que si le nom ne dit rien.
  const family = detectProductFamily(product.name_ar) || detectProductFamily(product.category_name)
  const packaged = Boolean(size) || looksLikeBarcode(product.sku)

  if (family?.kind === 'sachet') return auto('paquet', 'أكياس صغيرة تشترى بالباكيت', size)
  if (family?.kind === 'weighed') {
    return size ? auto('unit', 'منتوج معبأ يباع بالعدد', size) : auto('kilo', 'منتوج يباع بالميزان', size)
  }
  if (family?.kind === 'liquid') {
    return packaged ? auto('carton', 'قنينات تشترى بالكرتون', size) : auto('litre', 'سائل يباع باللتر', size)
  }
  if (family?.kind === 'carton') return auto('carton', 'منتوج يشترى بالكرتون', size)

  if (packaged) return auto('unit', 'منتوج معبأ يباع بالعدد', size)
  return auto('kilo', 'منتوج يباع بالميزان', size)
}
