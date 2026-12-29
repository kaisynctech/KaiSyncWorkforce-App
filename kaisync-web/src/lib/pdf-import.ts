/**
 * Reads figures out of a PDF from the previous payroll (29 Dec 2026). Suggestions only: HR must confirm them.
 * Two kinds of PDF:
 *  - IRP5 / IT3(a) certificates: each certificate's SARS codes and amounts, ID / tax / employee number, period.
 *  - Any table (payroll register): the text is put back into rows and columns, then HR matches the columns
 *    exactly like an Excel file.
 * Works on the text inside the PDF. A scanned PDF (a picture) has no text and cannot be read.
 */
import type { EasyFile } from '@/lib/easyfile-import'
import { findHeaderRow, parseAmount, type ImportRow } from '@/lib/opening-import'

export type PdfItem = { str: string; x: number; y: number; w: number; size: number }
export type PdfPage = { items: PdfItem[] }
type Cell = { text: string; x0: number; x1: number }
type Line = { page: number; y: number; cells: Cell[]; items: PdfItem[] }

const NOT_STORED = new Set(['3696', '3697', '3698', '3699', '4497', '4149', '4150'])
const isAmountCode = (s: string) => { if (!/^\d{4}$/.test(s)) return false; const n = Number(s); return ((n >= 3601 && n <= 3999) || (n >= 4001 && n <= 4599)) }

/** Groups the PDF text into lines (same height on the page) and cells (text close together). */
export function pdfLines(pages: PdfPage[]): Line[] {
  const out: Line[] = []
  pages.forEach((pg, pi) => {
    const items = pg.items.filter(i => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x)
    const groups: PdfItem[][] = []
    for (const it of items) {
      const g = groups.find(g => Math.abs(g[0].y - it.y) <= Math.max(2, it.size * 0.3))
      if (g) g.push(it); else groups.push([it])
    }
    for (const g of groups) {
      g.sort((a, b) => a.x - b.x)
      const cells: Cell[] = []
      for (const it of g) {
        const last = cells[cells.length - 1]
        const gap = last ? it.x - last.x1 : Infinity
        if (last && gap < Math.max(3, it.size * 0.8)) { last.text += (gap > it.size * 0.15 ? ' ' : '') + it.str.trim(); last.x1 = it.x + it.w }
        else cells.push({ text: it.str.trim(), x0: it.x, x1: it.x + it.w })
      }
      out.push({ page: pi + 1, y: g[0].y, cells, items: g })
    }
  })
  return out
}

/** True when the text looks like IRP5 / IT3(a) certificates rather than a table. */
export function looksLikeCertificates(lines: Line[]): boolean {
  const text = lines.map(l => l.cells.map(c => c.text).join(' ')).join('\n')
  const heads = (text.match(/\bIRP\s?5\b|\bIT\s?3\s?\(?a\)?/gi) ?? []).length
  const codeLines = lines.filter(l => l.cells.some(c => /^3601\b/.test(c.text))).length
  return heads > 0 && codeLines > 0
}

/** SA ID numbers carry a Luhn check digit. */
export function validSaId(s: string): boolean {
  if (!/^\d{13}$/.test(s)) return false
  let sum = 0
  for (let i = 0; i < 13; i++) { let d = Number(s[12 - i]); if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9 } sum += d }
  return sum % 10 === 0
}

function toDate(s: string): string | null {
  let m = s.match(/\b(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})\b/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/\b(\d{2})[-/.](\d{2})[-/.](\d{4})\b/)
  if (m) return `${m[3]}-${m[2]}-${m[1]}`
  return null
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.slice(0, 7).split('-').map(Number)
  for (let i = 0; i < 24; i++) {
    const ym = `${y}-${String(m).padStart(2, '0')}`
    out.push(ym); if (ym >= to.slice(0, 7)) break
    m++; if (m > 12) { m = 1; y++ }
  }
  return out
}

const LABEL_WORDS = /\b(surname|first|two|names?|full|employee|employee's|number|no|initials|passport|code|nature|of|person|period|date|start|end|from|to)\b|[:().#-]/gi
/** Value written after a label or SARS field code on the same line, e.g. "Surname (3030)  Cele" or "3030 Cele". */
function after(line: Line, re: RegExp): string {
  const i = line.cells.findIndex(c => re.test(c.text))
  if (i < 0) return ''
  const own = line.cells[i].text.replace(re, ' ').replace(LABEL_WORDS, ' ').replace(/\s+/g, ' ').trim()
  return own || (line.cells[i + 1]?.text ?? '').trim()
}

/** IRP5 / IT3(a) certificates: one ImportRow per certificate. A new certificate starts at a new certificate number or ID. */
export function readCertificates(lines: Line[], taxYear: number): EasyFile {
  const out: EasyFile = { employer: '', payeReference: '', transactionYear: null, period: null, test: false, software: '', rows: [], problems: [], notes: [], label: 'PDF with IRP5 / IT3(a) certificates' }
  type Block = { lines: Line[]; cert: string; id: string }
  const blocks: Block[] = []
  let cur: Block | null = null
  for (const l of lines) {
    const text = l.cells.map(c => c.text).join(' ')
    const cert = (text.match(/\b([A-Z0-9]{30})\b/) ?? [])[1] ?? ''
    const id = (text.match(/\b(\d{13})\b/g) ?? []).find(validSaId) ?? ''
    const startsNew = /\b(IRP\s?5|IT\s?3\s?\(?a\)?)\b/i.test(text) && /certificate|employee tax/i.test(text)
    const newCert = !!(cur && cert && cur.cert && cert !== cur.cert)
    const newId = !!(cur && id && cur.id && id !== cur.id)
    if (!cur || startsNew || newCert || newId) { cur = { lines: [], cert: '', id: '' }; blocks.push(cur) }
    cur!.lines.push(l)
    if (cert && !cur!.cert) cur!.cert = cert
    if (id && !cur!.id) cur!.id = id
  }
  // A page without its own certificate number or ID (e.g. "continued") belongs to the certificate before it.
  for (let i = blocks.length - 1; i > 0; i--) {
    if (!blocks[i].cert && !blocks[i].id) { blocks[i - 1].lines.push(...blocks[i].lines); blocks.splice(i, 1) }
  }
  const paye = lines.map(l => l.cells.map(c => c.text).join(' ')).join(' ').match(/PAYE\s*(?:ref(?:erence)?\.?\s*(?:no\.?|number)?|reference number)?\s*[:.]?\s*(7\d{9})/i)
  if (paye) out.payeReference = paye[1]
  for (const b of blocks) {
    const amounts: Record<string, number> = {}
    const problems: string[] = []
    let from: string | null = null, to: string | null = null, yoa = '', tax = '', empNo = '', surname = '', names = '', passport = ''
    for (const l of b.lines) {
      const text = l.cells.map(c => c.text).join(' ')
      if (!from) { const v = after(l, /\(?\b3170\b\)?/); if (v) from = toDate(v) }
      if (!to) { const v = after(l, /\(?\b3180\b\)?/); if (v) to = toDate(v) }
      if (!from && !to) { const m = text.match(/period\D{0,30}?(\d{4}[-/.]?\d{2}[-/.]?\d{2}|\d{2}[-/.]\d{2}[-/.]\d{4})\D{1,10}(\d{4}[-/.]?\d{2}[-/.]?\d{2}|\d{2}[-/.]\d{2}[-/.]\d{4})/i); if (m) { from = toDate(m[1]); to = toDate(m[2]) } }
      if (!yoa) { const m = text.match(/(?:3025|year of assessment)\D{0,20}(20\d{2})/i); if (m) yoa = m[1] }
      if (!tax) { const m = text.match(/(?:3100|income tax ref(?:erence)?(?: no\.?| number)?)\D{0,20}([0-39]\d{9})\b/i); if (m) tax = m[1] }
      if (!empNo) empNo = after(l, /\(?\b3160\b\)?/) || after(l, /^employee (?:no\.?|number)\s*:?/i)
      if (!surname) surname = after(l, /\(?\b3030\b\)?/) || after(l, /^surname\s*:?/i)
      if (!names) names = after(l, /\(?\b3040\b\)?/) || after(l, /^(?:first (?:two )?names|full names)\s*:?/i)
      if (!passport) passport = after(l, /\(?\b3070\b\)?/)
      // Codes and amounts: a code cell, then the next number before the next code (two columns per line are common).
      for (let i = 0; i < l.cells.length; i++) {
        const code = (l.cells[i].text.match(/^(\d{4})\b/) ?? [])[1]
        if (!code || !isAmountCode(code) || NOT_STORED.has(code)) continue
        let amount: number | null = null
        const rest = l.cells[i].text.slice(4).trim()
        const candidates = [rest.split(/\s{2,}/).pop() ?? '', ...l.cells.slice(i + 1).map(c => c.text)]
        for (const c of candidates) {
          if (/^\d{4}\b/.test(c) && isAmountCode(c.slice(0, 4))) break
          const tail = (c.match(/(?:R\s?)?-?\d[\d\s,.]*$/) ?? [''])[0].trim()
          if (!tail) continue
          const a = parseAmount(tail)
          if (a !== null) { amount = a; break }
        }
        if (amount === null) continue
        if (amount < 0) { problems.push(`${code}: negative amount`); continue }
        if (amounts[code] !== undefined && amounts[code] !== amount) problems.push(`${code} appears twice with different amounts`)
        if (amount > 0) amounts[code] = amount
      }
    }
    if (!b.cert && !b.id && !Object.keys(amounts).length) continue
    if (yoa && Number(yoa) !== taxYear) problems.push(`This certificate is for tax year ${yoa}, not ${taxYear}`)
    if (!Object.keys(amounts).some(c => Number(c) < 4000)) problems.push('No income codes (3601 …) found on this certificate')
    const notes: string[] = []
    if (!from || !to) notes.push('Period not found on the certificate: the months below are used')
    if (b.cert && !/^[A-Z0-9]{30}$/.test(b.cert)) problems.push('Certificate number must be 30 letters / digits')
    const row: ImportRow = {
      rowNumber: b.lines[0].page, sourceName: [names, surname].filter(Boolean).join(' '),
      idNumber: b.id || passport, taxNumber: tax, employeeNumber: empNo, certificate: b.cert, month: null, amounts, problems, notes,
      periodFrom: from && to && from <= to ? from : undefined, periodTo: from && to && from <= to ? to : undefined,
      periodMonths: from && to && from <= to ? monthsBetween(from, to) : undefined,
    }
    out.rows.push(row)
  }
  if (!out.rows.length) out.problems.push('No certificates with SARS codes and amounts were found in this PDF.')
  return out
}

/**
 * A table PDF as rows and columns. Columns come from the header line's positions, so an empty cell does not
 * shift the next value into the wrong column. Lines above the header are kept as they are.
 */
export function pdfToGrid(lines: Line[]): unknown[][] {
  const gapRows = lines.map(l => l.cells.map(c => c.text))
  const h = findHeaderRow(gapRows)
  const header = lines[h]
  if (!header) return gapRows
  const centres = header.cells.map(c => (c.x0 + c.x1) / 2)
  const bounds = centres.slice(1).map((c, i) => (centres[i] + c) / 2)
  const colOf = (x0: number, x1: number) => {
    // Numbers are usually right-aligned under their header, text left-aligned: use the middle of the cell.
    const mid = (x0 + x1) / 2
    let k = 0
    while (k < bounds.length && mid > bounds[k]) k++
    return k
  }
  return lines.map((l, i) => {
    if (i <= h) return l.cells.map(c => c.text)
    const row: string[] = header.cells.map(() => '')
    for (const c of l.cells) { const k = colOf(c.x0, c.x1); row[k] = row[k] ? `${row[k]} ${c.text}` : c.text }
    return row
  })
}

/** Reads a PDF in the browser (nothing is uploaded) into pages of positioned text. */
export async function readPdf(data: ArrayBuffer): Promise<PdfPage[]> {
  const { getDocumentProxy } = await import('unpdf')
  const doc = await getDocumentProxy(new Uint8Array(data))
  const pages: PdfPage[] = []
  for (let p = 1; p <= Math.min(doc.numPages, 500); p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    const items: PdfItem[] = []
    for (const it of content.items as { str?: string; transform?: number[]; width?: number; height?: number }[]) {
      if (typeof it.str !== 'string' || !it.transform) continue
      items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width ?? 0, size: Math.abs(it.transform[3] || it.height || 10) })
    }
    pages.push({ items })
  }
  return pages
}
