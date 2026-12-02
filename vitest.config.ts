import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Session worktrees live under .claude/worktrees/: their tests are another branch's, not this one's.
    exclude: [...configDefaults.exclude, '.claude/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
    },
  },
});
