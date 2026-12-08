import { ROLES } from '../../../shared/schemas.ts'

export default defineEventHandler(async event => ({ user: await requireRole(event, ROLES) }))
