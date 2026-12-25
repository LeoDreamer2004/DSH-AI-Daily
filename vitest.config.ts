/** Use the linked UI source in jsdom because the built client requires the Harness module loader. */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@deepseek-ai/dsh-client-ui-primitives/client': fileURLToPath(
        import.meta.resolve('@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'),
      ),
    },
  },
})
