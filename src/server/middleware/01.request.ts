import { randomUUID } from 'node:crypto'

// Every request gets an id, carried in the response header and in its one JSON log line.
export default defineEventHandler((event) => {
  const incoming = getRequestHeader(event, 'x-request-id') ?? ''
  const requestId = /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID()
  event.context.requestId = requestId
  setResponseHeader(event, 'X-Request-Id', requestId)
  const started = performance.now()
  const path = getRequestURL(event).pathname
  event.node.res.once('finish', () => {
    if (path.startsWith('/_nuxt/') || path.startsWith('/__nuxt')) return
    log({ level: event.node.res.statusCode >= 500 ? 'error' : 'info', requestId, method: event.method, path,
      status: event.node.res.statusCode, ms: Math.round(performance.now() - started), userId: event.context.userId ?? null })
  })
})
