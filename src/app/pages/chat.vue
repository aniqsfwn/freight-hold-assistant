<script setup lang="ts">
import { chatSchema } from '../../shared/schemas'

interface Citation { id: string, kind: string, document: string, section: string, page: number, link: string, quality?: string, notes?: string[], text: string }
interface Ticket { id: number, status: string, intent: string | null, job: string | null, handler: string, waitingMinutes: number | null, overdue: boolean }
interface Answer { answer: string, citations: Citation[], tickets: Ticket[], writtenBy: string, notes: string[] }
interface Turn { question: string, answer?: Answer, error?: string }
const hydrated = useHydrated()
const question = ref('')
const turns = ref<Turn[]>([])
const busy = ref(false)
const { user } = useUserSession()
const EXAMPLES = ['Who pays D&D when the haulier we booked has no trailer?', 'What documents do we need for a customs valuation query?',
  'How were empty container shortages handled before?', 'Which tickets are overdue?']
async function ask(q?: string) {
  const check = chatSchema.safeParse({ question: q ?? question.value })
  if (!check.success) return
  const turn: Turn = reactive({ question: check.data.question })
  turns.value.unshift(turn)
  question.value = ''
  busy.value = true
  const res = await api<Answer>('/api/chat', { method: 'POST', body: check.data })
  busy.value = false
  if (res.data) turn.answer = res.data
  else turn.error = res.error ?? 'No answer.'
}
const cite = (c: Citation) => (c.kind === 'procedure' ? `${c.document} §${c.section}, p${c.page}` : `${c.document} §${c.section}, p${c.page} (past case)`)
</script>

<template>
  <section class="card">
    <h1>Assistant</h1>
    <p class="small muted">
      Ask about the procedures, past cases{{ user?.role === 'admin' ? '' : ', or the tickets you may see' }}. The assistant only reads:
      it cannot approve, send or change anything. Every statement from a procedure or case is cited and links to the page.
    </p>
    <form @submit.prevent="ask()">
      <label for="q">Question</label>
      <input id="q" v-model="question" maxlength="600" required>
      <button type="submit" :disabled="busy || !hydrated">{{ busy ? 'Thinking…' : 'Ask' }}</button>
    </form>
    <p class="small">Try: <button v-for="e in EXAMPLES" :key="e" type="button" class="link small" style="margin-right: .8rem" @click="ask(e)">{{ e }}</button></p>
  </section>
  <section v-for="(t, i) in turns" :key="i" class="card">
    <p><strong>Q:</strong> {{ t.question }}</p>
    <p v-if="t.error" class="error" role="alert">{{ t.error }}</p>
    <p v-else-if="!t.answer" role="status">Thinking…</p>
    <template v-else>
      <p><strong>A:</strong> {{ t.answer.answer }}</p>
      <p v-for="n in t.answer.notes" :key="n" class="note small">{{ n }}</p>
      <ul v-if="t.answer.citations.length" class="plain small">
        <li v-for="c in t.answer.citations" :key="c.id" :class="c.kind === 'case' ? 'history' : ''">
          <span class="cite">{{ c.id }}</span> <a :href="c.link" target="_blank" rel="noopener">{{ cite(c) }}</a>: {{ c.text }}
          <span v-for="n in c.notes ?? []" :key="n" class="flag"> Warning: {{ n }}</span>
        </li>
      </ul>
      <table v-if="t.answer.tickets.length" class="small">
        <thead><tr><th>#</th><th>Status</th><th>Question</th><th>Job</th><th>Handler</th><th>Waiting</th></tr></thead>
        <tbody>
          <tr v-for="k in t.answer.tickets" :key="k.id" :class="{ flagged: k.overdue }">
            <td><NuxtLink :to="`/tickets/${k.id}`">#{{ k.id }}</NuxtLink></td>
            <td>{{ k.status.replace('_', ' ') }}</td><td>{{ k.intent?.replace('_', ' ') ?? '–' }}</td><td>{{ k.job ?? '–' }}</td><td>{{ k.handler }}</td>
            <td>{{ k.waitingMinutes === null ? '–' : `${k.waitingMinutes} min${k.overdue ? ' (overdue)' : ''}` }}</td>
          </tr>
        </tbody>
      </table>
      <p class="small muted">{{ t.answer.writtenBy === 'ai' ? 'Worded by the AI from the cited extracts and checked by code.' : 'Shown without the AI.' }}</p>
    </template>
  </section>
</template>
