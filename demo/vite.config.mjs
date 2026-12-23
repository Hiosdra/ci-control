import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";

export default {
  base: "./",
  envDir: false,
  plugins: [react()],
  resolve: {
    alias: { "./transport": fileURLToPath(new URL("./transport.mjs", import.meta.url)) },
  },
  build: { outDir: "dist-demo", emptyOutDir: true },
};
