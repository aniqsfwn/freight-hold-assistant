import { describe, expect, it } from '../src/test-kit.ts'
import { Masker, reveal, type Party } from '../src/server/privacy/mask.ts'
import { MemoryVault } from '../src/server/privacy/vault.ts'

// Made-up people and companies only: no project data in the repository.
const PARTY: Party = { id: 'P9001', name: 'Contoh Niaga Enterprise', type: 'LOCAL', country: 'MY', address: 'Lot 7, Jalan Contoh 3, 40000 Shah Alam, Selangor',
  regNo: '', nric: '900101-14-5678', contact: 'Siti Aminah binti Yusof', phone: '+60 12-555 0101', email: 'siti@contohniaga.example' }

const masker = () => new Masker(new MemoryVault(), [PARTY])
const masked = (text: string) => masker().mask(text).text

describe('privacy gateway: free text', () => {
  it('replaces every known value of a party with its token', () => {
    const out = masked('Contoh Niaga Enterprise (Siti Aminah binti Yusof, 012-555 0101, siti@contohniaga.example) at Lot 7, Jalan Contoh 3, 40000 Shah Alam, Selangor')
    expect(out).toContain('[CUSTOMER_P9001]')
    expect(out).toContain('[CONTACT_P9001]')
    expect(out).toContain('[PHONE_P9001]')
    expect(out).toContain('[EMAIL_P9001]')
    expect(out).toContain('[ADDRESS_P9001]')
    for (const raw of ['Contoh', 'Aminah', '555', 'siti@', 'Jalan']) expect(out).not.toContain(raw)
  })

  it('never keeps an identity card number, with or without dashes', () => {
    expect(masked('IC 900101-14-5678 or 900101145678')).toBe('IC [IC] or [IC]')
  })

  it('masks unknown people from greetings, titles, sign-offs, labels and contact verbs', () => {
    const out = masked('Dear Encik Ahmad bin Ali,\nHi Mei Ling, pls call Rajendran.\nDriver: Tan Ah Kow\nSigned for the Carrier (Some Line): Wong Kar Wai\n\nRegards,\nNurul Huda\nOperations Executive')
    for (const raw of ['Ahmad', 'Mei Ling', 'Rajendran', 'Tan Ah Kow', 'Wong Kar Wai', 'Nurul Huda']) expect(out).not.toContain(raw)
    expect(out).toMatch(/^Dear /)
    expect(out).toContain('Operations Executive')
  })

  it('masks names in mail headers everywhere in the message', () => {
    const out = masked('From: "Lee Chong Wei" <lcw@forwarder.example>\nSubject: hello\n\nok noted\n\nBest regards,\nLee Chong Wei')
    expect(out).not.toContain('Lee Chong Wei')
    expect(out).not.toContain('lcw@')
  })

  it('keeps business identifiers, amounts, dates and HS codes', () => {
    const text = 'Job IM260001, B/L PLCN26188348, container KMRU1436089 / KMRU 143608 9, K1/26/PKL/5296466, HS 03048900, RM 4,455.00 on 19/11/2026, please call Customs'
    expect(masked(text)).toBe(text)
  })

  it('masks phone numbers in local and international form, and vehicle plates', () => {
    const out = masked('HP 019-555 2233, office +60 3-5555 1234, lorry no: WXQ 7481')
    expect(out).not.toMatch(/555|WXQ/)
  })

  it('masks OCR-damaged names and phone numbers in scanned text', () => {
    const m = masker()
    m.addPeople('PERSON', ['Ingrid Halvorsen', 'Rahman Haulage'])
    const out = m.maskOcr('Contact ngrid Halvorsen 46 555 012 3456 Tel 6O12-555 0101 HS 85395000 RM 4,806.71 Rahman Haulage').text
    for (const raw of ['Halvorsen', '012 3456', 'Rahman']) expect(out).not.toContain(raw)
    expect(out).toContain('85395000')
    expect(out).toContain('4,806.71')
  })

  it('lets staff see the real value again through the vault, never the model', () => {
    const vault = new MemoryVault()
    const m = new Masker(vault, [PARTY])
    const out = m.mask('Contact Siti Aminah binti Yusof').text
    expect(reveal(out, vault)).toBe('Contact Siti Aminah binti Yusof')
  })
})
