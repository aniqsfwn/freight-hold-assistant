<script setup lang="ts">
// A closed case shown masked, page by page: the target of a case citation link (…#page-2).
const route = useRoute()
const c = ref<{ code: string, title: string, closed: string, quality?: string, notes?: string[], pages: { page: number, text: string }[] } | null>(null)
const error = ref('')
onMounted(async () => {
  const res = await api<typeof c.value>(`/api/kb/cases/${encodeURIComponent(String(route.params.code))}`)
  c.value = res.data
  error.value = res.error ?? ''
  await nextTick()
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
})
</script>

<template>
  <p v-if="error" class="error" role="alert">{{ error }}</p>
  <section v-else-if="c" class="card">
    <h1>{{ c.title }}</h1>
    <p class="note small">History only: how this was handled before. Not a rule, and not evidence for any current shipment. Personal data is masked.</p>
    <p v-for="n in c.notes ?? []" :key="n" class="flag">Warning: {{ n }}{{ n === 'incomplete record' ? '' : ' — do not repeat this practice' }}</p>
    <section v-for="p in c.pages" :id="`page-${p.page}`" :key="p.page" class="card">
      <h2>Page {{ p.page }}</h2>
      <pre class="case">{{ p.text.replace(/Fictional document[^\n]*\n?/g, '') }}</pre>
    </section>
  </section>
  <p v-else role="status">Loading…</p>
</template>
