<script setup lang="ts">
import { approveSchema } from '../../../shared/schemas'

interface Source { id: string, kind: string, label: string, ref: string, link?: string, at?: string }
interface Detail {
  ticket: Record<string, string | number | null> & { message: string, status: string, linked: number }
  customer: { id: string, name: string } | null
  draft: { text: string, sources: Source[], written_by: string, model: string | null, prompt_version: string | null, answer: { problems: string[], intake: Record<string, unknown> } | null } | null
  analysis: Analysis | null
  similarCases: { code: string, section: string, page: number, text: string, link: string, quality?: string, notes?: string[] }[]
  decisions: { id: number, action: string, user_name: string, user_role: string, at: string, changed: number, reason: string | null }[]
  outbox: { state: string, attempts: number, error: string | null, sent_at: string | null } | null
  reminder: { sent_at: string, recipients: number } | null
  staff: { id: number, name: string, role: string }[]
}
interface Analysis { jobNo: string, direction: string, carrierName: string, vessel: string, voyage: string | null, statusText: string, stage: string,
  primaryCause: { label: string, responsible: string, paidBy: string, start: string, end: string | null, ongoing: boolean, strength: string, procedure: string } | null,
  charges: { total: string, chargeableDays: number, split: { label: string, party: string, days: number, amount: string }[], checks: string[] },
  mismatches: { field: string, detail: string }[], missing: string[], conflicts: string[] }

const route = useRoute()
const { user } = useUserSession()
const hydrated = useHydrated()
const id = Number(route.params.id)
const d = ref<Detail | null>(null)
const error = ref('')
const message = ref('')
const text = ref('')
const rejectReason = ref('')
const reassignTo = ref<number | null>(null)
const busy = ref(false)
const idempotencyKey = ref(crypto.randomUUID())
async function load() {
  const res = await api<Detail>(`/api/tickets/${id}`)
  d.value = res.data
  error.value = res.error ?? ''
  if (res.data && !text.value) text.value = res.data.draft?.text ?? ''
}
onMounted(load)
const decidable = computed(() => d.value && ['pending_review', 'manual'].includes(d.value.ticket.status))
const changed = computed(() => d.value?.draft && text.value.trim() !== d.value.draft.text.trim())
async function act(path: string, body: unknown, done: string) {
  busy.value = true
  const res = await api(`/api/tickets/${id}/${path}`, { method: 'POST', body: body as Record<string, unknown> })
  busy.value = false
  message.value = res.error ? (Object.values(res.fields)[0] ?? res.error) : done
  if (!res.error) {
    idempotencyKey.value = crypto.randomUUID()
    await load()
  }
}
function approve() {
  const check = approveSchema.safeParse({ text: text.value, idempotencyKey: idempotencyKey.value })
  if (!check.success) {
    message.value = check.error.issues[0]!.message
    return
  }
  act('approve', check.data, changed.value ? 'Your edited reply is approved and queued for sending.' : 'The reply is approved and queued for sending.')
}
const fmt = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '')
const KIND: Record<string, string> = { evidence: 'Evidence', dd: 'D&D', procedure: 'Procedure' }
</script>

<template>
  <p v-if="error" class="error" role="alert">{{ error }}</p>
  <p v-else-if="!d" role="status">Loading…</p>
  <template v-else>
    <section class="card">
      <div class="row-between">
        <h1>Ticket #{{ id }}</h1>
        <span class="badge" :class="d.ticket.status">{{ d.ticket.status.replace('_', ' ') }}</span>
      </div>
      <p>
        <strong>{{ d.customer ? d.customer.name : 'Unlinked Telegram chat' }}</strong>
        <span class="muted small"> · chat {{ d.ticket.chat_id }} · {{ String(d.ticket.intent ?? '').replace('_', ' ') }} · received {{ fmt(String(d.ticket.created_at)) }}</span>
      </p>
      <blockquote class="note">{{ d.ticket.message }}</blockquote>
      <p v-if="!d.ticket.linked" class="warn">This chat is not linked to a customer: the reply may contain no shipment details (POL-02 1.2).</p>
      <p v-if="d.ticket.manual_reason" class="warn">Manual reply needed: {{ d.ticket.manual_reason }}</p>
      <p v-if="d.reminder" class="small muted">Review reminder emailed {{ new Date(d.reminder.sent_at).toLocaleString('en-MY') }} to {{ d.reminder.recipients }} people.</p>
    </section>

    <div class="two">
      <section class="card">
        <h2>{{ d.draft ? 'Drafted reply' : 'Reply' }}</h2>
        <p v-if="d.draft" class="small muted">
          {{ d.draft.written_by === 'ai' ? `Written by ${d.draft.model} (prompt ${d.draft.prompt_version}) and checked by code` : 'Written by code from the evidence (the AI was not used or failed a check)' }}.
          Check every fact against its source before approving.
        </p>
        <p v-for="p in d.draft?.answer?.problems ?? []" :key="p" class="flag">{{ p }}</p>
        <label for="reply">Text to send{{ changed ? ' (edited: your changes are recorded)' : '' }}</label>
        <textarea id="reply" v-model="text" :readonly="!decidable" maxlength="3000" />
        <div v-if="d.draft?.sources.length">
          <h3>Sources</h3>
          <ul class="plain small">
            <li v-for="s in d.draft.sources" :key="s.id">
              <span class="cite">{{ s.id }}</span> {{ KIND[s.kind] }}: {{ s.label }}
              <a v-if="s.link" :href="s.link" target="_blank" rel="noopener">open at page</a>
              <span v-else class="ref"> · {{ s.ref }}{{ s.at ? ` · ${fmt(s.at)}` : '' }}</span>
            </li>
          </ul>
        </div>
        <div v-if="decidable" class="actions">
          <button type="button" :disabled="busy || !hydrated || user?.role === 'admin'" @click="approve">{{ d.draft ? (changed ? 'Approve with my edits' : 'Approve and send') : 'Send this reply' }}</button>
        </div>
        <div v-if="decidable">
          <label for="reason">Reject the draft (reason)</label>
          <input id="reason" v-model="rejectReason" maxlength="500">
          <button type="button" class="secondary" :disabled="busy || !hydrated" @click="act('reject', { reason: rejectReason }, 'The draft is rejected.')">Reject</button>
        </div>
        <p v-if="message" role="status" class="ok">{{ message }}</p>
        <p v-if="d.outbox" class="small">
          Sending: <strong>{{ d.outbox.state }}</strong>{{ d.outbox.sent_at ? ` at ${new Date(d.outbox.sent_at).toLocaleString('en-MY')}` : '' }}
          <span v-if="d.outbox.error" class="error"> {{ d.outbox.error }}</span>
          <button v-if="d.outbox.state === 'failed' && user?.role === 'supervisor'" type="button" class="secondary" @click="act('retry', {}, 'Queued again.')">Retry sending</button>
        </p>
        <button v-if="['sent', 'rejected'].includes(d.ticket.status)" type="button" class="secondary" @click="act('close', {}, 'Ticket closed.')">Close ticket</button>
        <div v-if="user?.role === 'supervisor' && d.staff.length">
          <label for="assign">Reassign to</label>
          <select id="assign" v-model="reassignTo"><option :value="null">Choose…</option><option v-for="s in d.staff" :key="s.id" :value="s.id">{{ s.name }} ({{ s.role }})</option></select>
          <button type="button" class="secondary" :disabled="!reassignTo" @click="act('reassign', { userId: reassignTo }, 'Reassigned.')">Reassign</button>
        </div>
        <h3>History</h3>
        <ul class="plain small">
          <li v-for="x in d.decisions" :key="x.id">{{ new Date(x.at).toLocaleString('en-MY') }}: {{ x.user_name }} ({{ x.user_role }}) {{ x.action.replace('_', ' ') }}{{ x.changed ? ' (text changed)' : '' }}{{ x.reason ? `: ${x.reason}` : '' }}</li>
          <li v-if="!d.decisions.length" class="muted">No decision yet.</li>
        </ul>
      </section>

      <section class="card">
        <h2>Shipment evidence</h2>
        <template v-if="d.analysis">
          <p>
            <strong>{{ d.analysis.jobNo }}</strong> · {{ d.analysis.direction.toLowerCase() }} · {{ d.analysis.carrierName }} {{ d.analysis.vessel }} {{ d.analysis.voyage ?? '' }}<br>
            <span class="muted">{{ d.analysis.statusText }}. {{ d.analysis.stage }}</span>
          </p>
          <div v-if="d.analysis.primaryCause" class="theme">
            <strong>{{ d.analysis.primaryCause.label }}</strong> <span class="badge" :class="d.analysis.primaryCause.strength">{{ d.analysis.primaryCause.strength }}</span><br>
            <span class="small">From {{ fmt(d.analysis.primaryCause.start) }} {{ d.analysis.primaryCause.ongoing ? '(still on)' : `to ${fmt(d.analysis.primaryCause.end)}` }} ·
              responsible: {{ d.analysis.primaryCause.responsible }} · pays: {{ d.analysis.primaryCause.paidBy }} · {{ d.analysis.primaryCause.procedure }}</span>
          </div>
          <div v-if="d.analysis.charges.chargeableDays">
            <h3>D&amp;D (calculated by code)</h3>
            <p class="small">RM {{ d.analysis.charges.total }} for {{ d.analysis.charges.chargeableDays }} container-day(s) over free time.</p>
            <ul class="plain small"><li v-for="s in d.analysis.charges.split" :key="s.label">{{ s.days }} day(s), RM {{ s.amount }}: {{ s.label }} ({{ s.party }})</li></ul>
          </div>
          <p v-for="m in d.analysis.mismatches" :key="m.detail" class="flag">Mismatch ({{ m.field }}): {{ m.detail }}</p>
          <p v-for="m in [...d.analysis.missing, ...d.analysis.conflicts, ...d.analysis.charges.checks]" :key="m" class="note small">{{ m }}</p>
          <NuxtLink :to="`/lookup?ref=${d.analysis.jobNo}`">Full timeline and evidence</NuxtLink>
        </template>
        <p v-else class="muted">No shipment linked to this ticket.</p>
        <template v-if="d.similarCases.length">
          <h2>How similar cases were handled</h2>
          <p class="small muted">History only: never a rule and never evidence for this shipment. Where a case and a procedure disagree, the procedure applies.</p>
          <div v-for="c in d.similarCases" :key="`${c.code}${c.section}`" class="history small">
            <a :href="c.link" target="_blank" rel="noopener">{{ c.code }} §{{ c.section }} p{{ c.page }}</a>: {{ c.text }}
            <p v-for="n in c.notes ?? []" :key="n" class="flag">Warning: {{ n }}{{ n === 'incomplete record' ? '' : ' — do not repeat this' }}</p>
          </div>
        </template>
      </section>
    </div>
  </template>
</template>
