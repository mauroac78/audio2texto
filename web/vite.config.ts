import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

export default defineConfig({
  plugins: [react()],
  // The version lives only in package.json
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // api-docs.html is what the server shows in /docs
  build: { rollupOptions: { input: ["index.html", "api-docs.html"] } },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "jsdom",
  },
});
