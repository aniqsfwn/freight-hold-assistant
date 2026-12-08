// Pages by role. This only decides which screen to show: every API route checks the role again on the server.
const ALLOWED: Record<string, string[]> = {
  '/tickets': ['ops', 'supervisor'], '/lookup': ['ops', 'supervisor'], '/supervisor': ['supervisor'], '/admin': ['admin'],
  '/knowledge': ['ops', 'supervisor', 'admin'], '/chat': ['ops', 'supervisor', 'admin'], '/kb': ['ops', 'supervisor', 'admin'],
}
export const HOME: Record<string, string> = { ops: '/tickets', supervisor: '/tickets', admin: '/admin' }

export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn, user } = useUserSession()
  if (!loggedIn.value) return to.path === '/login' ? undefined : navigateTo('/login')
  const role = user.value?.role ?? ''
  if (to.path === '/login' || to.path === '/') return navigateTo(HOME[role] ?? '/login')
  const section = Object.keys(ALLOWED).find(p => to.path === p || to.path.startsWith(`${p}/`))
  if (section && !ALLOWED[section]!.includes(role)) return navigateTo(HOME[role] ?? '/login')
})
