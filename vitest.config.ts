import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// The fleet preset excludes .claude/** (session worktrees hold another branch's tests).
export default defineFleetConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
    },
  },
});
