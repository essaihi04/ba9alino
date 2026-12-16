const $ = (id) => document.getElementById(id)

const ERRORS = {
  BAD_KEY: 'المفتاح غير صحيح.',
  NO_KEY: 'أدخل المفتاح أولا.',
  NETWORK: 'لا يمكن الوصول إلى الخادم. تحقق من الإنترنت ثم أعد المحاولة.',
  SERVER: 'الخادم لم يرسل النسخة. أعد المحاولة لاحقا.',
  CORRUPT: 'النسخة وصلت ناقصة ولم تُحفظ. أعد المحاولة.',
  DISK_FULL: 'لا توجد مساحة كافية على القرص.',
  WRITE: 'لا يمكن الكتابة في المجلد.',
  OPEN: 'لا يمكن فتح المجلد.',
  NO_ENCRYPTION: 'لا يمكن حفظ المفتاح بأمان على هذا الحاسوب.',
  BUSY: 'التحميل جار…'
}

function say(text, kind) {
  $('msg').textContent = text
  $('msg').className = kind || ''
}
const sayError = (code) => say(ERRORS[code] || 'حدث خطأ. أعد المحاولة.', 'err')

// ba9alino_20261215.dump -> 15/12/2026
const dayOf = (f) => f.replace(/^ba9alino_(\d{4})(\d{2})(\d{2})\.dump$/, '$3/$2/$1')

async function refresh() {
  const s = await window.coffre.state()
  $('keyForm').hidden = s.hasKey
  $('btnForget').hidden = !s.hasKey || s.bundled
  $('btnDownload').disabled = !s.hasKey
  $('folder').textContent = s.folder
  const rows = s.copies.map((c) => {
    const li = document.createElement('li')
    const day = document.createElement('span')
    const size = document.createElement('span')
    day.textContent = `نسخة ${dayOf(c.file)}`
    size.textContent = `${(c.size / 1024 / 1024).toFixed(1)} Mo`
    size.dir = 'ltr'
    li.append(day, size)
    return li
  })
  if (!rows.length) {
    const li = document.createElement('li')
    li.textContent = 'لا توجد أي نسخة بعد.'
    rows.push(li)
  }
  $('copies').replaceChildren(...rows)
}

$('keyForm').addEventListener('submit', async (e) => {
  e.preventDefault()
  $('btnKey').disabled = true
  say('جاري التحقق…')
  const r = await window.coffre.setKey($('key').value)
  $('btnKey').disabled = false
  if (!r.ok) return sayError(r.error)
  $('key').value = ''
  say('تم حفظ المفتاح ✓', 'ok')
  refresh()
})

$('btnDownload').addEventListener('click', async () => {
  $('btnDownload').disabled = true
  $('bar').style.width = '0%'
  $('progress').hidden = false
  say('جاري التحميل…')
  const r = await window.coffre.download()
  $('progress').hidden = true
  await refresh()
  if (!r.ok) return sayError(r.error)
  say(r.already ? 'آخر نسخة موجودة من قبل وهي سليمة ✓' : 'تم تحميل النسخة والتحقق منها ✓', 'ok')
})

$('btnFolder').addEventListener('click', async () => {
  const r = await window.coffre.openFolder()
  if (!r.ok) sayError(r.error)
})

$('btnForget').addEventListener('click', async () => {
  const r = await window.coffre.forgetKey()
  if (!r.ok) return sayError(r.error)
  say('تم حذف المفتاح من هذا الحاسوب.', 'ok')
  refresh()
})

window.coffre.onProgress((pct) => { $('bar').style.width = `${pct}%` })
refresh()
