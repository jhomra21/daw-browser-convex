import { defineConfig } from "vite"

export default defineConfig({
  define: { DAW_SIGNED_RELEASE: JSON.stringify(process.env.DAW_LOCAL_UNSIGNED_PACKAGE !== "1") },
  build: { target: "node22", lib: { entry: "main.ts", formats: ["es"], fileName: () => "main.js" }, rollupOptions: { external: ["electron"], platform: "node" } },
})
