import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5178,
    fs: {
      deny: [
        ".env", ".env.*", "*.{crt,pem}", "**/.git/**",
        "**/ci.local.json", "**/repos.json", "**/data/**", "**/logs/**",
      ],
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4319",
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
