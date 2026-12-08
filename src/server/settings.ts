// Every setting comes from the environment (.env in development), read when used, so the same build runs anywhere.
// The names match .env.example. Secrets (keys, the bot token) never have a default and are never logged.

const env = (name: string, fallback = '') => (process.env[name] ?? '').trim() || fallback
const num = (name: string, fallback: number) => {
  const value = Number(env(name))
  return Number.isFinite(value) && env(name) !== '' ? value : fallback
}

export function settings() {
  return {
    dbPath: env('DB_PATH', './.data/app.sqlite'),
    exportDir: env('EXPORT_DIR'),
    companyDir: env('COMPANY_DIR'),
    vaultKey: env('VAULT_KEY'),
    previewDir: env('PREVIEW_DIR', './.data/previews'),
    promptDir: env('PROMPT_DIR', '../prompts'),
    // The reporting date of the supplied exports; leave empty in production to use the real date.
    today: env('TODAY', '2026-11-20'),
    // Cloud model: receives masked data only (docs/privacy.md).
    llmApiKey: env('LLM_API_KEY'),
    llmModel: env('LLM_MODEL', 'gpt-6-luna'),
    llmBaseUrl: env('LLM_BASE_URL'),
    dailyCostCapUsd: num('DAILY_COST_CAP_USD', 2),
    // Local model (Ollama): reads customer messages and makes the embeddings; nothing leaves this computer.
    localLlmUrl: env('LOCAL_LLM_URL', 'http://127.0.0.1:11434'),
    localLlmModel: env('LOCAL_LLM_MODEL', 'qwen3.5:4b'),
    embeddingModel: env('EMBEDDING_MODEL', 'bge-m3'),
    // Telegram: the simulator by default; https://api.telegram.org for the real Bot API.
    telegramApiBase: env('TELEGRAM_API_BASE', 'http://127.0.0.1:8082').replace(/\/+$/, ''),
    telegramBotToken: env('TELEGRAM_BOT_TOKEN'),
    telegramPollSeconds: num('TELEGRAM_POLL_SECONDS', 2),
    // Long polling: Telegram holds the request open until a message arrives (25 s), instead of being asked every 2 s.
    // The simulator answers at once, so it keeps 0.
    telegramWaitSeconds: num('TELEGRAM_WAIT_SECONDS', env('TELEGRAM_API_BASE', '').includes('api.telegram.org') ? 25 : 0),
    smtpHost: env('SMTP_HOST', '127.0.0.1'),
    smtpPort: num('SMTP_PORT', 1026),
    smtpFrom: env('SMTP_FROM', 'assistant@freight-hold.invalid'),
    appBaseUrl: env('APP_BASE_URL', 'http://127.0.0.1:3100').replace(/\/+$/, ''),
    reviewReminderMinutes: num('REVIEW_REMINDER_MINUTES', 120),
    workerEnabled: env('WORKER_ENABLED', 'true') !== 'false',
    apiRatePerMinute: num('API_RATE_PER_MINUTE', 300),
    trustProxy: env('TRUST_PROXY') === 'true',
    // Staff screens show tokens instead of names: for screen sharing, training and recordings.
    maskedScreens: env('MASKED_SCREENS') === 'true',
    // The first administrator, created at the first start only. No default; 12 characters or more.
    adminEmail: env('ADMIN_EMAIL'),
    adminPassword: env('ADMIN_PASSWORD'),
  }
}

export type Settings = ReturnType<typeof settings>
