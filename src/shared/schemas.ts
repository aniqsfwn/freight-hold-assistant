import { z } from 'zod'

// One schema per input, used by the page before sending and by the server on arrival.
export const ROLES = ['ops', 'supervisor', 'admin'] as const
export type Role = typeof ROLES[number]
export const ROLE_NAMES: Record<Role, string> = { ops: 'Operations executive', supervisor: 'Supervisor', admin: 'Administrator' }
export const PASSWORD_MIN = 12

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter your email address.').max(200),
  password: z.string().min(1, 'Enter your password.').max(200),
})

export const newUserSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter an email address.').max(200),
  name: z.string().trim().min(2, 'Enter a name.').max(120),
  role: z.enum(ROLES),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(200),
})

export const updateUserSchema = z.object({
  active: z.boolean().optional(),
  role: z.enum(ROLES).optional(),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(200).optional(),
})

export const approveSchema = z.object({
  // The text that goes to the customer; when it differs from the draft, the change is recorded.
  text: z.string().trim().min(5, 'The reply is too short.').max(3000, 'Keep the reply under 3000 characters.'),
  idempotencyKey: z.string().uuid(),
})
export const rejectSchema = z.object({
  reason: z.string().trim().min(5, 'Say why the draft is rejected (at least 5 characters).').max(500),
})
export const reassignSchema = z.object({ userId: z.number().int().positive() })

export const linkChatSchema = z.object({
  chatId: z.string().trim().regex(/^-?\d{1,20}$/, 'A Telegram chat id is a number.'),
  partyId: z.string().trim().regex(/^P\d{4}$/, 'Choose a customer.'),
})

export const lookupSchema = z.object({ reference: z.string().trim().min(6).max(40) })
export const searchSchema = z.object({ q: z.string().trim().min(3).max(300), kind: z.enum(['all', 'procedure', 'case']).optional() })
export const chatSchema = z.object({ question: z.string().trim().min(3, 'Ask a question.').max(600, 'Keep the question under 600 characters.') })

export const procedureUploadSchema = z.object({
  code: z.string().trim().regex(/^[A-Z]{3}(-[A-Z]{3})?-\d{2}$/, 'Use a document code such as SOP-IMP-04.'),
  version: z.coerce.number().int().min(1).max(99),
  title: z.string().trim().min(5).max(120),
  effective: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date as YYYY-MM-DD.'),
})

export type NewUser = z.infer<typeof newUserSchema>
