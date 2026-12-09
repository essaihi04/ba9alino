// Normalisation de texte pour la recherche.
// - Met en minuscules (ASCII)
// - Supprime les diacritiques (tashkeel arabe + accents latins)
// - Unifie les variantes arabes:
//   ا/أ/إ/آ -> ا
//   ي/ى/ئ -> ي
//   ة -> ه
//   ؤ -> و
// - Supprime les caractères non alphanumériques (espaces multiples, tirets, tatweel ـ)
export function normalizeSearch(input: string | null | undefined): string {
  if (!input) return ''
  let s = String(input)

  // Supprimer les diacritiques (combining marks: U+064B–U+065F, U+0670, etc.) et autres
  s = s.normalize('NFKD').replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0300-\u036F]/g, '')

  // Supprimer le tatweel (ـ)
  s = s.replace(/\u0640/g, '')

  // Unifier les alefs
  s = s.replace(/[\u0622\u0623\u0625]/g, '\u0627') // آأإ -> ا

  // Unifier yaa et alef maksura
  s = s.replace(/[\u0649\u064A\u0626]/g, '\u064A') // ى ي ئ -> ي

  // taa marbuta -> haa
  s = s.replace(/\u0629/g, '\u0647')

  // hamza on waw -> waw
  s = s.replace(/\u0624/g, '\u0648')

  // hamza isolée
  s = s.replace(/\u0621/g, '')

  // Lowercase pour le latin
  s = s.toLowerCase()

  // Compresser les espaces et trim
  s = s.replace(/\s+/g, ' ').trim()

  return s
}

// Vérifie si haystack contient needle après normalisation des deux.
export function matchesSearch(haystack: string | null | undefined, needle: string | null | undefined): boolean {
  return searchMatches(needle, haystack)
}

// Champs habituels d'un client / produit / fournisseur consultés par la recherche
const DEFAULT_FIELDS = [
  'company_name_ar', 'company_name_en', 'name_ar', 'name_en', 'name', 'contact_person_name',
  'contact_person_phone', 'phone', 'city', 'address', 'sku', 'barcode', 'ice',
]

// Vrai si l'un des champs de l'objet contient la recherche (tous les mots, dans n'importe quel ordre)
export function recordMatches(record: any, query: string | null | undefined, fields: string[] = DEFAULT_FIELDS): boolean {
  const q = normalizeSearch(query)
  if (!q) return true
  return searchMatches(query, ...fields.map(f => record?.[f]))
}

// Recherche GÉNÉRALE, utilisée par toutes les barres de recherche :
// chaque mot tapé doit se trouver quelque part (début, milieu ou fin) dans
// l'un des champs, dans n'importe quel ordre. « 1kg كسكس » trouve
// « كسكس رقيق كنز1kg » ; « 0612 » trouve le téléphone « 06 12 34 56 78 ».
export function searchMatches(query: string | null | undefined, ...fields: any[]): boolean {
  const q = normalizeSearch(query)
  if (!q) return true
  const parts = fields.map(f => (f === null || f === undefined ? '' : String(f)))
  const hay = normalizeSearch(parts.join(' '))
  const compact = hay.replace(/[\s.\-_/]/g, '')
  return q.split(' ').every(word => hay.includes(word) || compact.includes(word.replace(/[\s.\-_/]/g, '')))
}
