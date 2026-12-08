<script setup lang="ts">
interface Row { id: number, status: string, intent: string | null, job_no: string | null, linked: number, manual_reason: string | null, created_at: string,
  draft_ready_at: string | null, assignee: string | null, written_by: string | null, overdue: boolean }
const route = useRoute()
const { user } = useUserSession()
const status = ref(String(route.query.status ?? 'all'))
const rows = ref<Row[] | null>(null)
const error = ref('')
const STATUSES = [['all', 'All open and recent'], ['pending_review', 'Pending review'], ['manual', 'Manual reply needed'], ['overdue', 'Overdue (over the review time)'],
  ['approved', 'Approved, sending'], ['sent', 'Sent'], ['rejected', 'Rejected'], ['closed', 'Closed']]
const LABEL: Record<string, string> = { new: 'New', pending_review: 'Pending review', manual: 'Manual reply needed', approved: 'Approved', sent: 'Sent', rejected: 'Rejected', closed: 'Closed' }
async function load() {
  const { data, error: e } = await api<{ tickets: Row[] }>(`/api/tickets?status=${status.value}`)
  rows.value = data?.tickets ?? []
  error.value = e ?? ''
}
watch(status, load)
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  load()
  timer = setInterval(load, 15_000)
})
onBeforeUnmount(() => clearInterval(timer))
const when = (iso: string) => new Date(iso).toLocaleString('en-MY', { dateStyle: 'short', timeStyle: 'short' })
</script>

<template>
  <section class="card">
    <div class="row-between">
      <h1>Customer tickets</h1>
      <label class="small">Show
        <select v-model="status">
          <option v-for="[v, l] in STATUSES" :key="v" :value="v">{{ l }}</option>
        </select>
      </label>
    </div>
    <p class="muted small">
      {{ user?.role === 'supervisor' ? 'You see every ticket.' : 'You see tickets assigned to you and unassigned tickets.' }}
      Nothing is sent to a customer until someone approves it.
    </p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!rows && !error" role="status">Loading…</p>
    <p v-else-if="rows && !rows.length">No tickets here.</p>
    <div v-else-if="rows" class="table-wrap">
      <table>
        <caption class="sr-only">Customer tickets, newest first</caption>
        <thead><tr><th scope="col">#</th><th scope="col">Status</th><th scope="col">Question</th><th scope="col">Shipment</th><th scope="col">Draft</th><th scope="col">Handler</th><th scope="col">Received</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" :class="{ flagged: r.overdue }">
            <td><NuxtLink :to="`/tickets/${r.id}`">#{{ r.id }}</NuxtLink></td>
            <td><span class="badge" :class="r.status">{{ LABEL[r.status] ?? r.status }}</span><span v-if="r.overdue" class="warn small"> overdue</span></td>
            <td>
              {{ r.intent?.replace('_', ' ') ?? '–' }}<span v-if="!r.linked" class="flag"> · unlinked chat</span>
              <div v-if="r.manual_reason" class="small muted">{{ r.manual_reason }}</div>
            </td>
            <td>{{ r.job_no ?? '–' }}</td>
            <td>{{ r.written_by === 'ai' ? 'AI, checked' : r.written_by === 'template' ? 'Rule-based' : '–' }}</td>
            <td>{{ r.assignee ?? 'Unassigned' }}</td>
            <td class="small">{{ when(r.created_at) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
