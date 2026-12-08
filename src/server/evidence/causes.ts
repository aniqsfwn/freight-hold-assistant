import type { Cause } from '../legacy/emails.ts'

// What each cause means, who is responsible and who pays: POL-01 version 2 section 3 and the current SOPs.
// Plain data, so the AI never decides responsibility; it only reports what this table says.

export interface CauseInfo {
  label: string, direction: 'IMPORT' | 'EXPORT' | 'BOTH', responsible: string, paidBy: string, procedure: string,
  /** true when D&D days during this cause are counted against it (POL-01 2.2); a vessel delay creates none (SOP-IMP-08 3.3). */
  createsCharges: boolean,
}

export const CAUSES: Record<Cause, CauseInfo> = {
  doc_mismatch: { label: 'Document mismatch (B/L, invoice, packing list or declaration)', direction: 'BOTH', responsible: 'Shipper',
    paidBy: "Billed to the consignee; recoverable from the shipper (the party who made the error)", procedure: 'SOP-IMP-07', createsCharges: true },
  valuation_query: { label: 'Customs query on declared value', direction: 'IMPORT', responsible: 'Consignee', paidBy: 'Consignee', procedure: 'SOP-IMP-02', createsCharges: true },
  hs_query: { label: 'Customs query on HS classification', direction: 'IMPORT', responsible: 'Consignee', paidBy: 'Consignee', procedure: 'SOP-IMP-01', createsCharges: true },
  customs_exam: { label: 'Customs physical examination', direction: 'IMPORT', responsible: 'Customs (routine selection)', paidBy: 'Consignee; a waiver may be requested',
    procedure: 'SOP-IMP-03', createsCharges: true },
  import_permit: { label: 'Import permit or agency approval pending', direction: 'IMPORT', responsible: 'Consignee', paidBy: 'Consignee', procedure: 'SOP-IMP-04', createsCharges: true },
  duty_unpaid: { label: 'Duty and tax not yet paid', direction: 'IMPORT', responsible: 'Consignee', paidBy: 'Consignee', procedure: 'SOP-IMP-05', createsCharges: true },
  do_hold_freight: { label: 'Delivery order held: freight or origin charges unpaid by the shipper', direction: 'IMPORT', responsible: 'Shipper',
    paidBy: 'Billed to the consignee; recoverable from the shipper', procedure: 'SOP-IMP-06', createsCharges: true },
  vessel_delay: { label: 'Vessel delay', direction: 'BOTH', responsible: 'Carrier', paidBy: 'No D&D arises (free time starts at discharge)', procedure: 'SOP-IMP-08', createsCharges: false },
  congestion: { label: 'Port or yard congestion', direction: 'IMPORT', responsible: 'Terminal / carrier', paidBy: 'Claim from the carrier or terminal', procedure: 'SOP-IMP-08', createsCharges: true },
  consignee_not_ready: { label: 'Consignee not ready to receive', direction: 'IMPORT', responsible: 'Consignee', paidBy: 'Consignee', procedure: 'SOP-IMP-09', createsCharges: true },
  haulier_shortage: { label: 'Haulier shortage (company-booked haulier)', direction: 'IMPORT', responsible: 'Selat Bestari (company-booked haulier)',
    paidBy: 'Company, with supervisor approval', procedure: 'SOP-IMP-09', createsCharges: true },
  late_docs: { label: 'Missed cut-off: late export documents', direction: 'EXPORT', responsible: 'Exporter', paidBy: 'Exporter', procedure: 'SOP-EXP-01', createsCharges: true },
  vgm_missing: { label: 'Missed cut-off: VGM not provided', direction: 'EXPORT', responsible: 'Exporter', paidBy: 'Exporter', procedure: 'SOP-EXP-01', createsCharges: true },
  k2_query: { label: 'Customs query on the K2 export declaration', direction: 'EXPORT', responsible: 'Exporter', paidBy: 'Exporter', procedure: 'SOP-EXP-02', createsCharges: true },
  export_permit: { label: 'Export licence or certificate pending', direction: 'EXPORT', responsible: 'Exporter', paidBy: 'Exporter', procedure: 'SOP-EXP-02', createsCharges: true },
  rolled: { label: 'Cargo rolled by the carrier', direction: 'EXPORT', responsible: 'Carrier', paidBy: 'Claim from the carrier', procedure: 'SOP-EXP-03', createsCharges: true },
  empty_shortage: { label: 'Empty container shortage', direction: 'EXPORT', responsible: 'Carrier', paidBy: 'Claim from the carrier', procedure: 'SOP-EXP-03', createsCharges: true },
}

export const isCause = (value: string | null | undefined): value is Cause => Boolean(value && value in CAUSES)

/** Tracker remarks that name a cause, in English, Malay and shorthand. Vague remarks ("pls chase", "on hold") name none. */
export const REMARK_CAUSES: [RegExp, Cause][] = [
  [/valuation|value low|minta dokumen bayar|proof of payment|tt slip/i, 'valuation_query'],
  [/\bhs\b|classification|k1 query|tariff code/i, 'hs_query'],
  [/\bCE\b|exam|periksa/i, 'customs_exam'],
  [/oga|permit|lesen import|approval pending|sirim|mcmc|halal/i, 'import_permit'],
  [/duty|sst|cukai/i, 'duty_unpaid'],
  [/d\/o belum|\bd\/?o hold|frt origin|freight unpaid|origin charges/i, 'do_hold_freight'],
  [/mismatch|amend bl|bl vs inv/i, 'doc_mismatch'],
  [/congest|sesak|yard full|yard penuh/i, 'congestion'],
  [/warehouse|gudang|consignee not ready/i, 'consignee_not_ready'],
  [/no trailer|haulier|lori/i, 'haulier_shortage'],
  [/lesen eksport|export licen|export permit|mpob|mtib|dvs|health cert/i, 'export_permit'],
  [/vgm/i, 'vgm_missing'],
  [/k2/i, 'k2_query'],
  // A late-documents remark often also says "next vsl": the late documents are the cause, so they are matched first.
  [/late doc|cut-?off|si late/i, 'late_docs'],
  [/rolled|next vsl/i, 'rolled'],
  [/no empty|empty short/i, 'empty_shortage'],
]

export function causeOfRemark(remark: string, direction: 'IMPORT' | 'EXPORT'): Cause | null {
  const hit = REMARK_CAUSES.find(([re, cause]) => re.test(remark) && (CAUSES[cause].direction === 'BOTH' || CAUSES[cause].direction === direction))
  return hit?.[1] ?? null
}
