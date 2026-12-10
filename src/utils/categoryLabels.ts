export const CATEGORY_LABELS_AR: Record<string, string> = {
  A: 'زبون خاص / Spécial (A)',
  B: 'الجملة / Grossiste (B)',
  C: 'نصف الجملة / Semi-grossiste (C)',
  D: 'مول الحانوت / Détaillant (D)',
  E: 'التقسيط / Détail (E)'
}

export function getCategoryLabelArabic(tier?: string): string {
  if (!tier) return ''
  return CATEGORY_LABELS_AR[tier] || tier
}

/** Nom court d'un niveau de prix (A..E), pour les en-têtes et badges. */
export const TIER_SHORT_LABELS_AR: Record<string, string> = {
  A: 'زبون خاص',
  B: 'الجملة',
  C: 'نصف الجملة',
  D: 'مول الحانوت',
  E: 'التقسيط'
}

/** Accepte 'A', 'a' ou 'price_a' et renvoie le nom court ; sinon la valeur telle quelle. */
export function getTierShortLabel(tier?: string | null): string {
  if (!tier) return ''
  const key = String(tier).trim().replace(/^price_/i, '').toUpperCase()
  return TIER_SHORT_LABELS_AR[key] || String(tier)
}
