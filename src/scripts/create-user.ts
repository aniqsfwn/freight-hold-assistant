// Creates a staff account from the command line (for the first administrator, or when no administrator can sign in).
// Usage: npm run create-user -- <email> <ops|supervisor|admin> "<Full name>"   (the password is read from STAFF_PASSWORD)
import { openDb } from '../server/db/db.ts'
import { createUser } from '../server/services/accounts.ts'
import { newUserSchema } from '../shared/schemas.ts'
import { settings } from '../server/settings.ts'

const [email, role, name] = process.argv.slice(2)
const parsed = newUserSchema.safeParse({ email, role, name, password: process.env.STAFF_PASSWORD ?? '' })
if (!parsed.success) {
  console.error(`Usage: STAFF_PASSWORD=... npm run create-user -- <email> <ops|supervisor|admin> "<Full name>"\n${parsed.error.issues.map(i => i.message).join('\n')}`)
  process.exit(1)
}
const db = openDb(settings().dbPath)
try {
  const user = await createUser(db, null, parsed.data)
  console.log(`Created ${user.role} account ${user.email} (id ${user.id}).`)
}
catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}
finally {
  db.close()
}
