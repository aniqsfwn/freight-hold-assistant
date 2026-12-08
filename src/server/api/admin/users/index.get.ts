import { listUsers } from '../../../services/accounts.ts'

export default defineEventHandler(async (event) => {
  await requireRole(event, ['admin'])
  return { users: listUsers(useDb()) }
})
