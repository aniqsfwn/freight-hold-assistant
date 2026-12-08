<script setup lang="ts">
interface Hit { chunkId: number, kind: string, code: string, version: number | null, section: string, heading: string, page: number, text: string, link: string, quality?: string, notes?: string[] }
interface Result { query: string, hybrid: { hits: Hit[], mode: string, noMatch: boolean, note?: string }, keyword: Hit[] }
interface Proc { code: string, version: number, title: string, status: string, effective: string, file: string }
const q = ref('')
const kind = ref<'all' | 'procedure' | 'case'>('all')
const r = ref<Result | null>(null)
const procs = ref<Proc[]>([])
const error = ref('')
const busy = ref(false)
async function run() {
  busy.value = true
  const res = await api<Result>(`/api/kb/search?q=${encodeURIComponent(q.value)}&kind=${kind.value}`)
  busy.value = false
  r.value = res.data
  error.value = res.error ?? ''
}
onMounted(async () => {
  procs.value = (await api<{ procedures: Proc[] }>('/api/admin/procedures')).data?.procedures ?? []
})
const cite = (h: Hit) => (h.kind === 'procedure' ? `${h.code} v${h.version} §${h.section}, p${h.page}` : `${h.code} §${h.section}, p${h.page}`)
</script>

<template>
  <section class="card">
    <h1>Procedures and closed cases</h1>
    <form class="grid3" @submit.prevent="run">
      <div><label for="q">Question or keywords</label><input id="q" v-model="q" required minlength="3" placeholder="Who pays D&D when our haulier has no trailer?"></div>
      <div><label for="k">Search in</label><select id="k" v-model="kind"><option value="all">Procedures and cases</option><option value="procedure">Procedures only</option><option value="case">Closed cases only</option></select></div>
      <div class="end"><button type="submit" :disabled="busy">{{ busy ? 'Searching…' : 'Search' }}</button></div>
    </form>
    <p class="small muted">Only current procedure versions are searched. Closed cases are history, not rules; personal data was masked before indexing.</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
  <div v-if="r" class="two">
    <section class="card">
      <h2>By meaning and keywords ({{ r.hybrid.mode }})</h2>
      <p v-if="r.hybrid.note" class="note small">{{ r.hybrid.note }}</p>
      <p v-if="r.hybrid.noMatch"><strong>No matching procedure or case.</strong></p>
      <div v-for="h in r.hybrid.hits" :key="h.chunkId" :class="h.kind === 'case' ? 'history' : 'theme'">
        <a :href="h.link" target="_blank" rel="noopener">{{ cite(h) }}</a> <span class="small muted">{{ h.heading.split(' › ').at(-1) }}</span>
        <p class="small">{{ h.text }}</p>
        <p v-for="n in h.notes ?? []" :key="n" class="flag">Warning: {{ n }}</p>
      </div>
    </section>
    <section class="card">
      <h2>Plain keyword search (for comparison)</h2>
      <p v-if="!r.keyword.length" class="muted">No keyword match.</p>
      <div v-for="h in r.keyword" :key="h.chunkId" class="small">
        <a :href="h.link" target="_blank" rel="noopener">{{ cite(h) }}</a>: {{ h.text.slice(0, 160) }}
      </div>
    </section>
  </div>
  <section class="card">
    <h2>Procedure register</h2>
    <table>
      <thead><tr><th>Document</th><th>Version</th><th>Title</th><th>Effective</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="p in procs" :key="p.file" :class="{ flagged: p.status !== 'current' }">
          <td><a :href="`/kb/procedures/${encodeURIComponent(p.file)}`" target="_blank" rel="noopener">{{ p.code }}</a></td>
          <td>{{ p.version }}</td><td>{{ p.title }}</td><td>{{ p.effective }}</td><td>{{ p.status }}{{ p.status !== 'current' ? ' (never used for answers)' : '' }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
