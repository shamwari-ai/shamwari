import { defineConfig } from 'vitest/config';

// Plain Node, as in gateway/: the service this Worker calls is a stand-in in the tests.
export default defineConfig({ test: { environment: 'node', include: ['test/**/*.test.ts'] } });
