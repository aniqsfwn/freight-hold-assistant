<script setup lang="ts">
const { loggedIn, user, clear } = useUserSession()
const links = computed(() => (({
  ops: [{ to: '/tickets', label: 'Tickets' }, { to: '/lookup', label: 'Shipment lookup' }, { to: '/knowledge', label: 'Procedures and cases' }, { to: '/chat', label: 'Assistant' }],
  supervisor: [{ to: '/tickets', label: 'Tickets' }, { to: '/supervisor', label: 'Supervisor' }, { to: '/lookup', label: 'Shipment lookup' },
    { to: '/knowledge', label: 'Procedures and cases' }, { to: '/chat', label: 'Assistant' }],
  admin: [{ to: '/admin', label: 'Administration' }, { to: '/knowledge', label: 'Procedures and cases' }, { to: '/chat', label: 'Assistant' }],
} as Record<string, { to: string, label: string }[]>)[user.value?.role ?? ''] ?? []))
// Drafts waiting for this user: shown after sign-in and refreshed every 30 seconds while they work.
const counts = ref<{ pendingForMe: number, manualForMe: number, overdue: number } | null>(null)
let timer: ReturnType<typeof setInterval> | undefined
async function refreshCounts() {
  if (!loggedIn.value || user.value?.role === 'admin') return
  const { data } = await api<{ pendingForMe: number, manualForMe: number, overdue: number }>('/api/notifications')
  counts.value = data
}
onMounted(() => {
  refreshCounts()
  timer = setInterval(refreshCounts, 30_000)
})
onBeforeUnmount(() => clearInterval(timer))
watch(loggedIn, refreshCounts)
async function logout() {
  await $fetch('/api/auth/logout', { method: 'POST' })
  await clear()
  await navigateTo('/login')
}
</script>

<template>
  <div>
    <a class="skip" href="#main">Skip to content</a>
    <header class="bar">
      <strong>Selat Bestari · Freight hold assistant</strong>
      <nav v-if="loggedIn" aria-label="Main">
        <NuxtLink v-for="l in links" :key="l.to" :to="l.to">{{ l.label }}</NuxtLink>
        <NuxtLink v-if="counts && (counts.pendingForMe || counts.manualForMe)" to="/tickets?status=pending_review" class="pill" aria-live="polite">
          {{ counts.pendingForMe }} draft(s) to approve<span v-if="counts.manualForMe"> · {{ counts.manualForMe }} manual</span><span v-if="counts.overdue" class="overdue"> · {{ counts.overdue }} overdue</span>
        </NuxtLink>
        <span class="who">{{ user?.name }} ({{ user?.role }})</span>
        <button class="link" type="button" @click="logout">Sign out</button>
      </nav>
    </header>
    <main id="main"><slot /></main>
  </div>
</template>
