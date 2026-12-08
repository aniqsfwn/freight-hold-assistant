import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { containersIn, isoDate } from './normalise.ts'

// Ops_Tracker.xlsx: one sheet per period, each with its own header row, names and order of columns.

export interface TrackerRow { sheet: string, rowNo: number, jobNo: string, blNo: string | null, containers: string[], eta: string | null,
  status: string, remarks: string, pic: string }

const COLUMNS: Record<keyof Omit<TrackerRow, 'sheet' | 'rowNo' | 'containers'> | 'containers', RegExp> = {
  jobNo: /^job( ?no\.?)?$/i,
  blNo: /^(b\/?l|booking\/bl|b\/l no)$/i,
  containers: /^(container|cntr no|cont #)$/i,
  eta: /^(eta|etd|arrival|eta pkl)$/i,
  status: /^status$/i,
  remarks: /^(remarks?|notes|status \/ remarks)$/i,
  pic: /^(pic|handler|staff)$/i,
}
// Customer names and the customer contact column are not read: the job list already links the customer.

const cellText = (value: ExcelJS.CellValue): string => {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (typeof value === 'object' && 'richText' in value) return value.richText.map(t => t.text).join('')
  if (typeof value === 'object' && 'text' in value) return String(value.text)
  if (typeof value === 'object' && 'result' in value) return String(value.result ?? '')
  return String(value)
}

export async function readTracker(exportDir: string): Promise<TrackerRow[]> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(join(exportDir, 'Ops_Tracker.xlsx'))
  const rows: TrackerRow[] = []
  for (const sheet of workbook.worksheets) {
    let columns: Partial<Record<keyof typeof COLUMNS, number>> | null = null
    sheet.eachRow({ includeEmpty: false }, (row, rowNo) => {
      const cells = (row.values as ExcelJS.CellValue[]).map(cellText)
      if (!columns) {
        const found: Partial<Record<keyof typeof COLUMNS, number>> = {}
        cells.forEach((c, i) => {
          for (const [key, pattern] of Object.entries(COLUMNS)) if (pattern.test(c.trim()) && !(key in found)) found[key as keyof typeof COLUMNS] = i
        })
        if (found.jobNo !== undefined) columns = found
        return
      }
      const at = (key: keyof typeof COLUMNS) => (columns![key] === undefined ? '' : (cells[columns![key]!] ?? '').trim())
      const jobNo = at('jobNo').toUpperCase()
      if (!/^(IM|EX)\d{6}$/.test(jobNo)) return
      // "closed - delay - pls chase" style cells hold the status and the remark together.
      const statusCell = at('status')
      const remarks = columns!.remarks === columns!.status ? statusCell.replace(/^(closed|open|hold)\s*-\s*/i, '') : at('remarks')
      rows.push({ sheet: sheet.name, rowNo, jobNo, blNo: at('blNo').toUpperCase() || null, containers: containersIn(at('containers')),
        eta: isoDate(sheet.getRow(rowNo).getCell(columns!.eta ?? 0).value ?? at('eta')), status: statusCell.split(/\s*-\s*/)[0]!.toLowerCase(),
        remarks, pic: at('pic') })
    })
  }
  return rows
}
