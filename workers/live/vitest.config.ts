import { defineConfig } from 'vitest/config';

// Plain Node, as in gateway/: the services this Worker calls are stand-ins in the tests.
export default defineConfig({ test: { environment: 'node', include: ['test/**/*.test.ts'] } });
