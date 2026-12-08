// Writes the made-up data set for showing your own Telegram bot (BotFather) working: two invented customers, three
// invented jobs, their emails, tracker rows, tariff and four short invented procedures, in the same formats as the
// legacy exports. Nothing here comes from the project data, so it may go through the real Telegram servers.
// Usage: npm run demo:data   (then npm run demo:setup; see demo/README.md)
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { containerCheckDigitOk } from '../server/legacy/normalise.ts'

const ROOT = join(process.cwd(), '..', 'demo')
const EXPORTS = join(ROOT, 'exports')
const COMPANY = join(ROOT, 'company_files')
const MADE_UP = 'Made-up demo data for the Telegram bot demonstration. Not project data.'

for (const dir of [EXPORTS, COMPANY]) rmSync(dir, { recursive: true, force: true })
for (const dir of [join(EXPORTS, 'emails'), join(EXPORTS, 'documents'), join(COMPANY, 'procedures'), join(COMPANY, 'closed_cases')]) mkdirSync(dir, { recursive: true })
const write = (path: string, text: string) => writeFileSync(path, text.replace(/\n/g, '\r\n'), 'utf8')

/** An owner code and serial with the ISO 6346 check digit that makes it valid. */
function container(serial: string): string {
  for (let d = 0; d <= 9; d++) if (containerCheckDigitOk(`DEMU${serial}${d}`)) return `DEMU${serial}${d}`
  throw new Error('no check digit')
}
const C1 = container('990001')
const C2 = container('990002')
const C3 = container('990003')

// ---- Exports ----

const se16 = (table: string, header: string[], rows: string[][]) =>
  [`Table: ${table}`, MADE_UP, '', header.join('\t'), ...rows.map(r => r.join('\t')), ''].join('\n')

write(join(EXPORTS, 'SE16_PTYMST.txt'), se16('PTYMST', ['PARTYID', 'NAME', 'PTYPE', 'COUNTRY', 'ADDR', 'REGNO', 'NRIC', 'CONTACT', 'PHONE', 'EMAIL'], [
  ['P9901', 'Demo Rambutan Foods Sdn Bhd', 'LOCAL', 'MY', 'Lot 1, Jalan Contoh 1, 40000 Shah Alam', '202601000001', '', 'Aina Contoh', '+60 3-0000 0101', 'aina@rambutan-demo.example'],
  ['P9902', 'Demo Cempedak Exports Sdn Bhd', 'LOCAL', 'MY', 'Lot 2, Jalan Contoh 2, 41000 Klang', '202601000002', '', 'Badrul Contoh', '+60 3-0000 0202', 'badrul@cempedak-demo.example'],
]))

write(join(EXPORTS, 'LEGACY_JOB_LIST.txt'), [
  'SELAT BESTARI LOGISTICS - JOB LIST (made-up demo data)', '',
  'JOB NO    D  CUSTOMER                        B/L NO        VESSEL          ETA/ETD     ST',
  'IM990001  I  Demo Rambutan Foods Sdn Bhd     PLCN26990001  PELICAN CREST   22.10.2026  REL',
  'IM990002  I  Demo Rambutan Foods Sdn Bhd     PLCN26990002  PELICAN BAY     19.11.2026  OPN',
  'EX990001  E  Demo Cempedak Exports Sdn Bhd   ORCH26990003  ORCHID STAR     16.11.2026  BKD', '',
].join('\n'))

write(join(EXPORTS, 'LEGACY_CONTAINER_LIST.csv'), [
  'JOBNO;CNTRNO;SIZE;TYPE;SEAL;DISCHARGED;GATE_OUT;GATE_IN;EMPTY_RETURNED',
  `IM990001;${C1};40;HC;SD990001;22.10.26;07.11.26;;10.11.26`,
  `IM990002;${C2};20;GP;SD990002;;;;`,
  `EX990001;${C3};40;HC;SD990003;;10.11.26;13.11.26;`, '',
].join('\n'))

write(join(EXPORTS, 'LEGACY_CHARGES.csv'), [
  'JOBNO;LINE;CODE;DESCRIPTION;CURR;AMOUNT;RATE;INVOICE;POSTED',
  'IM990001;1;THC;Terminal handling (made-up);MYR;650,00;1;DEMO-INV-0001;08.11.26',
  'TOTAL IM990001;;;;;650,00;;;', '',
].join('\n'))

write(join(EXPORTS, 'SE16_CUSREF.txt'), se16('CUSREF', ['JOBNO', 'FORMTYPE', 'FORMNO', 'SUBMITDT', 'CUSSTATUS', 'APPRDT', 'HSCODE', 'CIFMYR', 'DUTYMYR'], [
  ['IM990001', 'K1', 'DEMO-K1-0001', '21.10.2026', 'APPROVED', '06.11.2026', '08045000', '48.000,00', '0,00'],
  ['EX990001', 'K2', 'DEMO-K2-0001', '11.11.2026', 'APPROVED', '12.11.2026', '08109000', '36.000,00', '0,00'],
]))
write(join(EXPORTS, 'SE16_PRMMST.txt'), se16('PRMMST', ['JOBNO', 'PRMTYPE', 'PRMNO', 'APPLDT', 'APPRDT', 'STATUS'], []))

write(join(EXPORTS, 'REF_carrier_free_time_and_tariff.csv'), [
  'carrier_code,carrier,import_combined_free_days,export_empty_detention_free_days,tier_days,rate_20ft_RM_per_day,rate_40ft_RM_per_day,valid_from',
  'PLCN,Pelican Shipping,7,5,7,50,100,2026-01-01',
  'PLCN,Pelican Shipping,7,5,after,100,200,2026-01-01',
  'ORCH,Orchid Container Line,7,5,7,50,100,2026-01-01',
  'ORCH,Orchid Container Line,7,5,after,100,200,2026-01-01',
  `# ${MADE_UP}`, '',
].join('\n'))

// ---- Emails (fixed wording, as the senders use) ----

const email = (file: string, from: string, to: string, date: string, subject: string, body: string) =>
  write(join(EXPORTS, 'emails', `${file}.eml`), `From: ${from}\nTo: ${to}\nDate: ${date}\nSubject: ${subject}\n\n${body}\n\n-- \n${MADE_UP}\n`)
const OPS = 'Siti Contoh <ops1@selatbestari.example>'

email('20261015_0001', 'Hafiz Contoh <ops@pelican-agency.example>', OPS, 'Thu, 15 Oct 2026 10:00:00 +0800',
  'Pre-alert IM990001 PLCN26990001 PELICAN CREST V.26E',
  `Dear Selat Bestari,\n\nPre-alert for B/L PLCN26990001, container ${C1}.\nETA Port Klang (Westport) 22/10/2026 on PELICAN CREST V.26E.\nFree time (combined D&D) is 7 days from discharge.\n\nRegards,\nHafiz Contoh\nPelican Agency`)
email('20261023_0002', 'Customs SMK Notification', OPS, 'Fri, 23 Oct 2026 09:30:00 +0800',
  'K1 DEMO-K1-0001 queried - IM990001',
  'The valuation unit has queried K1 DEMO-K1-0001 for IM990001 (B/L PLCN26990001). The declared CIF value is lower than the reference value.\nPlease submit proof of payment and the sales contract.\n\n(System generated)')
email('20261106_0003', 'Hafiz Contoh <ops@pelican-agency.example>', OPS, 'Fri, 06 Nov 2026 15:00:00 +0800',
  'IM990001 PLCN26990001 release',
  `Customs release obtained and D/O issued for IM990001, container ${C1}.\nFree time ends 28/10/2026.\n\nRegards,\nHafiz Contoh\nPelican Agency`)
email('20261112_0004', 'Mei Ling Contoh <billing@pelican-agency.example>', OPS, 'Thu, 12 Nov 2026 11:00:00 +0800',
  'D&D invoice IM990001 PLCN26990001',
  `Please find D&D invoice for B/L PLCN26990001, container ${C1}.\nDischarge date 22/10/2026, empty return 10/11/2026, free time 7 days, 12 chargeable days.\nTotal RM 1,700.00\n\nMei Ling Contoh\nPelican Agency`)
email('20261117_0005', 'Hafiz Contoh <ops@pelican-agency.example>', OPS, 'Tue, 17 Nov 2026 08:45:00 +0800',
  'Vessel delay PELICAN BAY V.26S - IM990002',
  'Please be informed PELICAN BAY V.26S is delayed due to engine repair at the previous port. Revised ETA Port Klang: 26/11/2026 (previously 19/11/2026).\n\nRegards,\nHafiz Contoh\nPelican Agency')
email('20261116_0006', 'Ravi Contoh <ops@orchid-agency.example>', OPS, 'Mon, 16 Nov 2026 17:20:00 +0800',
  'Rolled cargo ORCHID STAR V.26W - EX990001',
  `Booking for EX990001 (B/L ORCH26990003, container ${C3}) has been rolled to the next sailing due to space constraint. The container will go on the next sailing 24/11/2026. We regret the inconvenience.\n\nRavi Contoh\nOrchid Agency`)

// ---- Tracker ----

const workbook = new ExcelJS.Workbook()
const sheet = workbook.addWorksheet('Nov 2026')
sheet.addRow(['Job No', 'B/L', 'Container', 'ETA', 'Status', 'Remarks', 'PIC'])
sheet.addRow(['IM990001', 'PLCN26990001', C1, '22/10/2026', 'closed', 'customs valuation query, proof of payment sent 03/11', 'Siti Contoh'])
sheet.addRow(['IM990002', 'PLCN26990002', C2, '19/11/2026', 'open', 'vessel delayed, new ETA 26/11', 'Siti Contoh'])
sheet.addRow(['EX990001', 'ORCH26990003', C3, '16/11/2026', 'open', 'rolled by carrier, next vsl 24/11', 'Siti Contoh'])
sheet.addRow([MADE_UP])
await workbook.xlsx.writeFile(join(EXPORTS, 'Ops_Tracker.xlsx'))

// ---- Company files: four short invented procedures, no closed cases, no contacts ----

/** A one-page PDF with one line of Helvetica text per entry, enough for the procedure reader. */
function pdf(lines: string[]): Buffer {
  const esc = (t: string) => t.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const stream = ['BT', '/F1 11 Tf', '16 TL', '56 790 Td', ...lines.map(l => `(${esc(l)}) Tj T*`), 'ET'].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const PROCEDURES: { code: string, title: string, file: string, lines: string[] }[] = [
  { code: 'POL-01', title: 'Demurrage, detention and storage: who pays (demo)', file: 'POL-01_v2_demo.pdf', lines: [
    '1. Purpose', 'This made-up policy explains who pays demurrage, detention and storage in the demo.',
    '2. Charges and responsibility',
    '2.1 Free time starts on the day of discharge and is set by the carrier tariff.',
    '2.2 Days caused by a hold are charged to the party responsible for that hold; days no hold explains are reported as unexplained.',
    '3. Waivers', '3.1 Only a supervisor may approve a waiver request; staff never promise one.'] },
  { code: 'SOP-IMP-02', title: 'Customs valuation query (demo)', file: 'SOP-IMP-02_v1_demo.pdf', lines: [
    '1. Purpose', 'What to do when Customs queries the declared value of an import (made-up procedure).',
    '2. Documents required', '2.1 Proof of payment, such as the bank transfer slip, and the signed sales contract.',
    '3. What to tell the customer', '3.1 Tell the customer that Customs is checking the declared value and which documents are needed. Do not promise a release date.'] },
  { code: 'SOP-IMP-08', title: 'Vessel delay and port congestion (demo)', file: 'SOP-IMP-08_v1_demo.pdf', lines: [
    '1. Purpose', 'What to do when a vessel is late or the port is congested (made-up procedure).',
    '2. What to tell the customer', '2.1 Give the revised ETA from the carrier. A vessel delay creates no D&D, because free time starts at discharge.'] },
  { code: 'SOP-EXP-03', title: 'Cargo rolled by the carrier (demo)', file: 'SOP-EXP-03_v1_demo.pdf', lines: [
    '1. Purpose', 'What to do when the carrier rolls an export booking to a later vessel (made-up procedure).',
    '2. What to tell the customer', '2.1 Give the next sailing date. Port storage while the box waits is claimed from the carrier.'] },
]
for (const p of PROCEDURES) writeFileSync(join(COMPANY, 'procedures', p.file), pdf([`${p.code} ${p.title}`, '', ...p.lines, '', MADE_UP]))
write(join(COMPANY, 'procedures', 'PROCEDURE_REGISTER.csv'), ['doc_code,version,title,file,status,effective_date',
  ...PROCEDURES.map(p => `${p.code},${p.file.match(/_v(\d+)_/)![1]},"${p.title}",${p.file},current,2026-01-01`), ''].join('\n'))
write(join(COMPANY, 'closed_cases', 'CASE_INDEX.csv'), 'case_id,file,title,opened,closed,job_no,customer\n')
write(join(COMPANY, 'telegram_contacts.csv'), 'chat_id,party_id,contact\n')

console.log(`Made-up demo data written to ${ROOT}: 2 customers, 3 jobs, 6 emails, 4 procedures.`)
