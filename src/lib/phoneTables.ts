// Téléphone (debout ou couché) : les tableaux marqués « phone-cards » s'affichent
// en cartes (voir index.css). Le nom de chaque colonne est repris de l'en-tête du
// tableau et posé sur les cellules, pour ne pas le réécrire dans chaque page.
export const PHONE_QUERY = 'screen and (max-width: 767px), screen and (max-height: 560px) and (max-width: 1100px)'

const labelTable = (table: HTMLTableElement) => {
  const heads = Array.from(table.tHead?.rows[0]?.cells || [])
  const labels = heads.map(h => (h.textContent || '').replace(/[↑↓▲▼⇅]/g, '').trim())
  const title = labels.findIndex(l => l && l !== 'صورة')
  if (title < 0) return
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      const full = row.cells.length !== heads.length
      Array.from(row.cells).forEach((cell, i) => {
        const kind = full || cell.colSpan > 1 ? 'full'
          : !labels[i] || labels[i] === 'صورة' || cell.querySelector(':scope > input[type="checkbox"]') ? 'plain'
          : i === title ? 'title'
          : /إجراء|تعديل/.test(labels[i]) ? 'actions'
          : /^[\s\-—]*$/.test(cell.textContent || '') && !cell.querySelector('input, select, button, img') ? 'empty' : 'field'
        if (cell.dataset.cell !== kind) cell.dataset.cell = kind
        const label = kind === 'field' ? labels[i] : ''
        if ((cell.dataset.label || '') !== label) cell.dataset.label = label
      })
    }
  }
}

export function startPhoneTables() {
  const phone = window.matchMedia(PHONE_QUERY)
  let queued = false
  const run = () => {
    queued = false
    if (phone.matches) document.querySelectorAll<HTMLTableElement>('table.phone-cards').forEach(labelTable)
  }
  const queue = () => {
    if (queued || !phone.matches) return
    queued = true
    requestAnimationFrame(run)
  }
  new MutationObserver(queue).observe(document.body, { childList: true, subtree: true, characterData: true })
  phone.addEventListener('change', queue)
  queue()
}
