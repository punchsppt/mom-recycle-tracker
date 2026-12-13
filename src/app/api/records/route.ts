import { NextResponse } from 'next/server'

const NOTION_API_KEY = process.env.NOTION_API_KEY || ''
const DATABASE_ID = process.env.NOTION_DATABASE_ID || ''

const NOTION_AUTH = `Bearer ${NOTION_API_KEY}`
const CONTENT_TYPE = 'application/json'

// ── Helpers ──────────────────────────────────────────────────────────

// Extract an image URL from Notion's Receipt property regardless of source type
function extractReceiptUrl(files: Array<{ type?: string; file_upload_id?: string; external?: { url?: string }; file?: { url?: string } }> | undefined): string | null {
  if (!files || files.length === 0) return null
  for (const f of files) {
    if (f.type === 'external' && f.external?.url) return f.external.url
    if (f.type === 'file' && f.file?.url) return f.file.url
    if (f.type === 'file_upload' && f.file_upload_id) return f.file_upload_id
  }
  return null
}

// Extract a record type from Notion properties — default "ขายขยะ" for older records
function extractRecordType(props: Record<string, unknown> | undefined): string {
  const t = props?.Type as { type?: string; select?: { name?: string } } | undefined
  if (t?.type === 'select' && t.select?.name) return t.select.name
  return 'ขายขยะ' // fallback: treat empty Type as waste sale
}

async function notionFetch(path: string, body?: unknown, extraHeaders?: Record<string, string>) {
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method: 'POST',
    headers: {
      Authorization: NOTION_AUTH,
      'Notion-Version': '2022-06-28',
      'Content-Type': CONTENT_TYPE,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text()
    console.error('Notion API error:', text)
    throw new Error(`Notion API ${res.status}: ${text.slice(0, 200)}`)
  }
  return res.json()
}

// Two-step Notion file upload:
// Step 1: POST /v1/file_uploads to create a session → returns { id, upload_url }
// Step 2: Send the file bytes to the explicit send endpoint
async function uploadFileToNotion(file: File): Promise<string> {
  // ── Step 1: Create upload session ────────────────────────────────
  const createRes = await fetch('https://api.notion.com/v1/file_uploads', {
    method: 'POST',
    headers: {
      Authorization: NOTION_AUTH,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      mode: 'single_part' as const,
      filename: file.name,
      content_type: file.type || 'image/jpeg',
    }),
  })
  if (!createRes.ok) {
    const text = await createRes.text()
    console.error('Notion file upload create session error:', text)
    throw new Error('Failed to create Notion upload session')
  }
  const fileUpload = await createRes.json()
  const fileUploadId = fileUpload.id as string

  if (!fileUploadId) {
    throw new Error('Missing id in Notion file upload response')
  }

  // Construct the explicit send URL — upload_url may be undefined
  // or a relative path when using Notion-Version: 2022-06-28
  const rawUrl = (fileUpload.upload_url ?? '') as string
  const sendUrl = rawUrl.startsWith('http')
    ? rawUrl
    : `https://api.notion.com/v1/file_uploads/${fileUploadId}/send`

  console.log('Notion file upload sendUrl:', sendUrl)

  // ── Step 2: Upload file bytes ────────────────────────────────────
  const formData = new FormData()
  formData.append('file', file, file.name)

  const uploadRes = await fetch(sendUrl, {
    method: 'POST',
    headers: {
      Authorization: NOTION_AUTH,
      'Notion-Version': '2022-06-28',
    },
    body: formData,
  })

  if (!uploadRes.ok) {
    const text = await uploadRes.text()
    console.error(`Notion file upload body error (status ${uploadRes.status}):`, text)
    throw new Error(`Failed to upload file content to Notion: ${text.slice(0, 500)}`)
  }

  return fileUploadId
}

// Known standard category keys matching our UI
const STANDARD_KEYS = [
  'ขวดน้ำดื่มใสแกะ', 'ขวดน้ำดื่มใสไม่แกะ', 'พลาสติกรวม (เหนียว)',
  'กระดาษลัง', 'กระดาษเล่ม', 'ขวดแก้ว', 'เหล็ก (รวม)',
]

/** Match a raw Item title back to one of our standard category keys */
function matchCategoryKey(raw: string): string | null {
  // Exact match first
  if (STANDARD_KEYS.includes(raw)) return raw
  // Try prefix / contains match
  for (const key of STANDARD_KEYS) {
    if (raw.startsWith(key) || key.startsWith(raw) || raw.includes(key) || key.includes(raw)) return key
  }
  return null
}

// ── GET ──────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const year = searchParams.get('year')
    const month = searchParams.get('month')
    const latestPrices = searchParams.get('latestPrices') === 'true'

    let body: Record<string, unknown> = {}

    // For latestPrices we fetch ALL records sorted newest-first
    if (latestPrices) {
      body = {
        sorts: [
          { property: 'Date', direction: 'descending' },
          { timestamp: 'created_time', direction: 'descending' },
        ],
        page_size: 100,
      }
    } else if (year && month) {
      const startDate = `${year}-${String(month).padStart(2, '0')}-01`
      const nextMonth = new Date(Number(year), Number(month), 1)
      nextMonth.setMonth(nextMonth.getMonth() + 1)
      const endDate = nextMonth.toISOString().split('T')[0]

      body = {
        filter: {
          and: [
            { property: 'Date', date: { on_or_after: startDate } },
            { property: 'Date', date: { on_or_before: endDate } },
          ],
        },
        sorts: [
          { property: 'Date', direction: 'descending' },
          { timestamp: 'created_time', direction: 'descending' },
        ],
      }
    }

    const data = await notionFetch(`/databases/${DATABASE_ID}/query`, body)
    const results = data.results || []

    if (latestPrices) {
      // Build { categoryKey: { pricePerKg, date } } — first hit per category wins since newest-first
      const map: Record<string, { pricePerKg: number; date: string }> = {}
      for (const r of results) {
        const props = (r as any).properties
        const title = String(props?.Item?.title?.[0]?.text?.content ?? '').trim()
        const num = props?.PricePerKg?.number as number | null
        const ds = props?.Date?.date?.start as string | undefined
        if (!title || !num || !ds) continue
        const catKey = matchCategoryKey(title)
        if (catKey && !map[catKey]) {
          map[catKey] = { pricePerKg: num, date: ds }
        }
      }
      return NextResponse.json(map)
    }

    // Enrich results with computed fields the frontend consumes
    const enriched = results.map((r: any) => {
      const props = r.properties || {}
      const fileArr = props.Receipt?.files as Array<{
        type?: string
        file?: { url?: string }
        external?: { url?: string }
      }> | undefined
      let receiptUrl: string | null = null
      if (Array.isArray(fileArr)) {
        for (const f of fileArr) {
          // Notion returns uploaded files as { type: "file", file: { url } }
          if (f.type === 'file' && f.file?.url) receiptUrl = f.file.url
          // External links
          else if (f.type === 'external' && f.external?.url) receiptUrl = f.external.url
        }
      }
      return {
        ...r,
        _receiptUrl: receiptUrl,
        _type: extractRecordType(props),
        createdTime: r.created_time,
      }
    })
    return NextResponse.json(enriched)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to fetch records'
    console.error('GET /api/records error:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

// ── POST ─────────────────────────────────────────────────────────────

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') ?? ''

    // Parse body EXACTLY ONCE (either multipart or JSON, never both)
    let item: string = ''
    let date: string = ''
    let weight: number = 0
    let pricePerKg: number = 0
    let total: number = 0
    let typeValue: string = 'ขายขยะ'
    let receiptFile: File | null = null

    if (contentType.includes('multipart/form-data')) {
      const fd = await request.formData()
      item = String(fd.get('item') ?? '')
      date = String(fd.get('date') ?? '')
      weight = Number(fd.get('weight') ?? 0)
      pricePerKg = Number(fd.get('pricePerKg') ?? 0)
      total = Number(fd.get('total') ?? 0)
      typeValue = String(fd.get('type') ?? 'ขายขยะ') || 'ขายขยะ'
      const fileField = fd.get('receipt_image')
      if (fileField instanceof File && fileField.size > 0) {
        receiptFile = fileField
      }
    } else {
      const json = await request.json() as Record<string, unknown>
      item = String(json.item ?? '')
      date = String(json.date ?? '')
      weight = Number(json.weight ?? 0)
      pricePerKg = Number(json.pricePerKg ?? 0)
      total = Number(json.total ?? 0)
      typeValue = String((json.type ?? '') as string || '') || 'ขายขยะ'
    }

    if (!date || !item) {
      return NextResponse.json({ error: 'กรุณากรอกวันที่และชื่อประเภทขยะ' }, { status: 400 })
    }

    // Build Notion page properties with Type field
    const properties: Record<string, unknown> = {
      Item: { title: [{ text: { content: item } }] },
      Date: { date: { start: date } },
      Weight: !isNaN(weight) && (typeValue === 'ขายขยะ' ? weight > 0 : true) ? { number: weight } : null,
      PricePerKg: !isNaN(pricePerKg) && (typeValue === 'ขายขยะ' ? pricePerKg > 0 : true) ? { number: pricePerKg } : null,
      Total: !isNaN(total) && total >= 0 ? { number: total } : null,
      Type: { select: { name: typeValue } },
    }

    // Upload receipt image to Notion via File Upload API (two-step)
    if (receiptFile) {
      const fileUploadId = await uploadFileToNotion(receiptFile)
      properties.Receipt = {
        files: [
          {
            type: 'file_upload',
            file_upload: { id: fileUploadId },
            name: receiptFile.name,
          },
        ],
      }
    }

    // Remove null property values
    Object.keys(properties).forEach(k => {
      if (properties[k] === null) delete properties[k]
    })

    // Create Notion page
    const resp = await fetch(`https://api.notion.com/v1/pages`, {
      method: 'POST',
      headers: {
        Authorization: NOTION_AUTH,
        'Notion-Version': '2022-06-28',
        'Content-Type': CONTENT_TYPE,
      },
      body: JSON.stringify({ parent: { database_id: DATABASE_ID }, properties }),
    })

    if (!resp.ok) {
      const txt = await resp.text()
      console.error('Notion pages.create error:', txt)
      return NextResponse.json({ error: 'Notion API error: ' + txt.slice(0, 500) }, { status: 500 })
    }

    const data = await resp.json()
    return NextResponse.json(data, { status: 201 })
  } catch (error: unknown) {
    console.error('POST /api/records error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save record' },
      { status: 500 },
    )
  }
}

// ── DELETE ───────────────────────────────────────────────────────────

export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const pageId = searchParams.get('id')

    if (!pageId) {
      return NextResponse.json({ error: 'Record ID is required' }, { status: 400 })
    }

    const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: 'PATCH',
      headers: {
        Authorization: NOTION_AUTH,
        'Notion-Version': '2022-06-28',
        'Content-Type': CONTENT_TYPE,
      },
      body: JSON.stringify({ archived: true }),
    })

    if (!response.ok) {
      const errorText = await response.text()
      let errorMessage = 'Notion API error'
      try {
        const errJson = JSON.parse(errorText)
        errorMessage = errJson?.message || errorText.slice(0, 200)
      } catch { /* ignore parse errors */ }
      // Already archived → treat as success so UI refreshes cleanly on double-tap
      if (errorMessage.includes('validation_error') && errorMessage.toLowerCase().includes('archived')) {
        return NextResponse.json({ success: true, alreadyArchived: true })
      }
      console.error('Notion API error:', errorMessage)
      return NextResponse.json({ error: errorMessage }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to delete record'
    console.error('DELETE /api/records error:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
