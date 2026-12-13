import { NextResponse } from 'next/server'

const NOTION_API_KEY = process.env.NOTION_API_KEY || ''
const DATABASE_ID = process.env.NOTION_DATABASE_ID || ''

const NOTION_AUTH = `Bearer ${NOTION_API_KEY}`
const CONTENT_TYPE = 'application/json'

// ── Helpers ──────────────────────────────────────────────────────────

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

// Upload a binary file to Notion → returns { file_upload_id }
async function uploadFileToNotion(fileBuffer: Uint8Array | ArrayBuffer): Promise<string> {
  const createRes = await fetch('https://api.notion.com/v1/file_uploads', {
    method: 'POST',
    headers: {
      Authorization: NOTION_AUTH,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/octet-stream',
    },
    body: (fileBuffer instanceof Uint8Array ? fileBuffer.buffer.slice(fileBuffer.byteOffset, fileBuffer.byteOffset + fileBuffer.byteLength) : fileBuffer) as unknown as BodyInit,
  })
  if (!createRes.ok) {
    const text = await createRes.text()
    console.error('Notion file upload create error:', text)
    throw new Error('Failed to create Notion file upload')
  }
  const json = await createRes.json()
  if (json.object !== 'file_upload') {
    throw new Error('Unexpected response from Notion file upload')
  }
  return json.file_upload_id as string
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
        sorts: [{ property: 'Date', direction: 'descending' }],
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
        sorts: [{ property: 'Date', direction: 'ascending' }],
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

    return NextResponse.json(results)
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to fetch records'
    console.error('GET /api/records error:', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

// ── POST ─────────────────────────────────────────────────────────────

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || ''

    // ── Branch on content-type so we read the body exactly once ──────
    if (contentType.includes('multipart/form-data')) {
      // ── Multipart: use formData() ONCE ────────────────────────────
      const formData = await request.formData()
      const date       = String(formData.get('date') ?? '')
      const item       = String(formData.get('item') ?? '')
      const weightNum  = parseFloat(String(formData.get('weight')))
      const pricePerKgNum = parseFloat(String(formData.get('pricePerKg')))
      const totalNum   = parseFloat(String(formData.get('total')))

      if (!date || !item) {
        return NextResponse.json({ error: 'กรุณากรอกวันที่และชื่อประเภทขยะ' }, { status: 400 })
      }

      const properties: Record<string, unknown> = {
        Item:     { title: [{ text: { content: item } }] },
        Date:     { date: { start: date } },
        Weight:   !isNaN(weightNum) && weightNum > 0 ? { number: weightNum } : null,
        PricePerKg: !isNaN(pricePerKgNum) && pricePerKgNum > 0 ? { number: pricePerKgNum } : null,
        Total:    !isNaN(totalNum) && totalNum >= 0  ? { number: totalNum } : null,
      }

      // Handle optional receipt image uploaded via form field
      const receiptField = formData.get('receipt_image')
      let receiptFiles: Array<{ type: string; file_upload_id: string }> | undefined
      if (receiptField && typeof receiptField === 'object' && 'arrayBuffer' in receiptField) {
        const blob = receiptField as Blob
        const buffer = new Uint8Array(await blob.arrayBuffer())
        if (buffer.length > 0 && buffer.length < 5 * 1024 * 1024) {
          const fileUploadId = await uploadFileToNotion(buffer)
          receiptFiles = [{ type: 'file_upload', file_upload_id: fileUploadId }]
        }
      }
      if (receiptFiles) {
        properties.Receipt = { files: receiptFiles }
      }

      // Clean null values
      Object.keys(properties).forEach(key => {
        if (properties[key] === null) delete properties[key]
      })

      const response = await fetch(`https://api.notion.com/v1/pages`, {
        method: 'POST',
        headers: {
          Authorization: NOTION_AUTH,
          'Notion-Version': '2022-06-28',
          'Content-Type': CONTENT_TYPE,
        },
        body: JSON.stringify({ parent: { database_id: DATABASE_ID }, properties }),
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('Notion pages.create error:', errorText)
        return NextResponse.json({ error: 'Notion API error: ' + errorText.slice(0, 200) }, { status: 500 })
      }

      const data = await response.json()
      return NextResponse.json(data, { status: 201 })

    } else {
      // ── JSON: use request.json() ONCE ─────────────────────────────
      const bodyData = await request.json() as Record<string, unknown>
      const date       = String(bodyData.date ?? '')
      const item       = String(bodyData.item ?? '')
      const weightNum  = parseFloat(String(bodyData.weight))
      const pricePerKgNum = parseFloat(String(bodyData.pricePerKg))
      const totalNum   = parseFloat(String(bodyData.total))

      if (!date || !item) {
        return NextResponse.json({ error: 'กรุณากรอกวันที่และชื่อประเภทขยะ' }, { status: 400 })
      }

      const properties: Record<string, unknown> = {
        Item:       { title: [{ text: { content: item } }] },
        Date:       { date: { start: date } },
        Weight:     !isNaN(weightNum) && weightNum > 0 ? { number: weightNum } : null,
        PricePerKg: !isNaN(pricePerKgNum) && pricePerKgNum > 0 ? { number: pricePerKgNum } : null,
        Total:      !isNaN(totalNum) && totalNum >= 0  ? { number: totalNum } : null,
      }

      Object.keys(properties).forEach(key => {
        if (properties[key] === null) delete properties[key]
      })

      const response = await fetch(`https://api.notion.com/v1/pages`, {
        method: 'POST',
        headers: {
          Authorization: NOTION_AUTH,
          'Notion-Version': '2022-06-28',
          'Content-Type': CONTENT_TYPE,
        },
        body: JSON.stringify({ parent: { database_id: DATABASE_ID }, properties }),
      })

      if (!response.ok) {
        const errorText = await response.text()
        console.error('Notion pages.create error:', errorText)
        return NextResponse.json({ error: 'Notion API error: ' + errorText.slice(0, 200) }, { status: 500 })
      }

      const data = await response.json()
      return NextResponse.json(data, { status: 201 })
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to create record'
    console.error('POST /api/records error:', message)
    return NextResponse.json({ error: message }, { status: 500 })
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
