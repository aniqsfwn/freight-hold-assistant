import { audit } from '../../db/audit.ts'
import { lookupSchema } from '../../../shared/schemas.ts'
import { analyseJob, findJob } from '../../evidence/analyse.ts'
import { reveal } from '../../privacy/mask.ts'
import { screenVault } from '../../services/runtime.ts'
import { settings } from '../../settings.ts'

// Shipment retrieval for staff: a job, B/L or container number -> cause, timeline, evidence, D&D and mismatches.
export default defineEventHandler(async (event) => {
  const user = await requireRole(event, ['ops', 'supervisor'])
  const { reference } = queryValid(event, lookupSchema)
  const db = useDb()
  const jobNo = findJob(db, reference)
  if (!jobNo) throw createError({ statusCode: 404, statusMessage: 'No job, B/L or container with that number.' })
  const s = settings()
  const analysis = analyseJob(db, jobNo, { exportDir: s.exportDir, today: s.today })!
  const party = analysis.customerId ? db.prepare('SELECT name_token FROM parties WHERE id = ?').get(analysis.customerId) as { name_token: string } | undefined : undefined
  audit(db, { actorId: user.id, action: 'shipment_viewed', entity: 'job', entityId: jobNo, requestId: requestIdOf(event) })
  const v = screenVault()
  // Timeline summaries are stored masked; signed-in staff see the real names again.
  const timeline = analysis.timeline.map(e => ({ ...e, summary: reveal(e.summary, v) }))
  return toPlain({ analysis: { ...analysis, timeline }, customer: party ? v.reveal(party.name_token) : null })
})
