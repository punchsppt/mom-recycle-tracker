'use client'

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'

// ── Types ────────────────────────────────────────────────────────────

type Entry = {
  id: string
  item: string
  date: string
  weight: number | null
  pricePerKg: number | null
  total: number | null
  receiptUrl?: string | null
  _type?: string // populated from backend enrichment
  createdTime?: string // Notion creation timestamp for secondary sort
}

interface LatestPriceInfo {
  pricePerKg: number
  date: string
}

type LatestPriceMap = Record<string, LatestPriceInfo>

// ── Updated Categories matching actual waste-bank receipt ─────────────

interface CategoryDef {
  key: string
  icon: string
  activeBg: string; activeBorder: string
  inactiveBg: string; inactiveBorder: string
  badgeBg: string; badgeText: string
  defaultPrice: number | null
}

const CATEGORIES: CategoryDef[] = [
  { key: 'ขวดน้ำดื่มใสแกะ',              icon: '🧴', activeBg: 'bg-sky-500',   activeBorder: 'border-sky-500',   inactiveBg: 'bg-sky-50',  inactiveBorder: 'border-sky-200',   badgeBg: 'bg-sky-100',  badgeText: 'text-sky-700',  defaultPrice: 8.5 },
  { key: 'ขวดน้ำดื่มใสไม่แกะ',           icon: '🫙', activeBg: 'bg-cyan-500',  activeBorder: 'border-cyan-500',  inactiveBg: 'bg-cyan-50', inactiveBorder: 'border-cyan-200',  badgeBg: 'bg-cyan-100', badgeText: 'text-cyan-700', defaultPrice: 7.5 },
  { key: 'พลาสติกรวม (เหนียว)',          icon: '♻️', activeBg: 'bg-teal-500',  activeBorder: 'border-teal-500',  inactiveBg: 'bg-teal-50', inactiveBorder: 'border-teal-200',  badgeBg: 'bg-teal-100', badgeText: 'text-teal-700', defaultPrice: 4.5 },
  { key: 'กระดาษลัง',                    icon: '📦', activeBg: 'bg-amber-500', activeBorder: 'border-amber-500', inactiveBg: 'bg-amber-50', inactiveBorder: 'border-amber-200', badgeBg: 'bg-amber-100',badgeText: 'text-amber-700',defaultPrice: 4.5 },
  { key: 'กระดาษเล่ม',                   icon: '📄', activeBg: 'bg-orange-500',activeBorder: 'border-orange-500',inactiveBg: 'bg-orange-50',inactiveBorder: 'border-orange-200',badgeBg: 'bg-orange-100',badgeText: 'text-orange-700',defaultPrice: 2 },
  { key: 'ขวดแก้ว',                      icon: '🍾', activeBg: 'bg-emerald-500',activeBorder: 'border-emerald-500',inactiveBg: 'bg-emerald-50',inactiveBorder: 'border-emerald-200',badgeBg: 'bg-emerald-100',badgeText: 'text-emerald-700',defaultPrice: 1 },
  { key: 'เหล็ก (รวม)',                  icon: '⚙️', activeBg: 'bg-rose-500',  activeBorder: 'border-rose-500',  inactiveBg: 'bg-rose-50',  inactiveBorder: 'border-rose-200',  badgeBg: 'bg-rose-100', badgeText: 'text-rose-700', defaultPrice: 7.5 },
  { key: 'อื่นๆ',                        icon: '📋', activeBg: 'bg-violet-500',activeBorder: 'border-violet-500',inactiveBg: 'bg-violet-50', inactiveBorder: 'border-violet-200', badgeBg: 'bg-violet-100',badgeText: 'text-violet-700',defaultPrice: null },
]

const CATEGORY_MAP: Record<string, CategoryDef> = {}
CATEGORIES.forEach(c => { CATEGORY_MAP[c.key] = c })

function getCat(key: string): CategoryDef { return CATEGORY_MAP[key] || CATEGORIES[CATEGORIES.length - 1] }

// ── Notion page → Entry converter ───────────────────────────────────

function notioPageToEntry(page: Record<string, unknown>): Entry {
  const props = (page as any).properties as Record<string, unknown> | undefined
  const getDate = (n: string): string => {
    const p = props?.[n] as { type?: string; date?: { start?: string } } | undefined
    if (p?.type === 'date' && p.date?.start) return p.date.start
    return ''
  }
  const getText = (n: string): string => {
    const p = props?.[n] as { type?: string; title?: Array<{ text?: { content?: string } }> } | undefined
    if (p?.type === 'title' && p.title?.length) return p.title[0].text?.content || ''
    return ''
  }
  const getNumber = (n: string): number | null => {
    const p = props?.[n] as { type?: string; number?: number | null } | undefined
    return p?.type === 'number' ? p.number ?? null : null
  }
  // Prefer _receiptUrl from backend enrichment, fall back to extracting from Notion files
  let receiptUrl: string | null = null
  if ((page as any)._receiptUrl) {
    receiptUrl = (page as any)._receiptUrl as string | null
  } else {
    const filesProp = props?.['Receipt'] as { type?: string; files?: Array<{ type?: string; external?: { url?: string }; file?: { url?: string } }> } | undefined
    if (filesProp?.type === 'files' && filesProp.files && filesProp.files.length > 0) {
      const f = filesProp.files[0]
      if (f.type === 'external' && f.external?.url) receiptUrl = f.external.url
      else if (f.type === 'file' && f.file?.url) receiptUrl = f.file.url
    }
  }
  // Extract record type from backend enrichment or Notion properties directly
  const entryType = (page as any)._type || extractRecordType(props)
  return {
    id: String((page as any).id || ''),
    item: getText('Item'), date: getDate('Date'),
    weight: getNumber('Weight'), pricePerKg: getNumber('PricePerKg'), total: getNumber('Total'),
    receiptUrl, _type: entryType,
    createdTime: (page as any).created_time ?? undefined,
  }
}

// Helper to extract record type from Notion Type property — default "ขายขยะ" for older records
function extractRecordType(props: Record<string, unknown> | undefined): string {
  const t = props?.Type as { type?: string; select?: { name?: string } } | undefined
  if (t?.type === 'select' && t.select?.name) return t.select.name
  return 'ขายขยะ'
}


// ── Thai locale helpers ─────────────────────────────────────────────

const MONTHS_TH     = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']
const MONTHS_SHORT  = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
function thaiYear(gy: number) { return gy + 543 }
function formatDateThai(ds: string) {
  if (!ds) return '-'
  const parts = ds.split('-')
  if (parts.length !== 3) return ds
  const d = parseInt(parts[2]), m = parseInt(parts[1]), y = parseInt(parts[0])
  return `${d} ${MONTHS_SHORT[m - 1]} ${thaiYear(y)}`
}
function formatCalcDetail(w: number | null, p: number | null) {
  if (w && p) {
    const wd = Number.isInteger(w) ? String(w) : w.toFixed(2)
    const pd = Number.isInteger(p) ? String(p) : p.toFixed(2)
    return `${wd} กก. x ${pd} บ.`
  }
  return ''
}
function getCategoryDisplay(itemName: string) {
  const cat = getCat(itemName)
  for (const c of CATEGORIES) {
    if (itemName.startsWith(c.key)) return { icon: c.icon, bg: c.badgeBg, text: c.badgeText }
  }
  return { icon: cat.icon, bg: cat.badgeBg, text: cat.badgeText }
}

// ── Image compressor via Canvas API ─────────────────────────────────

async function compressImage(file: File, maxWidth = 1200, quality = 0.75): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      let w = img.naturalWidth, h = img.naturalHeight
      if (w > maxWidth) { h *= maxWidth / w; w = maxWidth }
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, w, h)
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas export failed')), 'image/jpeg', quality)
      URL.revokeObjectURL(img.src)
    }
    img.onerror = () => reject(new Error('Failed to load image'))
    img.src = URL.createObjectURL(file)
  })
}

// ── Photo Upload Reusable Section ────────────────────────────────────

interface PhotoUploadProps {
  fileInputId: string
  ref: React.RefObject<HTMLInputElement | null>
  preview: string | null
  fileName: string
  onSelect: (e: React.ChangeEvent<HTMLInputElement>) => void
  onRemove: () => void
  label: string
  modeColors: 'emerald' | 'red' | 'blue'
}

const PhotoUploadSection = ({ fileInputId, ref, preview, fileName, onSelect, onRemove, label, modeColors }: PhotoUploadProps) => {
  const colors = {
    emerald: { border: 'border-emerald-200', bg: 'bg-emerald-50/50', hoverBg: 'hover:bg-emerald-50/50', hoverBorder: 'hover:border-emerald-300', iconColor: 'text-emerald-500', text: 'text-emerald-600', textBg: 'text-emerald-700' },
    red:    { border: 'border-red-200',     bg: 'bg-red-50/50',     hoverBg: 'hover:bg-red-50/50',     hoverBorder: 'hover:border-red-300',  iconColor: 'text-red-500',     text: 'text-red-600',      textBg: 'text-red-700' },
    blue:   { border: 'border-blue-200',    bg: 'bg-blue-50/50',    hoverBg: 'hover:bg-blue-50/50',    hoverBorder: 'hover:border-blue-300',  iconColor: 'text-blue-500',    text: 'text-blue-600',     textBg: 'text-blue-700' },
  }[modeColors]

  return (
    <div>
      <label className="block text-sm font-semibold text-slate-500 mb-1.5">{label}</label>
      {preview ? (
        <div className={`relative rounded-2xl border-2 border-dashed ${colors.border} ${colors.bg} overflow-hidden group`}>
          <img src={preview} alt="ตัวอย่างรูป" className="w-full max-h-48 object-contain rounded-xl" />
          <button type="button" onClick={onRemove}
            className="absolute top-2 right-2 flex items-center gap-1 px-3 py-1.5 bg-red-500 hover:bg-red-600 text-white text-sm font-semibold rounded-xl shadow-md transition-colors">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/></svg>
            ลบรูป
          </button>
          {fileName && <p className="text-xs text-slate-400 mt-1 px-2 truncate">{fileName}</p>}
        </div>
      ) : (
        <label htmlFor={fileInputId} className={`flex items-center justify-center gap-2 rounded-xl border-2 border-dashed ${colors.border} bg-slate-50 ${colors.hoverBg} ${colors.hoverBorder} py-3 px-4 cursor-pointer transition-all`}>
          <svg className={`w-5 h-5 text-slate-400 ${colors.iconColor}`} viewBox="0 0 24 24" fill="none">
            <path d="M6.5 7.5l3-3h7a2 2 0 012 2v9a2 2 0 01-2 2h-12a2 2 0 01-2-2v-7a2 2 0 012-2h1.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="8.5" cy="14.5" r="2" stroke="currentColor" strokeWidth="1.8"/>
          </svg>
          <span className="text-sm font-semibold text-slate-500">แตะเพื่อถ่ายรูป / แนบใบเสร็จ</span>
          <input id={fileInputId} ref={ref} type="file" accept="image/*" className="hidden" onChange={onSelect} />
        </label>
      )}
    </div>
  )
}

// ── Component ───────────────────────────────────────────────────────

export default function Home() {
  // Form state
  const [formDate, setFormDate]           = useState('')
  const [selectedItem, setSelectedItem]   = useState('')
  const [customItem, setCustomItem]       = useState('')
  const [weight, setWeight]               = useState('')
  const [pricePerKg, setPricePerKg]       = useState('')
  const [manualTotal, setManualTotal]     = useState<number | null>(null)
  const [isLoading, setIsLoading]         = useState(false)
  const [submitStatus, setSubmitStatus]   = useState<'idle' | 'success'>('idle')
  const [optimisticNetBalance, setOptimisticNetBalance] = useState<number>(0)
  const [showAllHistory, setShowAllHistory] = useState(false)
  const [errors, setErrors]               = useState<string[]>([])

  // Photo state (compressed blob stored here, not original file)
  const [photoFile, setPhotoFile]         = useState<Blob | null>(null)
  const [photoPreview, setPhotoPreview]   = useState<string | null>(null)
  const [photoFileName, setPhotoFileName] = useState('')
  const fileInputRef                      = useRef<HTMLInputElement>(null)
  const customInputRef                    = useRef<HTMLTextAreaElement>(null)

  // List state
  const [year, setYear]        = useState(2026)
  const [month, setMonth]      = useState(12)
  const [entries, setEntries]  = useState<Entry[]>([])
  const [loading, setLoading]  = useState(true)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)

  // Scroll reference for history list section
  const historySectionRef = useRef<HTMLDivElement>(null)

  // Track whether to auto-scroll after a successful save
  const [shouldScrollAfterSave, setShouldScrollAfterSave] = useState(false)

  // Delete dedup state — prevents double-tap on delete buttons
  const [deletingId, setDeletingId] = useState<string | null>(null)

  // Copy-to-clipboard toast
  const [copyToast, setCopyToast]   = useState<'idle' | 'copied'>('idle')

  // Auto-scroll to history section after entries refresh
  useEffect(() => {
    if (!shouldScrollAfterSave || !historySectionRef.current) return
    setShouldScrollAfterSave(false)
    setTimeout(() => {
      historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 100)
  }, [shouldScrollAfterSave])

  // Latest price history from Notion — { categoryKey: { pricePerKg, date } }
  const [latestPrices, setLatestPrices] = useState<LatestPriceMap>({})

  // Entry modes: waste sale / funeral deduction / top-up
  const [entryMode, setEntryMode] = useState<'waste' | 'deduction' | 'topup'>('waste')

  // Summary scope toggle — monthly vs all-time
  const [summaryScope, setSummaryScope] = useState<'month' | 'all'>('month')

  // History filter — independent of summary card scope
  const [historyFilter, setHistoryFilter] = useState<'all' | 'month'>('all')

  // All-time aggregate stats
  const [allTimeWaste, setAllTimeWaste] = useState({ total: 0, count: 0 })
  const [allTimeTopUp, setAllTimeTopUp] = useState({ total: 0, count: 0 })
  const [allTimeDeduction, setAllTimeDeduction] = useState({ total: 0, count: 0 })

  // Deduction mode state
  const [dedAmount, setDedAmount] = useState<number | null>(null)
  const [customDedAmount, setCustomDedAmount] = useState<string>('')
  const [deceasedName, setDeceasedName] = useState<string>('')
  const [dedPhotoFile, setDedPhotoFile] = useState<Blob | null>(null)
  const [dedPhotoPreview, setDedPhotoPreview] = useState<string | null>(null)
  const [dedPhotoFileName, setDedPhotoFileName] = useState<string>('')
  const dedFileInputRef = useRef<HTMLInputElement>(null)

  // Top-up mode state
  const [topUpAmount, setTopUpAmount] = useState<string>('')
  const [transferSlipFile, setTransferSlipFile] = useState<Blob | null>(null)
  const [transferSlipPreview, setTransferSlipPreview] = useState<string | null>(null)
  const transferFileInputRef = useRef<HTMLInputElement>(null)

  // Init on mount
  useEffect(() => {
    const d = new Date()
    setFormDate(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)
    setYear(d.getFullYear()); setMonth(d.getMonth()+1)
  }, [])

  // Compute all-time aggregates whenever entries change
  useEffect(() => {
    let wTot = 0, wCnt = 0, tTot = 0, tCnt = 0, dTot = 0, dCnt = 0
    for (const e of entries) {
      if (e._type === 'ขายขยะ') { wTot += e.total ?? 0; wCnt++ }
      else if (e._type === 'เติมเงิน') { tTot += e.total ?? 0; tCnt++ }
      else if (e._type === 'หักฌาปนกิจ') { dTot += e.total ?? 0; dCnt++ }
    }
    setAllTimeWaste({ total: wTot, count: wCnt })
    setAllTimeTopUp({ total: tTot, count: tCnt })
    setAllTimeDeduction({ total: dTot, count: dCnt })
  }, [entries])

  // Fetch latest prices from Notion history on mount
  useEffect(() => {
    let cancelled = false
    fetch('/api/records?latestPrices=true')
      .then(r => r.ok ? r.json() : {})
      .then(data => { if (!cancelled) setLatestPrices(data as LatestPriceMap) })
      .catch(e => console.error('Failed to load latest prices:', e))
    return () => { cancelled = true }
  }, [])

  // Selected category info
  const selectedCat = selectedItem ? getCat(selectedItem) : null
  const effectiveItem = selectedItem === 'อื่นๆ' ? (customItem.trim() || 'อื่นๆ') : selectedItem

  // ── Previous price lookup & comparison ──

  function matchCategoryKey(raw: string): string | null {
    if (!raw) return null
    // Exact match first
    const exactMatch = CATEGORIES.find(c => c.key === raw)
    if (exactMatch) return raw
    // Fuzzy match: strip spaces and compare
    const cleanRaw = raw.replace(/\s/g, '')
    const found = CATEGORIES.find(c => c.key.replace(/\s/g, '') === cleanRaw)
    if (found) return found.key
    // Contains-based fuzzy match
    for (const c of CATEGORIES) {
      const cleanKey = c.key.replace(/\s/g, '')
      if (cleanRaw.includes(cleanKey) || cleanKey.includes(cleanRaw)) return c.key
    }
    return null
  }

  function getPreviousPrice(key: string): LatestPriceInfo | null {
    if (!key) return null
    // Direct map lookup
    if (latestPrices[key]) return latestPrices[key]
    // Try fuzzy match against standard keys
    const matchedKey = matchCategoryKey(key)
    if (matchedKey && latestPrices[matchedKey]) return latestPrices[matchedKey]
    return null
  }

  const prevPriceInfo = getPreviousPrice(selectedItem)

  // Computed values
  const calcW = parseFloat(weight)
  const calcP = parseFloat(pricePerKg)
  const computedTotal = (!isNaN(calcW) && !isNaN(calcP)) ? Math.round(calcW * calcP * 100) / 100 : null

  // Valid inputs (disabled submit visual only)
  const hasValidInputs = !isNaN(calcW) && calcW > 0 && !isNaN(calcP) && calcP > 0

  // ── Computed price diff values (used directly in render) ─────────────
  // Set to null when no comparison should be shown
  let diffBadgeClass: string | null = null
  let diffArrow = ''
  let diffText = ''
  if (prevPriceInfo != null && pricePerKg !== '') {
    var pDiff = calcP - prevPriceInfo.pricePerKg
    if (Math.abs(pDiff) > 0.001) {
      var absD = Math.abs(pDiff).toFixed(2)
      diffBadgeClass = pDiff > 0 ? 'up' : 'down'
      diffArrow = pDiff > 0 ? '\u25B2\uFE0F ขึ้น +' : '\u25BC\uFE0F ลง -'
      diffText = absD + ' บ. จากครั้งก่อน'
    }
  }

  const fetchRecords = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/records`)
      if (res.ok) { const data = await res.json(); setEntries(data.map(notioPageToEntry)); return data }
    } catch(e) { console.error(e) } finally { setLoading(false) }
    return null
  }, [])

  useEffect(() => { fetchRecords() }, [])

  // ── Single chronological sort: newest-first (date desc, createdTime desc) ──
  const sortedRecords = useMemo(() => {
    return [...entries].sort((a, b) => {
      const cmp = (b.date || '').localeCompare(a.date || '')
      if (cmp !== 0) return cmp
      return (b.createdTime ?? '').localeCompare(a.createdTime ?? '')
    })
  }, [entries])

  // Pre-compute running balances for history cards.
  // Iterate backwards over sortedRecords (oldest → newest) so older bottom
  // cards keep their exact balance forever when new records appear above them.
  const entryBalances: Record<string, number> = useMemo(() => {
    const result: Record<string, number> = {}
    let running = 0
    for (let i = sortedRecords.length - 1; i >= 0; i--) {
      const r = sortedRecords[i]
      const signedAmount = r._type === 'หักฌาปนกิจ' ? -Math.abs(r.total ?? 0) : Math.abs(r.total ?? 0)
      running += signedAmount
      result[r.id] = running
    }
    return result
  }, [sortedRecords])

  // ── Monthly filter & display records ──────────────────────────────────

  // Parse ISO date (YYYY-MM-DD) → { year (CE), month (1–12) }
  function parseRecordDate(ds: string) {
    if (!ds) return null
    const parts = ds.split('-')
    if (parts.length !== 3) return null
    return { year: parseInt(parts[0]), month: parseInt(parts[1]) }
  }

  // Records matching the selected year/month (client-side safety net)
  const monthlyRecords = useMemo(() => {
    return sortedRecords.filter(e => {
      const d = parseRecordDate(e.date || '')
      return d && d.year === year && d.month === month
    })
  }, [sortedRecords, year, month])

  // Determine which set to show for history list based on historyFilter — always from sortedRecords
  const historyDisplayRecords = historyFilter === 'month' ? monthlyRecords : sortedRecords

  // Determine which set to show for summary card based on summaryScope
  const displayRecords = summaryScope === 'all' ? sortedRecords : monthlyRecords

  // Handle category selection — auto-fill price from Notion history or fallback
  const handleCategorySelect = (key: string) => {
    setSelectedItem(key)
    const cat = getCat(key)
    if (cat.defaultPrice == null) {
      // "อื่นๆ" — no default, clear price
      setPricePerKg('')
      setManualTotal(null)
    } else if (latestPrices[key]) {
      // Found recent sale of this exact category
      setPricePerKg(String(latestPrices[key].pricePerKg))
      setManualTotal(null)
    } else {
      // No history — use hardcoded default
      setPricePerKg(String(cat.defaultPrice))
      setManualTotal(null)
    }
    if (key !== 'อื่นๆ') setCustomItem('')
  }

  // Auto-focus "อื่นๆ" custom input when it becomes visible
  useEffect(() => {
    if (selectedItem === 'อื่นๆ' && customInputRef.current) {
      customInputRef.current.focus()
    }
  }, [selectedItem])

  // Validate form before submit (mode-aware)
  const validate = (): boolean => {
    const errs: string[] = []
    if (entryMode === 'waste') {
      if (!effectiveItem.trim()) errs.push('กรุณาเลือกประเภทขยะ')
      else if (effectiveItem === 'อื่นๆ' && !customItem.trim()) errs.push('กรุณาระบุชื่อประเภทขยะในช่องข้อความ')
      if (isNaN(calcW) || calcW <= 0) errs.push('กรุณากรอกน้ำหนักมากกว่า 0')
      if (isNaN(calcP) || calcP <= 0) errs.push('กรุณากรอกราคากิโลกรัมมากกว่า 0')
    } else if (entryMode === 'deduction') {
      const amt = dedAmount ?? (customDedAmount ? parseFloat(customDedAmount) : NaN)
      if (isNaN(amt) || amt <= 0) errs.push('กรุณาเลือกหรือกรอกจำนวนเงิน')
    } else if (entryMode === 'topup') {
      const amt = parseFloat(topUpAmount)
      if (isNaN(amt) || amt <= 0) errs.push('กรุณากรอกจำนวนเงินเติม')
    }
    setErrors(errs)
    if (errs.length > 0) {
      setTimeout(() => document.querySelector('.validation-errors')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
    }
    return errs.length === 0
  }

  // Submit handler — supports both JSON and multipart/form-data (mode-aware)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrors([])
    if (!validate()) return
    setIsLoading(true)

    try {
      let dateStr = ''
      let itemStr = ''
      let weightStr = ''
      let priceStr = ''
      let totalStr = ''
      let typeStr = 'ขายขยะ'
      let fileToUpload: Blob | null = null

      if (entryMode === 'waste') {
        const totalVal = manualTotal ?? (isNaN(calcW) || isNaN(calcP) ? null : calcW * calcP)
        dateStr = formDate
        itemStr = effectiveItem
        weightStr = isNaN(calcW) ? '' : String(calcW)
        priceStr = isNaN(calcP) ? '' : String(calcP)
        totalStr = totalVal == null ? '' : String(Number(totalVal.toFixed(2)))
        typeStr = 'ขายขยะ'
        fileToUpload = photoFile
      } else if (entryMode === 'deduction') {
        const amt = dedAmount ?? (customDedAmount ? parseFloat(customDedAmount) : NaN)
        if (isNaN(amt)) throw new Error('กรุณาเลือกหรือกรอกจำนวนเงิน')
        dateStr = formDate
        itemStr = deceasedName.trim() ? `หักฌาปนกิจ (${deceasedName.trim()})` : 'หักฌาปนกิจ'
        weightStr = '0'
        priceStr = '0'
        totalStr = Number(amt).toFixed(2)
        typeStr = 'หักฌาปนกิจ'
        fileToUpload = dedPhotoFile
      } else { // topup
        const amt = parseFloat(topUpAmount)
        if (isNaN(amt) || amt <= 0) throw new Error('กรุณากรอกจำนวนเงินเติม')
        dateStr = formDate
        itemStr = 'เติมเงินเข้าบัญชี'
        weightStr = '0'
        priceStr = '0'
        totalStr = Number(amt).toFixed(2)
        typeStr = 'เติมเงิน'
        fileToUpload = transferSlipFile
      }

      const body = new FormData()
      body.append('date', dateStr)
      body.append('item', itemStr)
      body.append('weight', weightStr)
      body.append('pricePerKg', priceStr)
      body.append('total', totalStr)
      body.append('type', typeStr)
      if (fileToUpload) body.append('receipt_image', fileToUpload)

      const res = await fetch('/api/records', { method: 'POST', body })
      if (res.ok) {
        // Optimistic: compute new total from existing entries + signed new amount
        let optimistic = 0
        for (const e of entries) {
          const t = e._type || 'ขายขยะ'
          optimistic += t === 'หักฌาปนกิจ' ? -(e.total ?? 0) : (e.total ?? 0)
        }
        const signedAmt = typeStr === 'หักฌาปนกิจ' ? -parseFloat(totalStr) : parseFloat(totalStr)
        optimistic += isNaN(signedAmt) ? 0 : signedAmt

        // Reset form fields immediately
        setFormDate('')
        resetForm()

        // Compute next date upfront so form doesn't go blank while background-syncs
        const d = new Date()
        setFormDate(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)

        // Show success toast right away with optimistic balance
        setSubmitStatus('success')
        setOptimisticNetBalance(optimistic)
        setShouldScrollAfterSave(true)
        // Auto-dismiss toast after 4 s
        setTimeout(() => setSubmitStatus('idle'), 4000)

        // Background sync: refresh full records without interrupting UX
        fetchRecords()
      }
    } catch(e: unknown) {
      const msg = e instanceof Error ? e.message : 'เกิดข้อผิดพลาด กรุณาลองใหม่อีกครั้ง'
      console.error(e)
      setErrors([msg])
    }
    finally { setIsLoading(false) }
  }

  // Reset form after success
  const resetForm = () => {
    setSelectedItem(''); setCustomItem(''); setWeight(''); setPricePerKg(''); setManualTotal(null)
    setPhotoFile(null); setPhotoPreview(null); setPhotoFileName('')
    if (fileInputRef.current) fileInputRef.current.value = ''
    setDedAmount(null); setCustomDedAmount(''); setDeceasedName('')
    setDedPhotoFile(null); setDedPhotoPreview(null); setDedPhotoFileName('')
    setTopUpAmount(''); setTransferSlipFile(null); setTransferSlipPreview(null)
    if (dedFileInputRef.current) dedFileInputRef.current.value = ''
    if (transferFileInputRef.current) transferFileInputRef.current.value = ''
  }

  // Photo file selection
  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) { setErrors(['กรุณาเลือกไฟล์รูปภาพเท่านั้น']); return }
    if (file.size > 10 * 1024 * 1024) { setErrors(['ขนาดไฟล์เกิน 10 MB กรุณาเลิกรูปที่เล็กกว่านี้']); return }
    try {
      const compressed = await compressImage(file, 1200, 0.75)
      setPhotoFile(compressed as Blob)
      setPhotoPreview(URL.createObjectURL(compressed))
      setPhotoFileName(file.name)
      setErrors([])
    } catch {
      setErrors(['ไม่สามารถประมวลผลรูปภาพได้'])
    }
  }

  const removePhoto = () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview)
    setPhotoFile(null); setPhotoPreview(null); setPhotoFileName('')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  // Deduction photo handlers
  const handleDedPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) { setErrors(['กรุณาเลือกไฟล์รูปภาพเท่านั้น']); return }
    if (file.size > 10 * 1024 * 1024) { setErrors(['ขนาดไฟล์เกิน 10 MB กรุณาเลิกรูปที่เล็กกว่านี้']); return }
    try {
      const compressed = await compressImage(file, 1200, 0.75)
      setDedPhotoFile(compressed as Blob)
      setDedPhotoPreview(URL.createObjectURL(compressed))
      setDedPhotoFileName(file.name)
      setErrors([])
    } catch { setErrors(['ไม่สามารถประมวลผลรูปภาพได้']) }
  }

  const removeDedPhoto = () => {
    if (dedPhotoPreview) URL.revokeObjectURL(dedPhotoPreview)
    setDedPhotoFile(null); setDedPhotoPreview(null); setDedPhotoFileName('')
    if (dedFileInputRef.current) dedFileInputRef.current.value = ''
  }

  // Transfer slip photo handlers
  const handleTransferSlipChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (!file.type.startsWith('image/')) { setErrors(['กรุณาเลือกไฟล์รูปภาพเท่านั้น']); return }
    if (file.size > 10 * 1024 * 1024) { setErrors(['ขนาดไฟล์เกิน 10 MB กรุณาเลิกรูปที่เล็กกว่านี้']); return }
    try {
      const compressed = await compressImage(file, 1200, 0.75)
      setTransferSlipFile(compressed as Blob)
      setTransferSlipPreview(URL.createObjectURL(compressed))
      setErrors([])
    } catch { setErrors(['ไม่สามารถประมวลผลรูปภาพได้']) }
  }

  const removeTransferSlip = () => {
    if (transferSlipPreview) URL.revokeObjectURL(transferSlipPreview)
    setTransferSlipFile(null); setTransferSlipPreview(null)
    if (transferFileInputRef.current) transferFileInputRef.current.value = ''
  }

  // Delete dedup + toast helper
  const handleDelete = async (id: string) => {
    if (!id || deletingId === id) return
    setDeletingId(id)
    try {
      const res = await fetch(`/api/records?id=${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'ลบไม่สำเร็จ' }))
        console.error('Delete failed:', err)
      }
      fetchRecords()
    } catch(e) { console.error(e) }
    finally {
      setDeletingId(null)
      // Close the confirmation modal regardless of success or failure
      setDeleteId(null)
    }
  }

  // Copy-to-clipboard with brief toast
  const MEMBER_ID = '6251'
  const copyMemberId = async () => {
    try {
      await navigator.clipboard.writeText(MEMBER_ID)
    } catch {
      const el = document.createElement('textarea')
      el.value = MEMBER_ID; el.style.position = 'fixed'; el.style.opacity = '0'
      document.body.appendChild(el); el.select(); document.execCommand('copy'); document.body.removeChild(el)
    }
    setCopyToast('copied')
    setTimeout(() => setCopyToast('idle'), 2000)
  }

  const changeMonth = (dir: -1 | 1) => {
    let m = month + dir, y = year
    if (m < 1) { m = 12; y-- } else if (m > 12) { m = 1; y++ }
    setYear(y); setMonth(m)
  }

  // Unused — replaced by per-type breakdown in the new summary card

  // ── Render ───────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-slate-50 to-slate-100">

      {/* ═══════ HEADER ═══════ */}
      <header className="relative overflow-hidden px-4 pt-6 pb-4">
        <div className="absolute inset-0 bg-gradient-to-br from-emerald-500 via-teal-500 to-cyan-500 opacity-[0.08]" />
        <div className="relative mx-auto max-w-md flex items-center gap-3 mb-2">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center shadow-lg shadow-emerald-500/25">
            <span className="text-xl">♻️</span>
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-800 tracking-tight leading-tight">บันทึกรายได้ขายขยะ</h1>
            <p className="text-sm text-slate-500">บันทึกยอดขายขยะรีไซเคิลง่ายๆ ทุกวัน</p>
          </div>
        </div>
      </header>

      {/* ═══════ MEMBER ID BADGE ═══════ */}
      <section className="relative mx-auto max-w-md px-4 pb-2 -mt-1">
        <div className="bg-white rounded-2xl border border-slate-200/70 shadow-sm shadow-slate-200/50 p-4 flex items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white shadow-md flex-shrink-0 mt-0.5">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M5 3v4M3 5h4M6 17v4m-2-2h4m-2-9h.01M12 12h.01M17 12h.01M8 8h.01M17 8h.01M12 8h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2"/>
              </svg>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-500 tracking-wide uppercase">เลขที่บัญชีสมาชิก</p>
              <p className="text-2xl font-extrabold tracking-wider text-slate-900 leading-tight">{MEMBER_ID}</p>
              <p className="text-xs text-slate-400 mt-0.5 truncate">ธนาคารคัดแยกขยะ เทศบาลเมืองใหม่บางบัวทอง</p>
            </div>
          </div>
          <button onClick={copyMemberId}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-semibold transition-all active:scale-[0.95] flex-shrink-0 ${copyToast === 'copied' ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
            {copyToast === 'copied' ? (
              <>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none"><path d="M4 10l4 4 8-8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
                คัดลอกแล้ว!
              </>
            ) : (
              <>
                <svg width="16" height="16" viewBox="0 0 20 20" fill="none"><rect x="7" y="7" width="10" height="10" rx="2" stroke="currentColor" strokeWidth="1.8"/><path d="M3 13V5a2 2 0 012-2h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/></svg>
                คัดลอก
              </>
            )}
          </button>
        </div>
      </section>

      <div className="mx-auto max-w-md px-4 pb-14 space-y-5">

        {/* ═══════ HERO SUMMARY CARD ═══════ */}
        {(() => {
          // Monthly figures (from displayRecords when scope='month', else all)
          const dFiltered = summaryScope === 'month' ? displayRecords : entries
          const mWasteIncome = dFiltered.filter(e => e._type === 'ขายขยะ').reduce((s, e) => s + (e.total ?? 0), 0)
          const mTopUpIncome = dFiltered.filter(e => e._type === 'เติมเงิน').reduce((s, e) => s + (e.total ?? 0), 0)
          const mDeductionExpense = dFiltered.filter(e => e._type === 'หักฌาปนกิจ').reduce((s, e) => s + (e.total ?? 0), 0)
          const mNetBalance = mWasteIncome + mTopUpIncome - mDeductionExpense
          const mTotalTrips = dFiltered.length

          // All-time figures (always across ALL loaded records)
          const aEntries = sortedRecords
          const aWasteIncome = aEntries.filter(e => e._type === 'ขายขยะ').reduce((s, e) => s + (e.total ?? 0), 0)
          const aTopUpIncome = aEntries.filter(e => e._type === 'เติมเงิน').reduce((s, e) => s + (e.total ?? 0), 0)
          const aDeductionExpense = aEntries.filter(e => e._type === 'หักฌาปนกิจ').reduce((s, e) => s + (e.total ?? 0), 0)
          const aNetBalance = aWasteIncome + aTopUpIncome - aDeductionExpense
          const aTotalRecords = aEntries.length
          // Overall account balance (used in month-side badge)
          const allTimeNetBalance = aNetBalance

          // Date range for "all" mode — earliest date from sortedRecords (last entry = oldest)
          const earliestDate = sortedRecords.length > 0 ? sortedRecords[sortedRecords.length - 1].date : ''
          const latestDate = sortedRecords.length > 0 ? sortedRecords[0].date : ''
          function fmtDDMM(ds: string) {
            if (!ds) return ''
            const p = ds.split('-')
            if (p.length !== 3) return ds
            return `${p[2]}/${p[1]}/${p[0]}`
          }
          const earliestDateFormatted = fmtDDMM(earliestDate)
          const latestDateFormatted = fmtDDMM(latestDate)

          return (
          <div className="bg-gradient-to-br from-emerald-600 via-emerald-600 to-teal-700 rounded-3xl p-5 shadow-xl shadow-emerald-600/20 text-white relative overflow-hidden">
            <div className="absolute -top-8 -right-8 w-32 h-32 rounded-full bg-white/[0.07]" />
            <div className="absolute -bottom-12 -left-12 w-40 h-40 rounded-full bg-white/[0.05]" />
            <div className="relative">
              {/* Scope Toggle */}
              <div className="flex items-center justify-center gap-1 mb-3 p-0.5 bg-black/15 rounded-xl">
                <button onClick={() => setSummaryScope('month')}
                  className={`flex-1 py-1.5 px-3 rounded-lg text-sm font-semibold transition-all ${
                    summaryScope === 'month' ? 'bg-white/20 text-white shadow-sm' : 'text-white/60 hover:text-white/90'}`}>
                  รายเดือน
                </button>
                <button onClick={() => setSummaryScope('all')}
                  className={`flex-1 py-1.5 px-3 rounded-lg text-sm font-semibold transition-all ${
                    summaryScope === 'all' ? 'bg-white/20 text-white shadow-sm' : 'text-white/60 hover:text-white/90'}`}>
                  รวมทั้งหมด
                </button>
              </div>

              {summaryScope === 'month' ? (
                <>
                  <div className="flex items-center justify-between mb-4">
                    <button onClick={() => changeMonth(-1)} aria-label="เดือนก่อนหน้า"
                      className="flex items-center gap-1 text-white/60 hover:text-white px-2 py-1.5 rounded-xl hover:bg-white/10 active:bg-white/15 transition-all">
                      <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M12 3L6 9l6 6"/></svg>
                      <span className="hidden sm:inline text-sm font-medium">ก่อนหน้า</span>
                    </button>
                    <span className="text-sm font-semibold text-white/90 bg-white/15 backdrop-blur-sm rounded-full px-4 py-1.5">
                      {MONTHS_TH[month - 1]} {thaiYear(year)}
                    </span>
                    <button onClick={() => changeMonth(1)} aria-label="เดือนถัดไป"
                      className="flex items-center gap-1 text-white/60 hover:text-white px-2 py-1.5 rounded-xl hover:bg-white/10 active:bg-white/15 transition-all">
                      <span className="hidden sm:inline text-sm font-medium">ถัดไป</span>
                      <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M6 3l6 6-6 6"/></svg>
                    </button>
                  </div>
                  <p className="text-sm font-medium text-white/70 mb-1">ยอดสุทธิประจำเดือน</p>
                  <p className="text-[40px] leading-[1.1] font-bold tracking-tight">{mNetBalance.toFixed(2)}</p>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-xs text-white/50">รายเดือน {MONTHS_TH[month - 1]} {thaiYear(year)}</span>
                    <span className="text-xs font-medium bg-white/15 text-white/95 px-2.5 py-1 rounded-full">เงินในบัญชีรวม {allTimeNetBalance.toFixed(2)} บ.</span>
                  </div>
                  <div className="space-y-1 mt-3 text-sm">
                    <div className="flex items-center justify-between text-white/90">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-emerald-300 inline-block"></span> ขายขยะ ({displayRecords.filter(e => e._type === 'ขายขยะ').length} ครั้ง)</span>
                      <span className="font-bold">+{mWasteIncome.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between text-white/90">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-blue-300 inline-block"></span> เติมเงิน ({displayRecords.filter(e => e._type === 'เติมเงิน').length} ครั้ง)</span>
                      <span className="font-bold">+{mTopUpIncome.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between text-white/90 border-t border-white/20 pt-1">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-red-300 inline-block"></span> หักฌาปนกิจ ({displayRecords.filter(e => e._type === 'หักฌาปนกิจ').length} ครั้ง)</span>
                      <span className="font-bold">-{mDeductionExpense.toFixed(2)}</span>
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span onClick={() => { setHistoryFilter('month'); historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                      className="inline-flex items-center gap-1 px-3 py-1 bg-white/15 backdrop-blur-sm rounded-full text-xs font-semibold text-white/90 cursor-pointer hover:bg-white/25 transition-colors select-none"
                      title="ดูรายการเดือนนี้">
                      รวม {mTotalTrips} รายการ
                    </span>
                    <button onClick={() => { setHistoryFilter('month'); historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                      className="text-xs font-medium text-white/60 hover:text-white/90 transition-colors">
                      ดูรายการ →
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="min-h-[36px] flex items-center justify-center mb-4">
                    <span className="text-xs font-semibold text-white/80 bg-white/15 backdrop-blur-sm rounded-full px-3 py-1">{earliestDateFormatted ? `${earliestDateFormatted} - ปัจจุบัน` : 'ตั้งแต่เริ่มทำบัญชี'}</span>
                  </div>
                  <p className="text-sm font-medium text-white/70 mb-1">ยอดเงินคงเหลือทั้งบัญชี</p>
                  <p className="text-[40px] leading-[1.1] font-bold tracking-tight">{aNetBalance.toFixed(2)}</p>
                  <div className="space-y-1 mt-3 text-sm">
                    <div className="flex items-center justify-between text-white/90">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-emerald-300 inline-block"></span> ขายขยะ ({aEntries.filter(e => e._type === 'ขายขยะ').length} ครั้ง)</span>
                      <span className="font-bold">+{aWasteIncome.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between text-white/90">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-blue-300 inline-block"></span> เติมเงิน ({aEntries.filter(e => e._type === 'เติมเงิน').length} ครั้ง)</span>
                      <span className="font-bold">+{aTopUpIncome.toFixed(2)}</span>
                    </div>
                    <div className="flex items-center justify-between text-white/90 border-t border-white/20 pt-1">
                      <span className="flex items-center gap-1 text-white/70"><span className="w-2 h-2 rounded-full bg-red-300 inline-block"></span> หักฌาปนกิจ ({aEntries.filter(e => e._type === 'หักฌาปนกิจ').length} ครั้ง)</span>
                      <span className="font-bold">-{aDeductionExpense.toFixed(2)}</span>
                    </div>
                  </div>
                  {/* Equal-height sub-row — matches month mode */}
                  <div className="min-h-[32px] flex items-center justify-between mt-2">
                    <span className="text-xs text-white/50">ยอดสะสมทั้งหมด</span>
                    <span className="text-xs font-medium bg-white/15 text-white/95 px-2.5 py-1 rounded-full">อัปเดตล่าสุด {latestDateFormatted || 'วันนี้'}</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span onClick={() => { setHistoryFilter('all'); historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                      className="inline-flex items-center gap-1 px-3 py-1 bg-white/15 backdrop-blur-sm rounded-full text-xs font-semibold text-white/90 cursor-pointer hover:bg-white/25 transition-colors select-none"
                      title="ดูรายการทั้งหมด">
                      รวม {aTotalRecords} รายการ
                    </span>
                    <button onClick={() => { setHistoryFilter('all'); historySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                      className="text-xs font-medium text-white/60 hover:text-white/90 transition-colors">
                      ดูรายการ →
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
          )
        })()}

        {/* ═══════ ENTRY FORM CARD ═══════ */}
        <div className="bg-white rounded-3xl shadow-sm shadow-slate-200/60 border border-slate-200/60 p-5">
          <div className="flex items-center gap-2.5 mb-4">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-base">📝</div>
            <h2 className="text-lg font-bold text-slate-800">บันทึกรายการใหม่</h2>
          </div>

          {/* ── Mode Tabs ── */}
          <div className="grid grid-cols-3 gap-2.5 mb-5" role="tablist" aria-label="โหมดรายการ">
            <button role="tab" aria-selected={entryMode === 'waste'}
              onClick={() => setEntryMode('waste')}
              className={`flex flex-col items-center gap-1.5 py-3.5 px-3 rounded-2xl border-2 font-bold text-sm transition-all active:scale-[0.97] ${
                entryMode === 'waste'
                  ? 'bg-emerald-500 border-emerald-500 text-white shadow-md shadow-emerald-500/25'
                  : 'bg-white border-slate-200 text-slate-500 hover:border-emerald-300 hover:bg-emerald-50'}`}
            >
              <span className="text-xl">♻️</span>
              <span className="leading-tight">ขายขยะ</span>
            </button>
            <button role="tab" aria-selected={entryMode === 'deduction'}
              onClick={() => setEntryMode('deduction')}
              className={`flex flex-col items-center gap-1.5 py-3.5 px-3 rounded-2xl border-2 font-bold text-sm transition-all active:scale-[0.97] ${
                entryMode === 'deduction'
                  ? 'bg-red-500 border-red-500 text-white shadow-md shadow-red-500/25'
                  : 'bg-white border-slate-200 text-slate-500 hover:border-red-300 hover:bg-red-50'}`}
            >
              <span className="text-xl">🕯️</span>
              <span className="leading-tight">หักฌาปนกิจ</span>
            </button>
            <button role="tab" aria-selected={entryMode === 'topup'}
              onClick={() => setEntryMode('topup')}
              className={`flex flex-col items-center gap-1.5 py-3.5 px-3 rounded-2xl border-2 font-bold text-sm transition-all active:scale-[0.97] ${
                entryMode === 'topup'
                  ? 'bg-blue-500 border-blue-500 text-white shadow-md shadow-blue-500/25'
                  : 'bg-white border-slate-200 text-slate-500 hover:border-blue-300 hover:bg-blue-50'}`}
            >
              <span className="text-xl">💰</span>
              <span className="leading-tight">เติมเงิน</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">

            {/* Validation Errors */}
            {errors.length > 0 && (
              <div className="validation-errors rounded-2xl bg-red-50 border border-red-200 p-4 space-y-1.5 animate-[slideUpModal_0.2s_ease-out]">
                <div className="flex items-start gap-2">
                  <svg className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z" clipRule="evenodd"/>
                  </svg>
                  <div>
                    <p className="font-bold text-red-700 text-sm">กรุณาตรวจสอบข้อมูล</p>
                    {errors.map((err, i) => (
                      <p key={i} className="text-red-600 text-sm mt-0.5">• {err}</p>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Date */}
            <div>
              <label htmlFor="input-date" className="block text-sm font-semibold text-slate-500 mb-1.5">วันที่ขาย</label>
              <div className="relative w-full max-w-full min-w-0 overflow-hidden">
                <input id="input-date" type="date" value={formDate} onChange={e => setFormDate(e.target.value)}
                  className="w-full block appearance-none border-2 border-slate-200 bg-white rounded-2xl px-4 py-3 text-lg font-medium text-slate-900 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 outline-none transition" />
              </div>
            </div>

            {/* ═══════ WASTE MODE: Category Grid ═══════ */}
            {entryMode === 'waste' && (<>
              <div>
                <label className="block text-sm font-semibold text-slate-500 mb-1.5">ประเภทขยะ</label>
                <div className="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="ประเภทขยะ">
                  {CATEGORIES.map(cat => {
                    const selected = selectedItem === cat.key
                    // Show latest recorded price on unselected pills, falling back to default
                    const displayPrice = latestPrices[cat.key]?.pricePerKg ?? cat.defaultPrice
                    return (
                      <button key={cat.key} type="button"
                        onClick={() => handleCategorySelect(cat.key)}
                        role="radio" aria-checked={selected} aria-label={cat.key}
                        className={`relative flex items-center gap-2 rounded-xl border-2 p-2.5 transition-all duration-200 select-none touch-manipulation ${selected
                            ? cat.activeBg + ' ' + cat.activeBorder + ' text-white shadow-md'
                            : cat.inactiveBg + ' ' + cat.inactiveBorder + ' text-slate-700 hover:border-emerald-300 hover:shadow-sm'}`}
                      >
                        <span className="shrink-0 text-lg leading-none">{cat.icon}</span>
                        <span className={'flex-1 min-w-0 text-sm font-semibold leading-snug text-left ' + (selected ? 'text-white' : 'text-slate-700')}>{cat.key}</span>
                        {!selected && displayPrice != null && (
                          <span className="shrink-0 ml-1 text-xs font-medium opacity-70 bg-white/60 px-1.5 py-0.5 rounded-md">฿{displayPrice.toFixed(1)}</span>
                        )}
                        {selectedCat === cat && (
                          <div className="absolute inset-y-1 right-1 w-4 h-4 bg-white/30 rounded-full flex items-center justify-center">
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2.5 6l2.5 2.5L9.5 3.5" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>

                {/* "อื่นๆ" Custom Input */}
                {selectedItem === 'อื่นๆ' && (
                  <div className="mt-2">
                    <label htmlFor="custom-item" className="block text-sm font-semibold text-slate-500 mb-1.5">ระบุประเภทขยะเพิ่มเติม</label>
                    <textarea
                      id="custom-item"
                      ref={customInputRef}
                      value={customItem}
                      onChange={e => setCustomItem(e.target.value)}
                      placeholder="พิมพ์ชื่อขยะ เช่น ป๋องเบียร์, น้ำมันใช้แล้ว..."
                      rows={2}
                      className="w-full box-border border-2 border-slate-200 rounded-2xl px-4 py-3 text-base bg-slate-50 focus:border-emerald-500 focus:bg-white focus:ring-4 focus:ring-emerald-500/10 outline-none transition resize-none"
                      autoFocus
                    />
                    {!customItem.trim() && (
                      <p className="text-xs text-amber-500 mt-1">'\u26A1\uFE0F' ชี้ช่องนี้อยู่แล้ว - พิมพ์ชื่อขยะได้เลย</p>
                    )}
                  </div>
                )}
              </div>

              {/* Weight & Price */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="input-weight" className="block text-sm font-semibold text-slate-500 mb-1.5">น้ำหนัก (กก.)</label>
                  <input id="input-weight" type="number" inputMode="decimal" step="0.01" min="0"
                    value={weight} onChange={e => { setWeight(e.target.value); setManualTotal(null) }}
                    placeholder="0.00"
                    className="w-full box-border text-center bg-slate-50 border-2 border-slate-200 rounded-2xl py-3.5 text-2xl font-semibold text-slate-900 placeholder-slate-300 focus:border-emerald-500 focus:bg-white focus:ring-4 focus:ring-emerald-500/10 outline-none transition" />
                </div>
                <div>
                  <label htmlFor="input-price" className="block text-sm font-semibold text-slate-500 mb-1.5">ราคา/กก. (บาท)</label>
                  <input id="input-price" type="number" inputMode="decimal" step="0.01" min="0"
                    value={pricePerKg} onChange={e => { setPricePerKg(e.target.value); setManualTotal(null) }}
                    placeholder="0.00"
                    className="w-full box-border text-center bg-slate-50 border-2 border-slate-200 rounded-2xl py-3.5 text-2xl font-semibold text-slate-900 placeholder-slate-300 focus:border-emerald-500 focus:bg-white focus:ring-4 focus:ring-emerald-500/10 outline-none transition" />

                  {/* Previous price info badge */}
                  {prevPriceInfo != null && (
                    <div className="mt-2 flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 border border-blue-200 rounded-lg text-xs font-medium text-blue-700">
                        <svg width="12" height="12" viewBox="0 0 20 20" fill="none"><path d="M10 4v8l4-2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/><circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.8"/></svg>
                        ราคาครั้งก่อน: {prevPriceInfo.pricePerKg.toFixed(2)} บ./กก. ({formatDateThai(prevPriceInfo.date)})
                      </span>
                    </div>
                  )}

                  {/* Live price-difference badge */}
                  {diffBadgeClass === 'up' ? (
                    <div className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-700">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M6 9V3m0 0L3 6m3-3l3 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                      {diffArrow}{diffText}
                    </div>
                  ) : null}
                  {diffBadgeClass === 'down' ? (
                    <div className="mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-50 border border-amber-200 text-amber-700">
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M6 3v6m0 0l-3-3m3 3l3-3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                      {diffArrow}{diffText}
                    </div>
                  ) : null}

                  {selectedCat && selectedCat.defaultPrice != null && pricePerKg === '' && (
                    <button type="button" onClick={() => { setPricePerKg(String(selectedCat.defaultPrice)); setManualTotal(null) }}
                      className="text-xs text-emerald-600 font-semibold mt-1 hover:underline">
                      ใช้ราคาแนะนำ ฿{selectedCat.defaultPrice}/กก.
                    </button>
                  )}
                </div>
              </div>

              {/* Live Total Display */}
              <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-sm font-semibold text-emerald-600">ยอดเงินที่ได้รับ</span>
                  {!manualTotal && computedTotal !== null ? (
                    <button type="button" onClick={() => setManualTotal(computedTotal)}
                      className="w-auto text-right cursor-pointer transition-transform active:scale-[0.98] flex-shrink-0">
                      <span className="text-2xl font-bold text-emerald-700">{computedTotal.toFixed(2)}</span>
                      <span className="ml-0.5 text-lg font-bold text-emerald-600">฿</span>
                      <span className="block text-xs text-emerald-500 mt-0.5 text-right">กดเพื่อแก้ไขจำนวนเงิน</span>
                    </button>
                  ) : manualTotal !== null ? (
                    <input type="number" inputMode="decimal" step="0.01" min="0"
                      value={manualTotal} onChange={e => setManualTotal(parseFloat(e.target.value) || 0)}
                      className="w-auto text-right text-2xl font-bold text-emerald-700 bg-transparent outline-none border-none flex-1" />
                  ) : (
                    <span className="text-2xl font-bold text-slate-300">0.00 ฿</span>
                  )}
                </div>
              </div>

              {/* Waste receipt photo upload (optional) */}
              <PhotoUploadSection
                fileInputId="photo-upload"
                ref={fileInputRef}
                preview={photoPreview}
                fileName={photoFileName}
                onSelect={handlePhotoChange}
                onRemove={removePhoto}
                label="📸 แนบรูปใบเสร็จ (ถ้ามี)"
                modeColors="emerald"
              />
            </>)
}

            {/* ═══════ DEDUCTION MODE ═══════ */}
            {entryMode === 'deduction' && (<>
              <div>
                <label className="block text-sm font-semibold text-slate-500 mb-1.5">เลือกจำนวนเงินหักฌาปนกิจ</label>
                <div className="grid grid-cols-2 gap-3 mb-3">
                  {[10, 20].map(val => (
                    <button key={val} type="button"
                      onClick={() => { setDedAmount(val); setCustomDedAmount('') }}
                      className={`py-4 rounded-2xl border-2 font-extrabold text-xl transition-all active:scale-[0.97] ${
                        dedAmount === val
                          ? 'bg-red-500 border-red-500 text-white shadow-md shadow-red-500/25'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-red-300 hover:bg-red-50'}`}
                    >
                      {val} ฿
                    </button>
                  ))}
                </div>
                <div>
                  <label htmlFor="custom-ded-amount" className="block text-sm font-semibold text-slate-500 mb-1.5">หรือกรอกจำนวนอื่น</label>
                  <input id="custom-ded-amount" type="number" inputMode="decimal" step="1" min="1"
                    value={customDedAmount}
                    onChange={e => { setCustomDedAmount(e.target.value); setDedAmount(null) }}
                    placeholder="จำนวนเงิน..."
                    className="w-full box-border text-center bg-slate-50 border-2 border-slate-200 rounded-2xl py-3.5 text-2xl font-semibold text-slate-900 placeholder-slate-300 focus:border-red-500 focus:bg-white focus:ring-4 focus:ring-red-500/10 outline-none transition" />
                  {dedAmount == null && customDedAmount === '' && (
                    <p className="text-xs text-amber-500 mt-1">'\u26A1\uFE0F' หรือแตะปุ่มด้านบน</p>
                  )}
                </div>
              </div>

              {/* Deceased name (optional) */}
              <div>
                <label htmlFor="deceased-name" className="block text-sm font-semibold text-slate-500 mb-1.5">ชื่อบุคคล (ไม่บังคับ)</label>
                <input id="deceased-name" type="text" value={deceasedName}
                  onChange={e => setDeceasedName(e.target.value)}
                  placeholder="เช่น คุณปู่, คุณยาย"
                  className="w-full box-border bg-slate-50 border-2 border-slate-200 rounded-2xl px-4 py-3 text-lg text-slate-900 placeholder-slate-300 focus:border-red-500 focus:bg-white focus:ring-4 focus:ring-red-500/10 outline-none transition" />
                <p className="text-xs text-slate-400 mt-1">ถ้ามี จะบันทึกเป็น "หักฌาปนกิจ (...)" ใน Notion</p>
              </div>

              {/* Current total preview */}
              <div className="bg-red-50 border border-red-200 rounded-2xl p-4">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-sm font-semibold text-red-600">จำนวนเงินที่จะหัก</span>
                  <span className="text-2xl font-bold text-red-700">{((dedAmount ?? (customDedAmount ? parseFloat(customDedAmount) : 0)) || 0).toFixed(2)}<span className="ml-0.5 text-lg font-bold text-red-600"> ฿</span></span>
                </div>
              </div>

              {/* Deduction receipt photo (optional) */}
              <PhotoUploadSection
                fileInputId="ded-photo-upload"
                ref={dedFileInputRef}
                preview={dedPhotoPreview}
                fileName={dedPhotoFileName}
                onSelect={handleDedPhotoChange}
                onRemove={removeDedPhoto}
                label="📸 ถ่ายรูปเอกสารหลักฐาน (ไม่บังคับ)"
                modeColors="red"
              />
            </>)
}

            {/* ═══════ TOP-UP MODE ═══════ */}
            {entryMode === 'topup' && (<>
              <div>
                <label htmlFor="top-up-amount" className="block text-sm font-semibold text-slate-500 mb-1.5">จำนวนเงินที่เติม</label>
                <input id="top-up-amount" type="number" inputMode="decimal" step="1" min="1"
                  value={topUpAmount}
                  onChange={e => setTopUpAmount(e.target.value)}
                  placeholder="จำนวนเงิน..."
                  className="w-full box-border text-center bg-slate-50 border-2 border-slate-200 rounded-2xl py-3.5 text-2xl font-semibold text-slate-900 placeholder-slate-300 focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-500/10 outline-none transition" />
                <p className="text-xs text-slate-400 mt-1">จะบันทึกรวมในยอดขายรวมเดือนนี้</p>
              </div>

              {/* Top-up total preview */}
              <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4">
                <div className="flex justify-between items-center gap-2">
                  <span className="text-sm font-semibold text-blue-600">ยอดเงินที่จะเติม</span>
                  <span className="text-2xl font-bold text-blue-700">{(parseFloat(topUpAmount) || 0).toFixed(2)}<span className="ml-0.5 text-lg font-bold text-blue-600"> ฿</span></span>
                </div>
              </div>

              {/* Cumulative top-up badge */}
              {allTimeTopUp.total > 0 && (
                <div className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 bg-blue-100 rounded-full text-xs font-semibold text-blue-700">
                  <span>ยอดเติมเงินสะสมทั้งหมด:</span>
                  <span>{allTimeTopUp.total.toFixed(2)} บ.</span>
                  <span className="text-blue-500">({allTimeTopUp.count} ครั้ง)</span>
                </div>
              )}

              {/* Transfer slip photo upload (optional) */}
              <PhotoUploadSection
                fileInputId="transfer-slip-upload"
                ref={transferFileInputRef}
                preview={transferSlipPreview}
                fileName=""
                onSelect={handleTransferSlipChange}
                onRemove={removeTransferSlip}
                label="📸 แนบสลิปโอนเงิน (ไม่บังคับ)"
                modeColors="blue"
              />
            </>)
}

            {/* Submit Button */}
            <button type="submit" disabled={isLoading || (entryMode === 'waste' ? !hasValidInputs : false) || (entryMode === 'deduction' ? (!dedAmount && !customDedAmount.trim()) : false) || (entryMode === 'topup' ? parseFloat(topUpAmount) <= 0 : false)}
              className={`
                w-full rounded-2xl py-4 text-lg font-semibold shadow-md transition-all active:scale-[0.99]
                ${isLoading || ((entryMode === 'deduction' && !dedAmount && !customDedAmount.trim()) || (entryMode === 'topup' && parseFloat(topUpAmount) <= 0))
                  ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                  : entryMode === 'waste'
                    ? 'bg-gradient-to-r from-emerald-500 to-teal-600 text-white hover:from-emerald-600 hover:to-teal-700 shadow-emerald-500/25'
                    : entryMode === 'deduction'
                      ? 'bg-gradient-to-r from-red-500 to-rose-600 text-white hover:from-red-600 hover:to-rose-700 shadow-red-500/25'
                      : 'bg-gradient-to-r from-blue-500 to-indigo-600 text-white hover:from-blue-600 hover:to-indigo-700 shadow-blue-500/25'
                }`}
            >
              {isLoading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                  กำลังบันทึก...
                </span>
              ) : (
                <>
                  {entryMode === 'waste' && <span>💾&#8197;&#8197;บันทึกรายการขาย</span>}
                  {entryMode === 'deduction' && <span>🕯️&#8197;&#8197;บันทึกหักฌาปนกิจ</span>}
                  {entryMode === 'topup' && <span>💰&#8197;&#8197;บันทึกเติมเงิน</span>}
                </>
              )}
            </button>
          </form>
        </div>

        {/* ═══════ HISTORY LIST ═══════ */}
        <div ref={historySectionRef}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-slate-600 to-slate-700 flex items-center justify-center text-base">📋</div>
              <h2 className="text-lg font-bold text-slate-800">ประวัติรายการ</h2>
            </div>
            {/* History filter tabs */}
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg">
              <button onClick={() => setHistoryFilter('all')}
                className={`py-1 px-2.5 rounded-md text-xs font-semibold transition-all ${
                  historyFilter === 'all' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}>
                ทั้งหมด
              </button>
              <button onClick={() => setHistoryFilter('month')}
                className={`py-1 px-2.5 rounded-md text-xs font-semibold transition-all ${
                  historyFilter === 'month' ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}>
                ตามเดือน ({MONTHS_SHORT[month - 1]})
              </button>
            </div>
          </div>

          {loading ? (
            <div className="space-y-3">
              {[0,1,2].map(i => (
                <div key={i} className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-slate-100 skeleton-pulse flex-shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 bg-slate-100 rounded-full skeleton-pulse w-3/5" />
                    <div className="h-3 bg-slate-100 rounded-full skeleton-pulse w-2/5" />
                  </div>
                  <div className="h-5 w-20 bg-slate-100 rounded-full skeleton-pulse" />
                  <div className="w-10 h-10 rounded-xl bg-slate-100 skeleton-pulse flex-shrink-0" />
                </div>
              ))}
            </div>
          ) : historyDisplayRecords.length === 0 ? (
            <div className="bg-white rounded-2xl p-10 shadow-sm border border-slate-100 text-center">
              <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-gradient-to-br from-slate-100 to-slate-50 mb-4">
                <span className="text-4xl">📦</span>
              </div>
              <p className="text-lg font-semibold text-slate-600">ยังไม่มีรายการในเดือนนี้</p>
              <p className="text-sm text-slate-400 mt-1">เริ่มบันทึกการขายแรกได้เลย!</p>
            </div>
          ) : (
            <div className="space-y-3">
              {historyDisplayRecords.slice(0, showAllHistory ? undefined : 5).map(entry => {
                const runBal = entryBalances[entry.id] ?? 0

                const entryType = entry._type || 'ขายขยะ'
                const isDeduction = entryType === 'หักฌาปนกิจ'
                const isTopUp = entryType === 'เติมเงิน'

                // Type-specific badge styling
                let badgeIcon = ''
                let badgeBg = ''
                let badgeTextClass = ''
                if (isDeduction) {
                  badgeIcon = '🕯️'
                  badgeBg = 'bg-red-100'
                  badgeTextClass = 'text-red-600'
                } else if (isTopUp) {
                  badgeIcon = '💰'
                  badgeBg = 'bg-blue-100'
                  badgeTextClass = 'text-blue-600'
                } else {
                  const catInfo = getCategoryDisplay(entry.item)
                  badgeIcon = catInfo.icon
                  badgeBg = catInfo.bg
                  badgeTextClass = catInfo.text
                }

                // Amount formatting
                const amount = entry.total ?? 0
                const displayAmount = isDeduction ? `-${Math.abs(amount).toFixed(2)}` : `${amount.toFixed(2)}`
                const signPrefix = isTopUp ? '+' : ''

                // Category info for non-deduction/top-up items
                const catInfo = getCategoryDisplay(entry.item)
                const calcD = formatCalcDetail(entry.weight, entry.pricePerKg)

                return (
                  <div key={entry.id} className="bg-white rounded-2xl p-4 shadow-sm shadow-slate-200/40 border border-slate-100 flex items-center gap-3 transition-all hover:shadow-md hover:border-slate-200">
                    {entry.receiptUrl ? (
                      /* ── Has receipt image — show thumbnail instead of icon ── */
                      <button type="button" onClick={() => setLightboxUrl(entry.receiptUrl || '')}
                        className={`relative w-12 h-12 rounded-xl overflow-hidden flex-shrink-0 cursor-pointer group ${isDeduction ? 'ring-1 ring-red-200' : isTopUp ? 'ring-1 ring-blue-200' : ''}`}>
                        <img src={entry.receiptUrl} alt="ใบเสร็จ"
                          className="w-full h-full object-cover rounded-xl" />
                        {/* Zoom badge */}
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/25 transition-colors rounded-xl flex items-center justify-center">
                          <svg className="opacity-0 group-hover:opacity-80 transition-opacity text-white" width="16" height="16" viewBox="0 0 20 20" fill="none">
                            <circle cx="9" cy="9" r="7" stroke="currentColor" strokeWidth="1.8"/>
                            <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                          </svg>
                        </div>
                      </button>
                    ) : (
                      /* ── No receipt — show existing category/type icon ── */
                      <div className={`${badgeBg} ${badgeTextClass} flex items-center justify-center text-2xl w-12 h-12 rounded-xl flex-shrink-0`}>
                        {badgeIcon}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-bold text-slate-800 text-base truncate">{entry.item}</p>
                        {/* Type label pill */}
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${
                          isDeduction ? 'bg-red-100 text-red-700'
                            : isTopUp ? 'bg-blue-100 text-blue-700'
                              : 'bg-emerald-100 text-emerald-700'
                        }`}>
                          {isDeduction ? 'หักฌาปนกิจ' : isTopUp ? 'เติมเงิน' : 'ขายขยะ'}
                        </span>
                        {entry.receiptUrl && (
                          <button onClick={() => setLightboxUrl(entry.receiptUrl || '')}
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-50 text-blue-600 text-xs font-semibold rounded-lg hover:bg-blue-100 transition-colors flex-shrink-0">
                            <svg width="12" height="12" viewBox="0 0 20 20" fill="none"><rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.5"/><circle cx="7.5" cy="8.5" r="1.5" stroke="currentColor" strokeWidth="1.5"/><path d="M17 13l-3.5-3.5a1.5 1.5 0 00-2.1 0L4 17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
                            ดูใบเสร็จ
                          </button>
                        )}
                      </div>
                      <p className="text-sm text-slate-400 mt-0.5 leading-relaxed">
                        {(entry.date || '-').replace(/(\d{4})-(\d{2})-(\d{2})/, '$3/$2/$1') + (calcD ? ' • ' + calcD : '')}
                      </p>
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className={`font-bold text-lg whitespace-nowrap ${isDeduction ? 'text-red-600' : 'text-emerald-600'}`}>
                        {displayAmount}
                        <span className={`ml-0.5 ${isDeduction ? 'text-red-400' : 'text-slate-400'}`}>บ.</span>
                      </p>
                      <p className="text-xs font-medium text-slate-500 mt-0.5">คงเหลือ {runBal.toFixed(2)} บ.</p>
                    </div>
                    <button disabled={deletingId === entry.id} onClick={() => { if (entry.id !== deletingId) setDeleteId(entry.id) }}
                      className={`flex-shrink-0 px-3 py-2 rounded-xl text-base font-semibold transition-all active:scale-[0.95] ${deletingId === entry.id
                        ? 'bg-red-100 text-red-400 cursor-not-allowed'
                        : 'text-rose-600 bg-red-50 hover:bg-red-100 hover:text-red-700'}`}
                      aria-label="ลบรายการ" title="ลบรายการ">
                      {deletingId === entry.id ? (
                        <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
                      ) : (
                        'ลบ'
                      )}
                    </button>
                  </div>
                )
              })}
              {/* ═══════ COLLAPSE / EXPAND TOGGLE ═══════ */}
              {historyDisplayRecords.length > 5 && (
                <button type="button"
                  onClick={() => setShowAllHistory(prev => !prev)}
                  className="w-full py-3.5 rounded-2xl border-2 border-slate-200 bg-white text-slate-600 font-bold text-base transition-all active:scale-[0.98] hover:border-emerald-300 hover:bg-emerald-50 flex items-center justify-center gap-1">
                  {showAllHistory ? 'ย่อรายการ ⌃' : `ดูรายการทั้งหมด (อีก ${historyDisplayRecords.length - 5} รายการ) ⌄`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ═══════ DELETE MODAL ═══════ */}
      {deleteId && (
        <div className="modal-backdrop bg-black/30" onClick={() => deletingId !== deleteId && setDeleteId(null)}>
          <div className="modal-card" onClick={e => e.stopPropagation()}>
            <div className="w-14 h-14 rounded-full bg-rose-50 flex items-center justify-center mx-auto mb-4">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                <path d="M12 9v4M12 17h.01M4.5 3h15L18 21H6L4.5 3z" stroke="#F43F5E" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </div>
            <p className="text-xl font-bold text-slate-800 mb-1">ต้องการลบรายการนี้?</p>
            <p className="text-sm text-slate-500 mb-6">การลบไม่สามารถคืนค่าได้อีกเลย</p>
            <div className="flex gap-3">
              <button type="button" disabled={deletingId === deleteId} onClick={() => setDeleteId(null)}
                className={`flex-1 py-3.5 rounded-xl text-base font-semibold transition-all active:scale-[0.98] ${
                  deletingId === deleteId
                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'}`}
              >ยกเลิก</button>
              <button type="button" disabled={deletingId === deleteId} onClick={() => handleDelete(deleteId)}
                className={`flex-1 py-3.5 rounded-xl text-base font-semibold shadow-md shadow-rose-500/25 transition-all active:scale-[0.98] ${
                  deletingId === deleteId
                    ? 'bg-slate-300 text-white cursor-not-allowed'
                    : 'bg-gradient-to-r from-rose-500 to-red-600 text-white'}`}
              >
                {deletingId === deleteId
                  ? <span className="flex items-center justify-center gap-2"><svg className="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg> กำลังลบ...</span>
                  : 'ใช่, ลบเลย'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══════ RECEIPT LIGHTBOX MODAL ═══════ */}
      {lightboxUrl && (
        <div className="modal-backdrop bg-black/80" onClick={() => setLightboxUrl(null)}>
          <div className="relative flex flex-col items-center" onClick={e => e.stopPropagation()}>
            <button type="button" onClick={() => setLightboxUrl(null)}
              className="absolute top-4 right-4 z-10 flex items-center gap-1.5 px-4 py-2.5 bg-white/20 backdrop-blur-md rounded-full text-white hover:bg-white/30 transition-colors shadow-lg font-semibold">
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/></svg>
              ปิด
            </button>
            <img src={lightboxUrl} alt="ใบเสร็จ"
              className="max-w-[92vw] max-h-[80vh] object-contain rounded-2xl shadow-2xl" />
          </div>
        </div>
      )}

      {/* ═══════ FLOATING SUCCESS TOAST ═══════ */}
      {submitStatus === 'success' && (() => {
        // Use optimistic balance if available (set immediately after POST succeeds)
        const displayBalance = optimisticNetBalance > 0
          ? optimisticNetBalance
          : (() => {
              const wInc = entries.filter(e => e._type === 'ขายขยะ').reduce((s, e) => s + (e.total ?? 0), 0)
              const tInc = entries.filter(e => e._type === 'เติมเงิน').reduce((s, e) => s + (e.total ?? 0), 0)
              const dExp = entries.filter(e => e._type === 'หักฌาปนกิจ').reduce((s, e) => s + (e.total ?? 0), 0)
              return wInc + tInc - dExp
            })()
        return (
        <div className="fixed top-4 left-4 right-4 z-50 mx-auto max-w-md">
          <div className="relative rounded-2xl bg-emerald-600 text-white p-4 shadow-xl shadow-emerald-600/30">
            {/* Close button */}
            <button type="button" onClick={() => setSubmitStatus('idle')}
              className="absolute top-3 right-3 w-7 h-7 flex items-center justify-center rounded-full bg-white/20 hover:bg-white/30 transition-colors active:scale-[0.92]">
              <span className="text-sm leading-none">&times;</span>
            </button>
            {/* Icon + Text */}
            <div className="flex items-center gap-3">
              <div className="flex-shrink-0 w-10 h-10 rounded-full bg-white/20 flex items-center justify-center text-lg font-bold">{'\u2713'}</div>
              <div>
                <p className="font-bold text-base">บันทึกเรียบร้อยแล้ว!</p>
                <p className="text-sm text-emerald-100">ยอดคงเหลือสุทธิ {displayBalance.toFixed(2)} บาท</p>
              </div>
            </div>
          </div>
        </div>
        )
      })()}
    </div>
  )
}
