<script setup lang="ts">
interface Stats { responseMinutes: { toDraft: number | null, toDecision: number | null, toSent: number | null, replies: number },
  byStatus: { status: string, n: number }[], decisions: { action: string, n: number }[], writers: { written_by: string, n: number }[],
  commonCausesInQuestions: { cause: string, label: string, n: number }[], commonCausesInJobs: { cause: string, label: string, n: number }[],
  aiCalls: { purpose: string, model: string, prompt_version: string, calls: number, valid: number, input_tokens: number, output_tokens: number, cost_usd: number }[] }
const s = ref<Stats | null>(null)
const decisions = ref<{ id: number, ticket_id: number, action: string, changed: number, reason: string | null, at: string, user_name: string, role: string, job_no: string | null }[]>([])
onMounted(async () => {
  const [a, b] = await Promise.all([api<Stats>('/api/supervisor/stats'), api<{ decisions: typeof decisions.value }>('/api/supervisor/approvals')])
  s.value = a.data
  decisions.value = b.data?.decisions ?? []
})
const fmt = (n: number | null) => (n === null ? '–' : `${n} min`)
</script>

<template>
  <section class="card">
    <h1>Supervisor view</h1>
    <div v-if="s" class="figures">
      <div><span class="label">Message to draft (median)</span><span class="big">{{ fmt(s.responseMinutes.toDraft) }}</span></div>
      <div><span class="label">Draft to decision (median)</span><span class="big">{{ fmt(s.responseMinutes.toDecision) }}</span></div>
      <div><span class="label">Message to reply sent (median)</span><span class="big">{{ fmt(s.responseMinutes.toSent) }}</span></div>
      <div><span class="label">Replies sent</span><span class="big">{{ s.responseMinutes.replies }}</span></div>
    </div>
    <NuxtLink to="/tickets?status=overdue">Overdue drafts</NuxtLink>
  </section>
  <div v-if="s" class="two">
    <section class="card">
      <h2>Tickets</h2>
      <ul class="plain small"><li v-for="x in s.byStatus" :key="x.status">{{ x.status.replace('_', ' ') }}: {{ x.n }}</li></ul>
      <h3>Drafts</h3><ul class="plain small"><li v-for="x in s.writers" :key="x.written_by">{{ x.written_by === 'ai' ? 'AI (checked)' : 'rule-based' }}: {{ x.n }}</li></ul>
      <h3>Decisions</h3><ul class="plain small"><li v-for="x in s.decisions" :key="x.action">{{ x.action.replace('_', ' ') }}: {{ x.n }}</li></ul>
    </section>
    <section class="card">
      <h2>Most common causes</h2>
      <h3>In customer questions</h3>
      <ul class="plain small"><li v-for="c in s.commonCausesInQuestions" :key="c.cause">{{ c.label }}: {{ c.n }}</li><li v-if="!s.commonCausesInQuestions.length" class="muted">No questions yet.</li></ul>
      <h3>Across all jobs</h3>
      <ul class="plain small"><li v-for="c in s.commonCausesInJobs" :key="c.cause">{{ c.label }}: {{ c.n }} job(s)</li></ul>
    </section>
  </div>
  <section v-if="s" class="card">
    <h2>AI calls (traced by prompt version)</h2>
    <table class="small">
      <thead><tr><th>Purpose</th><th>Model</th><th>Prompt</th><th class="num">Calls</th><th class="num">Valid</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">USD</th></tr></thead>
      <tbody>
        <tr v-for="c in s.aiCalls" :key="c.purpose + c.model + c.prompt_version">
          <td>{{ c.purpose }}</td><td>{{ c.model }}</td><td>{{ c.prompt_version }}</td>
          <td class="num">{{ c.calls }}</td><td class="num">{{ c.valid }}</td><td class="num">{{ c.input_tokens }}</td><td class="num">{{ c.output_tokens }}</td><td class="num">{{ c.cost_usd }}</td>
        </tr>
      </tbody>
    </table>
  </section>
  <section class="card">
    <h2>Who approved what</h2>
    <table class="small">
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Ticket</th><th>Job</th><th>Note</th></tr></thead>
      <tbody>
        <tr v-for="d in decisions" :key="d.id">
          <td>{{ new Date(d.at).toLocaleString('en-MY') }}</td><td>{{ d.user_name }} ({{ d.role }})</td>
          <td>{{ d.action.replace('_', ' ') }}{{ d.changed ? ' (edited)' : '' }}</td><td><NuxtLink :to="`/tickets/${d.ticket_id}`">#{{ d.ticket_id }}</NuxtLink></td><td>{{ d.job_no ?? '–' }}</td><td>{{ d.reason ?? '' }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
