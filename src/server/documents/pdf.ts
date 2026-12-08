import { readFileSync } from 'node:fs'

// PDF reading with pdf.js: the text layer for text PDFs, and page images for scanned PDFs (OCR).

export interface PageText { page: number, text: string }

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjs: PdfJs | null = null
const loadPdfJs = async () => (pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs'))

/** Refuses anything that is not a PDF, and very large files, before pdf.js sees it. */
export function readPdfBytes(path: string, maxBytes = 20 * 1024 * 1024): Uint8Array {
  const bytes = readFileSync(path)
  if (bytes.length > maxBytes) throw new Error('file too large')
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('not a PDF')
  return new Uint8Array(bytes)
}

async function open(bytes: Uint8Array) {
  const lib = await loadPdfJs()
  // No scripts, no fonts from the network, no eval: the PDF is untrusted input.
  const task = lib.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 } as Parameters<typeof lib.getDocument>[0])
  return { task, doc: await task.promise }
}

/** The text of each page, rebuilt line by line from the positions of the text items. */
export async function pdfText(bytes: Uint8Array): Promise<PageText[]> {
  const { task, doc } = await open(bytes)
  const pages: PageText[] = []
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      const items = (content.items as { str: string, transform: number[] }[])
        .filter(i => typeof i.str === 'string' && i.str.trim() !== '')
        .map(i => ({ text: i.str, x: i.transform[4]!, y: i.transform[5]! }))
      const lines: { y: number, parts: { x: number, text: string }[] }[] = []
      for (const item of items.sort((a, b) => b.y - a.y || a.x - b.x)) {
        const line = lines.find(l => Math.abs(l.y - item.y) < 3)
        if (line) line.parts.push(item)
        else lines.push({ y: item.y, parts: [item] })
      }
      const text = lines.map(l => l.parts.sort((a, b) => a.x - b.x).map(p => p.text).join('  ')).join('\n')
      pages.push({ page: n, text })
      page.cleanup()
    }
  }
  finally {
    await task.destroy()
  }
  return pages
}

/** Each page rendered to a PNG, for OCR and for the redacted preview. */
export async function pdfImages(bytes: Uint8Array, scale = 2): Promise<Buffer[]> {
  const { createCanvas } = await import('@napi-rs/canvas')
  const { task, doc } = await open(bytes)
  const images: Buffer[] = []
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      const viewport = page.getViewport({ scale })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const context = canvas.getContext('2d')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvas: canvas as never, canvasContext: context as never, viewport }).promise
      images.push(canvas.toBuffer('image/png'))
      page.cleanup()
    }
  }
  finally {
    await task.destroy()
  }
  return images
}
