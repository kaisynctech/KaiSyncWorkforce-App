/**
 * PDFs of the digital forms on the company letterhead, laid out like the paper forms:
 * the Daily PPE inspection record and the Toolbox talk register.
 */
import { jsPDF } from 'jspdf'
import { drawLetterhead, finishDocument, PAGE, type Letterhead } from '@/lib/letterhead'
import { ANSWER_LABEL, dayLabel, isFailed, timeOf, type Answer, type FormRecord } from '@/lib/digital-forms'

const INK: [number, number, number] = [15, 23, 42]
const MUTED: [number, number, number] = [100, 116, 139]
const RED: [number, number, number] = [185, 28, 28]

function heading(doc: jsPDF, text: string, y: number): number {
  doc.setFillColor(30, 58, 95)
  doc.rect(PAGE.left, y - 4, PAGE.right - PAGE.left, 6.5, 'F')
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.setTextColor(255, 255, 255)
  doc.text(text.toUpperCase(), PAGE.left + 2, y)
  doc.setTextColor(...INK)
  return y + 7
}

function need(doc: jsPDF, y: number, h: number): number {
  if (y + h > PAGE.bottom - 4) { doc.addPage(); return 20 }
  return y
}

function image(doc: jsPDF, dataUrl: string | null | undefined, x: number, y: number, maxW: number, maxH: number) {
  if (!dataUrl) return
  try {
    const p = doc.getImageProperties(dataUrl)
    const s = Math.min(maxW / p.width, maxH / p.height)
    doc.addImage(dataUrl, 'PNG', x, y, p.width * s, p.height * s, undefined, 'FAST')
  } catch { /* unreadable signature is left out */ }
}

function pair(doc: jsPDF, label: string, value: string, x: number, y: number, w: number) {
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...MUTED)
  doc.text(label, x, y)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...INK)
  doc.text(doc.splitTextToSize(value || '—', w - 34)[0] ?? '—', x + 33, y)
  doc.setDrawColor(226, 232, 240)
  doc.line(x + 32, y + 1.2, x + w - 3, y + 1.2)
}

export function buildPpePdf(letterhead: Letterhead, rec: FormRecord): jsPDF {
  // Invoice footer text (payment terms) does not belong on a safety form.
  const lh: Letterhead = { ...letterhead, footer: null }
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const cfg = rec.config
  const e = rec.data.employee
  const answers = rec.data.answers ?? {}
  const { left, right } = PAGE
  const half = (right - left) / 2
  let y = drawLetterhead(doc, lh, {
    title: 'PPE inspection',
    meta: [['Date', dayLabel(rec.form_date)], ['Employee no.', e?.number ?? '—'], ['Status', rec.status === 'cleared' ? 'Cleared to work' : rec.status === 'not_cleared' ? 'Not cleared' : 'To verify']],
  })

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.setTextColor(...INK)
  doc.text(cfg.doc_title ?? rec.name, left, y)
  y += 5
  if (cfg.purpose) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...MUTED)
    const l = doc.splitTextToSize(`Purpose: ${cfg.purpose}`, right - left) as string[]
    doc.text(l, left, y)
    y += l.length * 3.6 + 3
  }

  y = heading(doc, '1. Employee information', y + 2)
  const info: [string, string][] = [
    ['Employee name', e?.name ?? ''], ['Employee number', e?.number ?? ''],
    ['Department / site', e?.site ?? ''], ['Job title', e?.job_title ?? ''],
    ['Date', dayLabel(rec.form_date)], ['Supervisor', e?.supervisor ?? ''],
  ]
  for (let i = 0; i < info.length; i += 2) {
    pair(doc, info[i][0], info[i][1], left, y + 1, half)
    pair(doc, info[i + 1][0], info[i + 1][1], left + half + 2, y + 1, half)
    y += 6.5
  }
  y += 2

  ;(cfg.sections ?? []).forEach((sec, si) => {
    y = need(doc, y, 20)
    y = heading(doc, `${si + 2}. ${sec.title}`, y + 2)
    const cols = sec.answers
    const colW = 13
    const ansX = right - cols.length * colW
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(...MUTED)
    doc.text('No.', left + 1, y)
    doc.text('Requirement', left + 10, y)
    cols.forEach((c, i) => doc.text(ANSWER_LABEL[c as Answer], ansX + i * colW + colW / 2, y, { align: 'center' }))
    y += 2
    doc.setDrawColor(203, 213, 225)
    doc.line(left, y, right, y)
    y += 4
    sec.items.forEach((it, ii) => {
      y = need(doc, y, 7)
      const a = answers[it.key]
      const bad = isFailed(sec, it, a)
      const lines = doc.splitTextToSize(it.label, ansX - left - 12) as string[]
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(...(bad ? RED : INK))
      doc.text(String(ii + 1), left + 1, y)
      doc.text(lines, left + 10, y)
      cols.forEach((c, i) => {
        const cx = ansX + i * colW + colW / 2
        doc.setDrawColor(148, 163, 184)
        doc.rect(cx - 2, y - 3, 4, 4)
        if (a === c) {
          doc.setFont('helvetica', 'bold')
          doc.setTextColor(...(bad ? RED : INK))
          doc.text('X', cx, y + 0.2, { align: 'center' })
        }
      })
      y += Math.max(5.2, lines.length * 3.8 + 1.4)
      doc.setDrawColor(241, 245, 249)
      doc.line(left, y - 3.4, right, y - 3.4)
    })
  })

  const n = (cfg.sections ?? []).length + 2
  y = need(doc, y, 34)
  y = heading(doc, `${n}. Employee declaration`, y + 2)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(8.5)
  doc.setTextColor(...INK)
  const dec = doc.splitTextToSize(cfg.declaration ?? '', right - left) as string[]
  doc.text(dec, left, y)
  y += dec.length * 3.8 + 3
  doc.setTextColor(...MUTED)
  doc.text('Employee signature:', left, y + 8)
  image(doc, rec.data.signature, left + 32, y, 55, 14)
  doc.text('Time of inspection:', left + half + 2, y + 8)
  doc.setTextColor(...INK)
  doc.setFont('helvetica', 'bold')
  doc.text(timeOf(rec.submitted_at), left + half + 34, y + 8)
  y += 18

  y = need(doc, y, 48)
  y = heading(doc, `${n + 1}. Supervisor verification`, y + 2)
  const v = rec.verification
  const vq = cfg.verify ?? []
  for (let i = 0; i < vq.length; i += 2) {
    for (let j = 0; j < 2 && i + j < vq.length; j++) {
      const q = vq[i + j]
      const x = left + j * (half + 2)
      const val = v?.answers?.[q.key]
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(8.5)
      doc.setTextColor(...MUTED)
      doc.text(`${q.label}:`, x, y)
      doc.setFont('helvetica', 'bold')
      doc.setTextColor(...(q.key === 'cleared' && val === 'no' ? RED : INK))
      doc.text(val === 'yes' ? 'Yes' : val === 'no' ? 'No' : '—', x + 52, y)
    }
    y += 5.5
  }
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(...MUTED)
  doc.text('Comments / corrective action:', left, y + 1)
  doc.setTextColor(...INK)
  const cm = doc.splitTextToSize(v?.comment || (v ? 'None' : ''), right - left - 48) as string[]
  doc.text(cm, left + 46, y + 1)
  y += Math.max(6, cm.length * 3.8 + 2)
  doc.setTextColor(...MUTED)
  doc.text('Supervisor name:', left, y + 8)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(...INK)
  doc.text(v?.name ?? '', left + 28, y + 8)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(...MUTED)
  doc.text('Signature / date:', left + half + 2, y + 8)
  image(doc, v?.signature, left + half + 30, y, 40, 12)
  if (v?.at) { doc.setTextColor(...INK); doc.text(`${dayLabel(v.at)} ${timeOf(v.at)}`, right, y + 14, { align: 'right' }) }
  y += 20

  if (cfg.note) {
    y = need(doc, y, 12)
    doc.setFontSize(7.5)
    doc.setTextColor(...MUTED)
    const nl = doc.splitTextToSize(cfg.note, right - left) as string[]
    doc.text(nl, left, y)
    y += nl.length * 3.4
  }
  finishDocument(doc, lh, { y: y + 4, bank: false, reference: null })
  if (cfg.footer) {
    const pages = doc.getNumberOfPages()
    for (let p = 1; p <= pages; p++) { doc.setPage(p); doc.setFontSize(7.5); doc.setTextColor(...MUTED); doc.text(cfg.footer, left, 291) }
  }
  return doc
}

export type RegisterPerson = { id_number: string | null; phone: string | null; number: string | null }

/** `lookup` gives ID / passport and phone from employee records (office only). */
export function buildRegisterPdf(letterhead: Letterhead, rec: FormRecord, lookup: (employeeId: string) => RegisterPerson | null): jsPDF {
  const lh: Letterhead = { ...letterhead, footer: null }
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const { left, right } = PAGE
  let y = drawLetterhead(doc, lh, {
    title: 'Toolbox talk',
    meta: [['Date', dayLabel(rec.form_date)], ['Status', rec.status === 'signed' ? 'Signed off' : 'Not signed off']],
  })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(12)
  doc.setTextColor(...INK)
  doc.text((rec.config.doc_title ?? 'Toolbox talk register').toUpperCase(), left, y)
  y += 7
  const half = (right - left) / 2
  pair(doc, 'Site', rec.data.site ?? '', left, y, half)
  pair(doc, 'Topic', rec.data.topic ?? '', left + half + 2, y, half)
  y += 6.5
  pair(doc, 'Date', dayLabel(rec.form_date), left, y, half)
  pair(doc, 'Presented by', rec.data.presenter ?? '', left + half + 2, y, half)
  y += 9

  const cols = [{ t: 'No', w: 10 }, { t: 'Employees', w: 52 }, { t: 'ID/Passport number', w: 38 }, { t: 'Contact numbers', w: 30 }, { t: 'Signature', w: right - left - 130 }]
  const head = () => {
    doc.setFillColor(30, 58, 95)
    doc.rect(left, y - 4.5, right - left, 7, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(255, 255, 255)
    let x = left
    for (const c of cols) { doc.text(c.t, x + 1.5, y); x += c.w }
    y += 5
  }
  head()
  const rowH = 12
  ;(rec.data.attendees ?? []).forEach((a, i) => {
    if (y + rowH > PAGE.bottom - 30) { doc.addPage(); y = 20; head() }
    const p = a.employee_id ? lookup(a.employee_id) : null
    const vals = [String(i + 1), a.name, (a.manual ? a.id_number : p?.id_number) ?? '', (a.manual ? a.phone : p?.phone) ?? '']
    doc.setDrawColor(203, 213, 225)
    let x = left
    cols.forEach((c, ci) => {
      doc.rect(x, y - 1.5, c.w, rowH)
      if (ci < 4) {
        doc.setFont('helvetica', ci === 1 ? 'bold' : 'normal')
        doc.setFontSize(8.5)
        doc.setTextColor(...INK)
        doc.text(doc.splitTextToSize(vals[ci], c.w - 3).slice(0, 2), x + 1.5, y + 4)
      } else if (a.signature) {
        image(doc, a.signature, x + 1, y - 1, c.w - 14, rowH - 1)
        doc.setFontSize(6.5)
        doc.setTextColor(...MUTED)
        doc.text(timeOf(a.signed_at), x + c.w - 1.5, y + rowH - 3, { align: 'right' })
      }
      x += c.w
    })
    y += rowH
  })

  y = need(doc, y + 8, 30)
  const so = rec.signoff
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(9)
  doc.setTextColor(...INK)
  doc.text(`Signed off by ${rec.config.signoff_title ?? 'Managing Director'}`, left, y)
  y += 5
  doc.setFont('helvetica', 'normal')
  doc.text(so?.name ?? rec.config.signoff_name ?? '', left, y)
  image(doc, so?.signature, left + 60, y - 8, 45, 14)
  y += 7
  doc.setTextColor(...MUTED)
  doc.text(`Date: ${so ? dayLabel(so.at) : '________________'}`, left, y)
  finishDocument(doc, lh, { y: y + 8, bank: false, reference: null })
  return doc
}
