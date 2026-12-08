<script setup lang="ts">
import { newUserSchema, PASSWORD_MIN, ROLE_NAMES, ROLES } from '../../shared/schemas'

interface User { id: number, email: string, name: string, role: keyof typeof ROLE_NAMES, active: boolean, locked: boolean, createdAt: string }
interface Links { links: { chat_id: string, party_id: string, customer: string, linked_at: string, active: number, linked_by: string }[],
  unlinked: { chat_id: string, messages: number, last: string }[], parties: { id: string, name: string }[] }
interface Proc { code: string, version: number, title: string, status: string, effective: string, file: string }
const hydrated = useHydrated()
const users = ref<User[]>([])
const links = ref<Links | null>(null)
const procs = ref<Proc[]>([])
const audit = ref<{ id: number, at: string, action: string, entity: string, entity_id: string | null, actor: string | null }[]>([])
const message = ref('')
const error = ref('')
const form = reactive({ email: '', name: '', role: 'ops' as typeof ROLES[number], password: '' })
const link = reactive({ chatId: '', partyId: '' })
const upload = reactive({ code: '', version: '', title: '', effective: '' })
const file = ref<File | null>(null)
async function load() {
  const [u, l, p, a] = await Promise.all([api<{ users: User[] }>('/api/admin/users'), api<Links>('/api/admin/telegram'),
    api<{ procedures: Proc[] }>('/api/admin/procedures'), api<{ audit: typeof audit.value }>('/api/supervisor/audit')])
  users.value = u.data?.users ?? []
  links.value = l.data
  procs.value = p.data?.procedures ?? []
  audit.value = a.data?.audit ?? []
  error.value = u.error ?? l.error ?? ''
}
onMounted(load)
async function done(res: { error: string | null, fields: Record<string, string> }, ok: string) {
  message.value = res.error ? (Object.values(res.fields)[0] ?? res.error) : ok
  if (!res.error) await load()
}
async function addUser() {
  const check = newUserSchema.safeParse(form)
  if (!check.success) {
    message.value = check.error.issues[0]!.message
    return
  }
  await done(await api('/api/admin/users', { method: 'POST', body: check.data }), `Account for ${form.email} created.`)
  Object.assign(form, { email: '', name: '', password: '' })
}
const patch = async (u: User, change: Record<string, unknown>, ok: string) => done(await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: change }), ok)
async function resetPassword(u: User) {
  const password = prompt(`New password for ${u.email} (at least ${PASSWORD_MIN} characters)`)
  if (password) await patch(u, { password }, 'Password reset; the user must sign in again.')
}
const linkChat = async () => done(await api('/api/admin/telegram', { method: 'POST', body: link }), `Chat ${link.chatId} linked.`)
const unlink = async (chat: string) => done(await api(`/api/admin/telegram/${chat}`, { method: 'DELETE' }), `Chat ${chat} unlinked.`)
const importContacts = async () => done(await api('/api/admin/telegram/import', { method: 'POST', body: {} }), 'Simulator contacts linked.')
async function publish() {
  if (!file.value) {
    message.value = 'Choose a PDF file.'
    return
  }
  const body = new FormData()
  for (const [k, v] of Object.entries(upload)) body.append(k, v)
  body.append('file', file.value)
  await done(await api('/api/admin/procedures', { method: 'POST', body }), `${upload.code} version ${upload.version} published; the old version is superseded.`)
}
</script>

<template>
  <section class="card">
    <h1>Administration</h1>
    <p class="small muted">Administrators manage accounts, Telegram links and procedure documents. They cannot approve or send replies.</p>
    <p v-if="message" role="status" class="ok">{{ message }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </section>
  <section class="card">
    <h2>Staff accounts</h2>
    <table class="small">
      <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>State</th><th>Actions</th></tr></thead>
      <tbody>
        <tr v-for="u in users" :key="u.id">
          <td>{{ u.name }}</td><td>{{ u.email }}</td>
          <td><select :value="u.role" @change="patch(u, { role: ($event.target as HTMLSelectElement).value }, 'Role changed; the user must sign in again.')"><option v-for="r in ROLES" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option></select></td>
          <td>{{ u.active ? (u.locked ? 'locked' : 'active') : 'disabled' }}</td>
          <td class="actions">
            <button type="button" class="secondary" @click="patch(u, { active: !u.active }, u.active ? 'Account disabled.' : 'Account enabled.')">{{ u.active ? 'Disable' : 'Enable' }}</button>
            <button type="button" class="secondary" @click="resetPassword(u)">Reset password</button>
          </td>
        </tr>
      </tbody>
    </table>
    <form class="grid3" @submit.prevent="addUser">
      <div><label for="n">Name</label><input id="n" v-model="form.name" required></div>
      <div><label for="e">Email</label><input id="e" v-model="form.email" type="email" required></div>
      <div><label for="r">Role</label><select id="r" v-model="form.role"><option v-for="r in ROLES" :key="r" :value="r">{{ ROLE_NAMES[r] }}</option></select></div>
      <div><label for="p">First password ({{ PASSWORD_MIN }}+ characters)</label><input id="p" v-model="form.password" type="password" autocomplete="new-password" required></div>
      <div class="end"><button type="submit" :disabled="!hydrated">Create account</button></div>
    </form>
  </section>
  <section v-if="links" class="card">
    <h2>Telegram chats</h2>
    <p class="small muted">Only a linked chat receives shipment details, and only for its own customer's shipments. Telegram is an overseas service: link only chats the customer confirmed.</p>
    <div v-if="links.unlinked.length">
      <h3>Chats waiting to be linked</h3>
      <ul class="plain small">
        <li v-for="u in links.unlinked" :key="u.chat_id">
          Chat {{ u.chat_id }}: {{ u.messages }} message(s), last {{ new Date(u.last).toLocaleString('en-MY') }}
          <button type="button" class="link" @click="link.chatId = u.chat_id">link…</button>
        </li>
      </ul>
    </div>
    <form class="grid3" @submit.prevent="linkChat">
      <div><label for="c">Chat id</label><input id="c" v-model="link.chatId" required></div>
      <div><label for="cu">Customer</label><select id="cu" v-model="link.partyId" required><option value="">Choose…</option><option v-for="p in links.parties" :key="p.id" :value="p.id">{{ p.name }} ({{ p.id }})</option></select></div>
      <div class="end"><button type="submit">Link chat</button></div>
    </form>
    <button type="button" class="secondary" @click="importContacts">Link the simulator's contacts (telegram_contacts.csv)</button>
    <table class="small">
      <thead><tr><th>Chat</th><th>Customer</th><th>Linked by</th><th>When</th><th /></tr></thead>
      <tbody>
        <tr v-for="l in links.links" :key="l.chat_id" :class="{ flagged: !l.active }">
          <td>{{ l.chat_id }}</td><td>{{ l.customer }}</td><td>{{ l.linked_by }}</td>
          <td>{{ new Date(l.linked_at).toLocaleString('en-MY') }}</td><td><button v-if="l.active" type="button" class="link" @click="unlink(l.chat_id)">unlink</button><span v-else>unlinked</span></td>
        </tr>
      </tbody>
    </table>
  </section>
  <section class="card">
    <h2>Procedure documents</h2>
    <form class="grid3" @submit.prevent="publish">
      <div><label for="pc">Code</label><input id="pc" v-model="upload.code" placeholder="SOP-IMP-04" required></div>
      <div><label for="pv">Version</label><input id="pv" v-model="upload.version" inputmode="numeric" required></div>
      <div><label for="pt">Title</label><input id="pt" v-model="upload.title" required></div>
      <div><label for="pe">Effective (YYYY-MM-DD)</label><input id="pe" v-model="upload.effective" required></div>
      <div><label for="pf">PDF (up to 10 MB)</label><input id="pf" type="file" accept="application/pdf" @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null"></div>
      <div class="end"><button type="submit">Publish new version</button></div>
    </form>
    <table class="small">
      <thead><tr><th>Code</th><th>Version</th><th>Title</th><th>Effective</th><th>Status</th></tr></thead>
      <tbody><tr v-for="p in procs" :key="p.file" :class="{ flagged: p.status !== 'current' }"><td>{{ p.code }}</td><td>{{ p.version }}</td><td>{{ p.title }}</td><td>{{ p.effective }}</td><td>{{ p.status }}</td></tr></tbody>
    </table>
  </section>
  <section class="card">
    <h2>Audit trail (latest 500)</h2>
    <div class="table-wrap">
      <table class="small">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>On</th></tr></thead>
        <tbody><tr v-for="a in audit" :key="a.id"><td>{{ new Date(a.at).toLocaleString('en-MY') }}</td><td>{{ a.actor ?? 'system' }}</td><td>{{ a.action }}</td><td>{{ a.entity }} {{ a.entity_id }}</td></tr></tbody>
      </table>
    </div>
  </section>
</template>
