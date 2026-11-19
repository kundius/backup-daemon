import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "web/src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "web/src/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
    coverage: {
      include: ["src/**/*.ts", "shared/**/*.ts"],
      exclude: ["src/main.ts"],
      reporter: ["text", "html"],
      thresholds: {
        lines: 90,
        statements: 90,
        functions: 88,
        branches: 75,
      },
    },
  },
});
