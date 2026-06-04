import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/contract/**/*.contract.test.ts'],
    environment: 'node',
    reporters: 'default',
    passWithNoTests: true,
  },
});
