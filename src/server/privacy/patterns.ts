// Patterns for personal data in free text: English, Malay and a mix of both.
// Business identifiers (job, B/L, container, K1/K2, permit and invoice numbers, HS codes) must never match.

/** Malaysian identity card number, with or without dashes, and any other bare 12-digit identity number. */
export const IC_NUMBER = /(?<![\w/-])\d{6}[- ]?\d{2}[- ]?\d{4}(?![\w/-])/g
export const PASSPORT = /\b(?:passport|pasport)(?:\s*(?:no\.?|number|nombor))?\s*[:#]?\s*[A-Z]{1,2}\d{6,9}\b/gi
export const EMAIL = /[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g
/** Phone numbers: +60 / 0 prefixed Malaysian numbers and other +country numbers. */
export const PHONE = /(?<![\w/.-])(?:\+\d{1,3}[ -]?\(?\d{1,4}\)?(?:[ -]?\d{2,4}){2,4}|0\d{1,2}[ -]?\d{3,4}[ -]?\d{3,4})(?![\w/.-])/g
export const BANK_ACCOUNT = /\b(?:account|akaun|acc|a\/c)(?:\s*(?:no\.?|number|nombor))?\s*[:#]?\s*\d[\d -]{7,18}\d\b/gi
export const CARD = /(?<!\d)(?:\d{4}[ -]){3}\d{4}(?!\d)/g

const WORD = String.raw`[A-Z][a-zA-Z'’-]+`
const NAME_TAIL = String.raw`(?:[ \t]+(?:${WORD}|[A-Z]\.))`
const TITLE = String.raw`(?:Mr|Mrs|Ms|Miss|Mdm|Madam|Dr|Encik|En|Puan|Pn|Cik|Tuan|Dato'|Dato|Datuk|Datin|Tan Sri|Haji|Hajah|Hj|Ir|Prof)`

/** Malay and Indian name links: "Ahmad bin Ali", "Siti binti Omar", "Kumar a/l Rajan". */
export const LINKED_NAME = new RegExp(String.raw`\b(?!(?:Dear|Hi|Hello|Hai|Helo|Salam|Kepada|To|Attn|From)\b)(?:${WORD}[ \t]+){1,3}(?:bin|binti|bte|bt|b\.|a\/l|a\/p|A\/L|A\/P|s\/o|d\/o)[ \t]+${WORD}${NAME_TAIL}{0,2}`, 'g')
export const TITLED_NAME = new RegExp(String.raw`\b${TITLE}\.?[ \t]+${WORD}${NAME_TAIL}{0,3}`, 'g')
/** "Dear Farah,", "Hi Mr Tan", "Hai Encik Ali", "Salam Puan Noor". The greeting word stays. */
export const GREETING_NAME = new RegExp(String.raw`(?<=\b(?:Dear|Hi|Hello|Hai|Helo|Salam|Assalamualaikum|Attn|Attention|Kepada|To)[:,]?[ \t]+)(?!(?:Sir|Madam|Team|All|Customer|Customers|Tuan\/Puan|Sir\/Madam|Ops|Operations|Customs|Finance)\b)(?:${TITLE}\.?[ \t]+)?${WORD}${NAME_TAIL}{0,3}`, 'g')
/** A labelled name: "Name: ...", "Nama: ...", "PIC: ...", "Contact person: ...", "Received by: ...". */
export const LABELLED_NAME = new RegExp(String.raw`(?<=\b(?:Name|Nama|PIC|Contact person|Contact|Received by|Diterima oleh|Signed(?: for [^:\n]{1,60}| by)?|Signature|Tandatangan|Prepared by|Disediakan oleh|Driver|Pemandu|Requested by|Approved by|Officer|Pegawai)[ \t]*[:\-][ \t]*)(?:${TITLE}\.?[ \t]+)?${WORD}${NAME_TAIL}{0,4}`, 'gi')
/** The line after a sign-off is usually the writer's name. */
export const SIGN_OFF = /^(?:best regards|kind regards|warm regards|regards|rgds|thanks(?: and regards)?|thank you|terima kasih|sekian(?:,? terima kasih)?|yang benar|sincerely|cheers|salam hormat)[,.!]?\s*$/i
export const NAME_LINE = new RegExp(String.raw`^(?:${TITLE}\.?[ \t]+)?${WORD}(?:[ \t]+(?:${WORD}|bin|binti|bt|a\/l|a\/p|[A-Z]\.)){0,4}$`)

/** Words that look like names after a sign-off but are not people. */
export const NOT_A_NAME = /\b(?:Sdn|Bhd|Berhad|Logistics|Line|Shipping|Marine|Container|Customs|Kastam|Team|Department|Jabatan|Operations|Ops|Desk|Unit|Port|Terminal|Westports|Northport|Selat|Bestari|Enterprise|Trading|Industries|Manufacturing|Pte|Ltd|Co|Inc|GmbH|Supervisor|Executive|Manager|Officer|Admin|Customer|Service|Documentation|Finance|Sales|Import|Export|Bank|Agent|Haulage|Transport)\b/


/** Display names in mail headers: From: "Name" <addr>, To: Name <addr>. */
export const HEADER_NAME = /^(?:From|To|Cc|Bcc|Reply-To|Sender):[ \t]*(.+)$/gim
export const DISPLAY_NAME = /"?([^"<>,@]+?)"?[ \t]*<[^>]+>/g

/** Vehicle registration numbers, after a label: a plate identifies the driver. */
export const VEHICLE = /(?<=\b(?:Vehicle|Lorry|Truck|Prime mover|Kenderaan|Lori)(?: no\.?| reg(?:istration)?\.?)?[ \t]*[:#-][ \t]*)[A-Z]{1,3}[ -]?\d{1,4}[ -]?[A-Z]{0,2}\b/gi
/** "pls call Aminah", "hubungi Encik Ali", "ask for Mei Ling": a name after a contact verb. */
export const CALL_NAME = /(?<=\b(?:call|contact|hubungi|telefon|whatsapp|ask for|cari)[ \t]+)(?!(?:us|me|him|her|them|the|our|your|back|again|customs|carrier|terminal|depot|agent)\b)[A-Z][a-zA-Z'’-]+(?:[ \t]+[A-Z][a-zA-Z'’-]+){0,2}/g

/** A number after a phone label, however OCR spaced or punctuated it. */
export const LABELLED_PHONE = /(?<=\b(?:Tel|Tel\.|Phone|HP|H\/P|Mobile|Fax|Telefon|No\. tel)[ \t]*[:.]?[ \t]*)\+?[\d(][\d \t()+.-]{6,}\d/gi
/** Plain company or office names in mail headers: never treated as a person. */
export const COMPANY_WORDS = /\b(?:Sdn|Bhd|Berhad|Ltd|Pte|Inc|GmbH|LLC|Line|Shipping|Marine|Logistics|Customs|Kastam|SMK|Notification|Team|Department|Jabatan|Terminal|Depot|Agency)\b/i
