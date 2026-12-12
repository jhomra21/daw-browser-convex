import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { cpus, loadavg, release, totalmem } from "node:os"
import path from "node:path"
import { $ } from "bun"
import { fixtures, root, type FixtureName, type RunResult, type SummaryFile, type Target } from "./spec"
import { smokeRun } from "./machine"
import { summarizeRuns } from "./summary"

const machineDescription = async () => {
  const model = (await $`sysctl -n machdep.cpu.brand_string`.nothrow().quiet().text()).trim()

  return `${model}, ${cpus().length} CPUs, ${Math.round(totalmem() / 1024 ** 3)} GB RAM, darwin ${release()}, load average at report time ${loadavg().map((value) => value.toFixed(2)).join(" ")}`
}

// sha256 of the fixture archive each set actually opened; the 30-track archive is not byte-reproducible, so its hash is part of the evidence.
export const fixtureHashes = async (names: readonly FixtureName[]) => Object.fromEntries(await Promise.all(names.map(async (name) => (
  [name, createHash("sha256").update(await readFile(fixtures[name].archive)).digest("hex")]
))))

export const writeSummary = async (outDirectory: string, target: Target, resultsByFixture: ReadonlyMap<FixtureName, readonly RunResult[]>) => {
  const commit = (await $`git rev-parse HEAD`.cwd(root).text()).trim()

  const summary: SummaryFile = {
    measuredAtEpochMs: Date.now(),
    smoke: smokeRun,
    commit,
    machine: await machineDescription(),
    fixtureSha256: await fixtureHashes([...resultsByFixture.keys()]),
    sets: [...resultsByFixture].map(([fixture, results]) => summarizeRuns(target, fixture, results)),
  }

  await writeFile(path.join(outDirectory, `summary-${target}.json`), JSON.stringify(summary, null, 2))
  console.log(JSON.stringify(summary.sets.map((set) => ({ target: set.target, fixture: set.fixture, valid: set.valid, gates: set.zeroGates, medians: Object.fromEntries(Object.entries(set.metrics).map(([name, entry]) => [name, Number(entry.median.toFixed(2))])) })), null, 2))

  return summary
}
