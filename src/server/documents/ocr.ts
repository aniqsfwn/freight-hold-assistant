import { mkdirSync } from 'node:fs'
import type { Worker } from 'tesseract.js'

// Local OCR with tesseract.js (English and Malay). Page images never leave this computer.

export interface OcrWord { text: string, confidence: number, box: { x0: number, y0: number, x1: number, y1: number } }
export interface OcrPage { text: string, confidence: number, rotation: number, method: string, words: OcrWord[], width: number, height: number, png: Buffer }

let worker: Promise<Worker> | null = null

export function ocrWorker(cachePath = './.data/tessdata'): Promise<Worker> {
  if (!worker) {
    mkdirSync(cachePath, { recursive: true })
    worker = import('tesseract.js').then(({ createWorker }) => createWorker(['eng', 'msa'], 1, { cachePath, logger: () => {} }))
  }
  return worker
}

export async function closeOcr(): Promise<void> {
  if (worker) await (await worker).terminate()
  worker = null
}

async function canvasLib() {
  return import('@napi-rs/canvas')
}

export async function rotate(png: Buffer, degrees: number): Promise<Buffer> {
  const { createCanvas, loadImage } = await canvasLib()
  const image = await loadImage(png)
  const turned = degrees % 180 !== 0
  const canvas = createCanvas(turned ? image.height : image.width, turned ? image.width : image.height)
  const context = canvas.getContext('2d')
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate((degrees * Math.PI) / 180)
  context.drawImage(image, -image.width / 2, -image.height / 2)
  return canvas.toBuffer('image/png')
}

/**
 * For low-resolution, grey or stamped scans: three times larger, then a local (adaptive) threshold, so a grey
 * gradient or a stamp does not swallow the text the way one global threshold does.
 */
export async function enhance(png: Buffer, scale = 3): Promise<Buffer> {
  const { createCanvas, loadImage } = await canvasLib()
  const image = await loadImage(png)
  const w = Math.round(image.width * scale)
  const h = Math.round(image.height * scale)
  const canvas = createCanvas(w, h)
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, w, h)
  const pixels = context.getImageData(0, 0, w, h)
  const grey = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) grey[i] = 0.299 * pixels.data[i * 4]! + 0.587 * pixels.data[i * 4 + 1]! + 0.114 * pixels.data[i * 4 + 2]!
  // Integral image: the mean of any window in constant time.
  const integral = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += grey[y * w + x]!
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1]! + row
    }
  }
  const r = Math.max(8, Math.round(w / 40))
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r), y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r)
      const sum = integral[(y1 + 1) * (w + 1) + x1 + 1]! - integral[y0 * (w + 1) + x1 + 1]! - integral[(y1 + 1) * (w + 1) + x0]! + integral[y0 * (w + 1) + x0]!
      const v = grey[y * w + x]! < (sum / ((x1 - x0 + 1) * (y1 - y0 + 1))) * 0.85 ? 0 : 255
      pixels.data[(y * w + x) * 4] = pixels.data[(y * w + x) * 4 + 1] = pixels.data[(y * w + x) * 4 + 2] = v
    }
  }
  context.putImageData(pixels, 0, 0)
  return canvas.toBuffer('image/png')
}

async function recognise(png: Buffer, pageSegMode = '3') {
  const w = await ocrWorker()
  await w.setParameters({ tessedit_pageseg_mode: pageSegMode as never })
  const { data } = await w.recognize(png, {}, { blocks: true, text: true })
  const words: OcrWord[] = (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words)))
    .map(word => ({ text: word.text, confidence: word.confidence, box: word.bbox }))
  // Confident words of three or more letters: a fair measure of a readable result.
  const readable = words.filter(word => word.confidence > 60 && /^[A-Za-z]{3,}[.,:]?$/.test(word.text)).length
  return { text: data.text, confidence: data.confidence, words, readable }
}

async function sizeOf(png: Buffer) {
  const { loadImage } = await canvasLib()
  const image = await loadImage(png)
  return { width: image.width, height: image.height }
}

/** Enough confident words for a page of a shipping document; fewer means a grey, stamped or turned page. */
export const MIN_READABLE_WORDS = 12

/**
 * OCR of one page image. Tesseract's own confidence is not enough: on a grey or stamped page it may find no words at
 * all and still report high confidence. So the number of readable words decides. A poor page is tried in the other
 * three orientations, then the best orientation is enhanced (local threshold) and read again: at most five passes.
 */
export async function ocrPage(png: Buffer, minConfidence = 70): Promise<OcrPage> {
  let best: OcrPage & { readable: number } = { ...(await recognise(png)), rotation: 0, method: 'ocr', png, ...(await sizeOf(png)) }
  const good = (p: { readable: number, confidence: number }) => p.readable >= MIN_READABLE_WORDS && p.confidence >= minConfidence
  if (good(best)) return best
  let upright = png
  for (const degrees of [90, 270, 180]) {
    const turned = await rotate(png, degrees)
    const attempt = { ...(await recognise(turned)), rotation: degrees, method: 'ocr', png: turned, ...(await sizeOf(turned)) }
    if (attempt.readable > best.readable) {
      best = attempt
      upright = turned
    }
    if (good(best)) return best
  }
  const enhanced = await enhance(upright, 2)
  const attempt = { ...(await recognise(enhanced, '6')), rotation: best.rotation, method: 'ocr-enhanced', png: enhanced, ...(await sizeOf(enhanced)) }
  return attempt.readable > best.readable ? attempt : best
}
