// The tests use the app's lint rules (src/eslint.config.mjs); test doubles may use `any`.
import app from '../src/eslint.config.mjs'

export default [...app, { files: ['**/*.ts'], rules: { '@typescript-eslint/no-explicit-any': 'off' } }]
