#!/usr/bin/env bun
// Runs the repo's merge checks in order and stops at the first failure: lint, typecheck (tools/typecheck.ts fails only
// on errors outside tools/tsc-baseline.txt), the wasm build the audio-engine tests read, tests per directory, native core.
// Run it before opening or merging a PR: `bun run ci`.
import path from "node:path"

const root = path.resolve(import.meta.dir, "../..")

// *.browser.test.ts drive a real Chromium through agent-browser and are certification-side, not part of this gate.
// The 30 s timeout is for slow or loaded machines: bun's 5 s default is tight for the freeze-render tests.
const testDirectory = (directory: string) => ["bun", "run", "test", "--timeout", "30000", "--path-ignore-patterns=**/*.browser.test.ts", `./${directory}/`]

const steps: { name: string, command: string[] }[] = [
  { name: "lint", command: ["bun", "run", "lint"] },
  { name: "typecheck", command: ["bun", "run", "typecheck"] },
  { name: "wasm build", command: ["sh", "native/audio-core/scripts/build-wasm.sh"] },
  ...["packages", "src/lib", "src/hooks", "src/components", "apps/desktop", "convex", "api"].map((directory) => ({ name: `test ${directory}`, command: testDirectory(directory) })),
  { name: "native core", command: ["sh", "native/audio-core/scripts/test-native.sh"] },
]

const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1)

// Tests only need a URL-shaped value; the test preload keeps them off the network.
const env = { ...process.env, VITE_CONVEX_URL: process.env.VITE_CONVEX_URL ?? "https://ci-placeholder.convex.cloud" }
const timings: string[] = []
const start = performance.now()

for (const step of steps) {
  console.log(`\n=== ${step.name} ===`)
  const stepStart = performance.now()
  const exitCode = await Bun.spawn(step.command, { cwd: root, env, stdout: "inherit", stderr: "inherit" }).exited

  timings.push(`${step.name}: ${seconds(stepStart)}s`)

  if (exitCode !== 0) {
    console.log(`\n${timings.join("\n")}\nFAIL at "${step.name}" (exit ${exitCode}) after ${seconds(start)}s`)
    process.exit(exitCode)
  }
}

console.log(`\n${timings.join("\n")}\nPASS in ${seconds(start)}s`)
