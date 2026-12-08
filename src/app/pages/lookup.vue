<script setup lang="ts">
interface Ref { kind: string, ref: string, at: string, summary: string }
interface Cause { cause: string, label: string, responsible: string, paidBy: string, procedure: string, start: string, end: string | null, ongoing: boolean,
  holdDays: number, strength: string, evidence: Ref[] }
interface Line { cntrNo: string, size: string, kind: string, from: string, to: string, toIsToday: boolean, totalDays: number, freeDays: number,
  chargeableDays: number, amount: string, tiers: { days: number, rate: string }[] }
interface Analysis { jobNo: string, direction: string, blNo: string, carrierName: string, vessel: string, voyage: string | null, eta: string | null, statusText: string,
  terminal: string | null, containers: string[], stage: string, primaryCause: Cause | null, causes: Cause[], timeline: Ref[],
  charges: { lines: Line[], split: { label: string, party: string, paidBy: string, days: number, amount: string }[], total: string, chargeableDays: number,
    billed: { code: string, amount: string, ref: string }[], carrierInvoices: Ref[], checks: string[] },
  mismatches: { field: string, detail: string, refs: string[] }[], documents: { id: number, type: string, ref: string, method: string, readable: boolean, sensitive: string[] }[],
  missing: string[], conflicts: string[], today: string }
const route = useRoute()
const reference = ref(String(route.query.ref ?? ''))
const a = ref<Analysis | null>(null)
const customer = ref<string | null>(null)
const error = ref('')
const busy = ref(false)
const started = ref(0)
const elapsed = ref<number | null>(null)
async function look() {
  error.value = ''
  busy.value = true
  started.value = performance.now()
  const res = await api<{ analysis: Analysis, customer: string | null }>(`/api/shipments/lookup?reference=${encodeURIComponent(reference.value.trim())}`)
  busy.value = false
  elapsed.value = Math.round(performance.now() - started.value)
  a.value = res.data?.analysis ?? null
  customer.value = res.data?.customer ?? null
  error.value = res.error ?? ''
}
onMounted(() => {
  if (reference.value) look()
})
const fmt = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '')
const KIND: Record<string, string> = { import_dd: 'Demurrage and detention', export_detention: 'Export detention', port_storage: 'Port storage' }
const preview = (d: { id: number, method: string }) => (d.method === 'text' ? null : `/api/documents/${d.id}`)
const shown = ref<number | null>(null)
</script>

<template>
  <section class="card">
    <h1>Why is this container held?</h1>
    <form class="grid3" @submit.prevent="look">
      <div><label for="ref">Job, B/L or container number</label><input id="ref" v-model="reference" placeholder="IM260097, TJMR26374111 or TZWU 154977 5" required></div>
      <div class="end"><button type="submit" :disabled="busy">{{ busy ? 'Looking…' : 'Look up' }}</button></div>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="elapsed !== null && a" class="small muted">Answered in {{ elapsed }} ms from the exports, mailbox, documents and tracker (today is {{ fmt(a.today) }}).</p>
  </section>
  <template v-if="a">
    <section class="card">
      <h2>{{ a.jobNo }} · {{ customer }}</h2>
      <p>
        {{ a.direction.toLowerCase() }} · B/L {{ a.blNo }} · {{ a.carrierName }} {{ a.vessel }} {{ a.voyage ?? '' }} · {{ a.direction === 'IMPORT' ? 'ETA' : 'ETD' }} {{ fmt(a.eta) }}
        {{ a.terminal ? `· ${a.terminal}` : '' }}<br>Status: <strong>{{ a.statusText }}</strong>. {{ a.stage }} Containers: {{ a.containers.join(', ') }}
      </p>
      <div v-if="a.primaryCause" class="theme">
        <h3>Most likely cause: {{ a.primaryCause.label }} <span class="badge" :class="a.primaryCause.strength">{{ a.primaryCause.strength === 'stated' ? 'stated in messages about this job' : a.primaryCause.strength === 'broadcast' ? 'from a general notice' : 'tracker remark only' }}</span></h3>
        <p class="small">
          From {{ fmt(a.primaryCause.start) }} {{ a.primaryCause.ongoing ? '— still on' : `to ${fmt(a.primaryCause.end)}` }} ({{ a.primaryCause.holdDays }} days).
          Responsible: {{ a.primaryCause.responsible }}. Pays: {{ a.primaryCause.paidBy }}. Procedure: {{ a.primaryCause.procedure }}.
        </p>
        <ul class="plain small"><li v-for="e in a.primaryCause.evidence" :key="e.ref + e.at"><span class="date">{{ fmt(e.at) }}</span>{{ e.summary }} <span class="ref">{{ e.ref }}</span></li></ul>
      </div>
      <p v-else class="note">No cause is recorded for this job. Do not give the customer a reason until one is confirmed.</p>
      <div v-for="c in a.causes.filter(x => x !== a!.primaryCause && x.cause !== a!.primaryCause?.cause)" :key="c.cause" class="history small">
        Also: <strong>{{ c.label }}</strong> ({{ c.strength }}) from {{ fmt(c.start) }} {{ c.ongoing ? '(still on)' : `to ${fmt(c.end)}` }} · {{ c.responsible }}
      </div>
      <p v-for="m in [...a.missing, ...a.conflicts]" :key="m" class="note small">{{ m }}</p>
    </section>

    <section v-if="a.charges.lines.length" class="card">
      <h2>D&amp;D and storage, calculated by code (TAR-01 v3, POL-01 section 2)</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Container</th><th>Charge</th><th>From</th><th>To</th><th class="num">Days</th><th class="num">Free</th><th class="num">Chargeable</th><th>Rates</th><th class="num">RM</th></tr></thead>
          <tbody>
            <tr v-for="l in a.charges.lines" :key="l.cntrNo + l.kind">
              <td>{{ l.cntrNo }} ({{ l.size }}ft)</td><td>{{ KIND[l.kind] }}</td><td>{{ fmt(l.from) }}</td><td>{{ fmt(l.to) }}{{ l.toIsToday ? ' (today)' : '' }}</td>
              <td class="num">{{ l.totalDays }}</td><td class="num">{{ l.freeDays }}</td><td class="num">{{ l.chargeableDays }}</td>
              <td class="small">{{ l.tiers.map(t => `${t.days} × RM ${t.rate}`).join(' + ') || '–' }}</td><td class="num">{{ Number(l.amount).toFixed(2) }}</td>
            </tr>
          </tbody>
          <tfoot><tr><th colspan="6">Total</th><td class="num">{{ a.charges.chargeableDays }}</td><td /><td class="num"><strong>{{ a.charges.total }}</strong></td></tr></tfoot>
        </table>
      </div>
      <h3>By cause and party</h3>
      <ul class="plain"><li v-for="s in a.charges.split" :key="s.label">{{ s.days }} day(s), RM {{ s.amount }}: {{ s.label }} — <strong>{{ s.party }}</strong> <span class="small muted">({{ s.paidBy }})</span></li></ul>
      <p class="small">
        Billed in the job system: {{ a.charges.billed.map(b => `${b.code} RM ${b.amount}`).join(', ') || 'nothing yet' }}.
        <span v-for="i in a.charges.carrierInvoices" :key="i.ref"> Carrier invoice: {{ i.summary }} ({{ i.ref }}).</span>
      </p>
      <p v-for="c in a.charges.checks" :key="c" class="note small">{{ c }}</p>
    </section>

    <section v-if="a.mismatches.length || a.documents.length" class="card">
      <h2>Documents</h2>
      <p v-for="m in a.mismatches" :key="m.detail" class="flag">Mismatch — {{ m.field }}: {{ m.detail }}</p>
      <ul class="plain small">
        <li v-for="doc in a.documents" :key="doc.id">
          {{ doc.type.replace('_', ' ') }} · {{ doc.ref }} · {{ doc.method === 'text' ? 'text PDF' : 'scan (OCR)' }}
          <span v-if="!doc.readable" class="warn"> · not readable: open the original</span>
          <span v-if="doc.sensitive.length" class="warn"> · contains {{ doc.sensitive.join(', ').replace('_', ' ') }} (redacted)</span>
          <button v-if="preview(doc)" type="button" class="link" @click="shown = shown === doc.id ? null : doc.id">{{ shown === doc.id ? 'hide' : 'redacted preview' }}</button>
          <div v-if="shown === doc.id"><img :src="preview(doc)!" class="preview" alt="Redacted scan of the document"></div>
        </li>
      </ul>
    </section>

    <section class="card">
      <h2>Timeline</h2>
      <ul class="plain timeline small">
        <li v-for="e in a.timeline" :key="e.ref + e.at + e.summary"><span class="date">{{ fmt(e.at) }}</span>{{ e.summary }} <span class="ref">{{ e.ref }}</span></li>
      </ul>
    </section>
  </template>
</template>
