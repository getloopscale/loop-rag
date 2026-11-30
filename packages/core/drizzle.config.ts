import { defineConfig } from 'drizzle-kit';

/**
 * Drizzle Kit config for LoopScaleRag local runtime.
 *
 * Schema lives at src/vectorstore/schema.ts (to be created).
 * Migrations land at src/vectorstore/migrations/ (committed to repo).
 *
 * Dev workflow:   npm run db:push      (drizzle-kit push — applies schema directly)
 * Prod workflow:  npm run db:generate  (drizzle-kit generate — produces SQL migrations)
 */
export default defineConfig({
  schema: './src/infrastructure/db/schema.ts',
  out: './src/infrastructure/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env['LOOPRAG_PG_URI'] ?? 'postgresql://looprag:looprag@localhost:5432/looprag',
  },
  verbose: true,
  strict: true,
});
