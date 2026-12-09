import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      all: true,
      branches: 100,
      exclude: ["tests/**", "src/index.ts"],
      functions: 100,
      include: ["src/**/*.ts"],
      lines: 100,
      reporter: ["text"],
      statements: 100,
    },
    include: ["tests/**/*.test.ts"],
  },
});
