import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { build } from "vite"
import ViteConfigGenerator from "@electron-forge/plugin-vite/dist/ViteConfig"

const stubbedElectron = `const stub = new Proxy(function () {}, {
  // then is the stub too and never calls back, so awaited Electron promises stay pending.
  get: (_target, key) => (typeof key === "symbol" ? undefined : stub),
  apply: () => stub,
  construct: () => stub,
})
export default stub
`

// Builds main with the config Electron Forge really uses (its defaults merged under vite.main.config.ts), then
// evaluates the bundle in plain Node. Electron's own binary is the only thing stubbed, so a bundled CommonJS
// dependency that requires a Node builtin throws here exactly as it does at packaged-app startup.
test("the packaged main bundle evaluates without requiring Node builtins through a shim", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "daw-main-bundle-"))

  try {
    // Vite resolves a relative config path against the working directory, so the test would only pass when run from apps/desktop.
    const generator = new ViteConfigGenerator(
      {
        build: [{ entry: "main.ts", config: path.join(import.meta.dirname, "vite.main.config.ts") }],
        renderer: [{ name: "main_window", config: path.join(import.meta.dirname, "vite.renderer.config.ts") }],
      },
      import.meta.dirname,
      true,
    )

    const [mainConfig] = await generator.getBuildConfigs()
    const outDir = path.join(directory, "out")
    await build({
      ...mainConfig,
      configFile: false,
      logLevel: "silent",
      build: { ...mainConfig?.build, outDir, emptyOutDir: true, minify: false },
    })

    const bundlePath = path.join(outDir, "main.js")
    const bundle = await readFile(bundlePath, "utf8")
    const electronImports = /import\s*\{([^}]*)\}\s*from\s*"electron"/.exec(bundle)?.[1] ?? ""
    const namedExports = electronImports.split(",").map((name) => name.split(" as ")[0]?.trim()).filter(Boolean)
    expect(namedExports.length).toBeGreaterThan(0)

    await mkdir(path.join(directory, "node_modules", "electron"), { recursive: true })
    await writeFile(path.join(directory, "node_modules", "electron", "package.json"), JSON.stringify({ name: "electron", type: "module", exports: "./index.js" }))
    await writeFile(
      path.join(directory, "node_modules", "electron", "index.js"),
      stubbedElectron + namedExports.map((name) => `export const ${name} = stub\n`).join(""),
    )

    const run = spawnSync("node", [bundlePath], { encoding: "utf8", timeout: 60_000 })
    expect(run.stderr).not.toContain("Calling `require`")
    expect(run.stderr).not.toMatch(/Error/)
    expect(run.status).toBe(0)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 120_000)
