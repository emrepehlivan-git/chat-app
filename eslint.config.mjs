import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Leading underscore marks a value that is intentionally unused (e.g. destructuring to omit a field).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // Hard navigations are deliberate: when a session ends (sign-out, revocation, account deletion) the
      // in-memory query cache, socket and unlocked encryption key must all be dropped, which a client-side
      // router transition would keep alive.
      "@next/next/no-location-assign-relative-destination": "off",
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "dist/**", "next-env.d.ts", ".agents/**", ".claude/**", ".taste-skill/**"]),
]);
