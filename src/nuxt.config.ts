// Freight hold assistant: one Nuxt app for the staff pages (app/) and the back end (server/).
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; object-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"

export default defineNuxtConfig({
  compatibilityDate: '2026-11-01',
  devtools: { enabled: false },
  modules: ['nuxt-auth-utils'],
  css: ['~/assets/main.css'],
  // Settings are read from the environment by server/settings.ts when used, not baked into the build.
  runtimeConfig: {
    session: { maxAge: 60 * 60 * 8, cookie: { sameSite: 'lax', secure: false } },
    public: { appName: 'Freight hold assistant' },
  },
  app: {
    head: {
      htmlAttrs: { lang: 'en' },
      title: 'Freight hold assistant',
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }, { name: 'referrer', content: 'no-referrer' }],
    },
  },
  routeRules: {
    '/**': {
      headers: {
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'no-referrer',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      },
    },
    '/api/**': { headers: { 'Cache-Control': 'no-store' } },
  },
  nitro: { experimental: { tasks: false }, typescript: { tsConfig: { compilerOptions: { allowImportingTsExtensions: true } } } },
  // Scripts run with Node's type stripping, so imports keep their .ts extension.
  typescript: { strict: true, tsConfig: { compilerOptions: { allowImportingTsExtensions: true }, include: ['../../tests/**/*'] } },
})
