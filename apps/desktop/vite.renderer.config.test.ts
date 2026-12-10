import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createServer } from "vite"
import ViteConfigGenerator from "@electron-forge/plugin-vite/dist/ViteConfig"
import {
  desktopRendererProductionApiBaseUrl,
  desktopRendererProductionConvexUrl,
  resolveDesktopRendererApiBaseUrl,
  resolveDesktopRendererConvexUrl,
} from "./vite.renderer.config"

test("uses the checked-in production API for packaged desktop builds", () => {
  expect(resolveDesktopRendererApiBaseUrl(undefined, "production")).toBe(desktopRendererProductionApiBaseUrl)
})

test("keeps unconfigured development builds on their local API path", () => {
  expect(resolveDesktopRendererApiBaseUrl(undefined, "development")).toBeUndefined()
})

test("allows the desktop renderer API to be overridden by the build environment", () => {
  expect(resolveDesktopRendererApiBaseUrl("https://staging.example.test", "development")).toBe(
    "https://staging.example.test",
  )
  expect(resolveDesktopRendererApiBaseUrl("  ", "production")).toBe(desktopRendererProductionApiBaseUrl)
})

test("uses the checked-in production Convex deployment for packaged desktop builds", () => {
  expect(desktopRendererProductionConvexUrl).toBe("https://polite-peccary-245.convex.cloud")
  expect(resolveDesktopRendererConvexUrl(undefined, "production")).toBe("https://polite-peccary-245.convex.cloud")
})

test("keeps unconfigured development builds on their environment Convex URL", () => {
  expect(resolveDesktopRendererConvexUrl(undefined, "development")).toBeUndefined()
  expect(resolveDesktopRendererConvexUrl("  ", "development")).toBeUndefined()
  expect(resolveDesktopRendererConvexUrl("https://dev.example.test", "development")).toBe("https://dev.example.test")
})

test("allows the desktop renderer Convex URL to be overridden by the build environment", () => {
  expect(resolveDesktopRendererConvexUrl("https://staging.example.test", "production")).toBe(
    "https://staging.example.test",
  )
  expect(resolveDesktopRendererConvexUrl("  ", "production")).toBe(desktopRendererProductionConvexUrl)
})

// Runs the dependency optimizer scan with the config Electron Forge really serves (its defaults merged under
// vite.renderer.config.ts). Forge sets resolve.preserveSymlinks, which would leave workspace TypeScript packages
// under node_modules where the optimizer parses them as JavaScript.
test("the dev renderer's dependency optimizer accepts workspace TypeScript packages", async () => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "daw-renderer-optimizer-"))

  const generator = new ViteConfigGenerator(
    {
      build: [],
      renderer: [{ name: "main_window", config: path.join(import.meta.dirname, "vite.renderer.config.ts") }],
    },
    import.meta.dirname,
    false,
  )

  const [rendererConfig] = await generator.getRendererConfig()

  const server = await createServer({
    ...rendererConfig,
    configFile: false,
    logLevel: "silent",
    cacheDir,
    server: { middlewareMode: true },
    optimizeDeps: { force: true },
  })

  try {
    await server.environments.client.depsOptimizer?.scanProcessing
  } finally {
    await server.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}, 60_000)
