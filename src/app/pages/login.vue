<script setup lang="ts">
import { loginSchema } from '../../shared/schemas'
import { HOME } from '../middleware/auth.global'
const hydrated = useHydrated()
const form = reactive({ email: '', password: '' })
const error = ref('')
const busy = ref(false)
const { fetch: refresh, user } = useUserSession()
async function submit() {
  error.value = ''
  const check = loginSchema.safeParse(form)
  if (!check.success) {
    error.value = check.error.issues[0]!.message
    return
  }
  busy.value = true
  const { error: failed } = await api('/api/auth/login', { method: 'POST', body: check.data })
  busy.value = false
  if (failed) {
    error.value = failed
    return
  }
  await refresh()
  await navigateTo(HOME[user.value?.role ?? ''] ?? '/')
}
</script>

<template>
  <section class="card narrow">
    <h1>Sign in</h1>
    <p class="muted small">Staff of Selat Bestari Logistics only. Every sign-in is recorded.</p>
    <form novalidate @submit.prevent="submit">
      <label for="email">Email</label>
      <input id="email" v-model="form.email" type="email" autocomplete="username" required>
      <label for="password">Password</label>
      <input id="password" v-model="form.password" type="password" autocomplete="current-password" required>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button type="submit" :disabled="busy || !hydrated">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
    </form>
  </section>
</template>
