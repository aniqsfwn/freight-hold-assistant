import { writeFileSync } from 'node:fs'
import type { Masker } from '../privacy/mask.ts'
import { classifyPage } from './fields.ts'
import type { OcrPage } from './ocr.ts'

// The image side of the privacy gateway: the only picture of a scanned page the system ever shows is this one.
// ID card copies are blacked out completely; personal words, signatures and handwriting get black boxes.

const LOW_CONFIDENCE = 40

export async function redactPage(ocr: OcrPage, masker: Masker, outPath: string): Promise<void> {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas')
  const image = await loadImage(ocr.png)
  const scale = Math.min(1, 1000 / image.width)
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#000000'
  if (classifyPage(ocr.text) === 'id_card') {
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#ffffff'
    context.font = '28px sans-serif'
    context.fillText('ID card copy: redacted', 40, 60)
    writeFileSync(outPath, canvas.toBuffer('image/png'))
    return
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const personal = new Set(masker.maskOcr(ocr.text).found.flatMap(v => v.toLowerCase().split(/[^a-z0-9@.+-]+/)).filter(w => w.length >= 2))
  const box = (b: OcrPage['words'][number]['box'], pad = 3) => context.fillRect(b.x0 * scale - pad, b.y0 * scale - pad, (b.x1 - b.x0) * scale + 2 * pad, (b.y1 - b.y0) * scale + 2 * pad)
  for (const word of ocr.words) {
    const clean = word.text.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    if (personal.has(clean) || word.confidence < LOW_CONFIDENCE) box(word.box)
  }
  // A signature is a drawing, not text: cover the rest of the line after the label and the space below it.
  for (const label of ocr.words.filter(w => /^(sign(ed|ature)|tandatangan)/i.test(w.text))) {
    const h = label.box.y1 - label.box.y0
    context.fillRect(label.box.x1 * scale, (label.box.y0 - h) * scale, canvas.width - label.box.x1 * scale, h * 4 * scale)
  }
  writeFileSync(outPath, canvas.toBuffer('image/png'))
}
