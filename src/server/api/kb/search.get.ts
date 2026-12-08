import { searchSchema } from '../../../shared/schemas.ts'
import { keywordSearch, search } from '../../kb/search.ts'
import { masker } from '../../services/runtime.ts'
import { settings } from '../../settings.ts'

// Knowledge search for staff, with the plain keyword result beside it for comparison.
export default defineEventHandler(async (event) => {
  await requireRole(event, ['ops', 'supervisor', 'admin'])
  const { q, kind = 'all' } = queryValid(event, searchSchema)
  const kinds = kind === 'all' ? ['procedure', 'case'] as const : [kind] as const
  const query = (await masker()).mask(q).text
  const hybrid = await search(useDb(), query, { kinds: [...kinds], limit: 8, settings: settings() })
  const keyword = keywordSearch(useDb(), query, [...kinds], 8)
  return { query, hybrid, keyword }
})
