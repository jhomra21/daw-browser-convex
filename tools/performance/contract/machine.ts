import { loadavg } from "node:os"
import { $ } from "bun"
import { cpuSeconds, ownedTree, processType, type ProcessRow } from "../baseline/stats"
import { readFootprintBytes } from "./footprint"

export const maximumLoadAverage = 1

export const assertQuietMachine = (oneMinuteLoad: number) => {
  if (oneMinuteLoad > maximumLoadAverage) {
    throw new Error(`Refusing to measure: 1-minute load average is ${oneMinuteLoad.toFixed(2)} (limit ${maximumLoadAverage}). Stop builds, test suites and other agent sessions and retry.`)
  }

  return oneMinuteLoad
}

// PERF_SMOKE=1 skips the refusal so the harness itself can be debugged on a busy machine; such output is marked smoke and the gate rejects it.
export const smokeRun = Bun.env.PERF_SMOKE === "1"

const currentLoad = () => loadavg()[0] ?? Number.POSITIVE_INFINITY

// The previous run's own processes keep the 1-minute average up for a minute or two, so a run waits (harness polling) up to
// maxWaitMs for the average to fall to the limit, then refuses and says what the load was.
export const quietLoadAverage = async (maxWaitMs = 600_000) => {
  const startedAt = performance.now()

  while (!smokeRun && currentLoad() > maximumLoadAverage && performance.now() - startedAt < maxWaitMs) await Bun.sleep(5000)

  return smokeRun ? currentLoad() : assertQuietMachine(currentLoad())
}

export const readProcessRows = async (): Promise<ProcessRow[]> => {
  const output = await $`ps -axo pid=,ppid=,rss=,time=,command=`.text()

  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)

    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpuSeconds: cpuSeconds(match[4] ?? ""), command: match[5] ?? "" }] : []
  })
}

export type ProcessFootprint = { pid: number; type: string; footprintMb: number }

// phys_footprint of every process in the tree rooted at rootPid; processes that exit between ps and footprint are skipped.
export const readTreeFootprints = async (rootPid: number): Promise<ProcessFootprint[]> => {
  const tree = ownedTree(await readProcessRows(), rootPid)

  const sizes = await Promise.all(tree.map(async (row) => ({ row, bytes: await readFootprintBytes(row.pid) })))

  return sizes.flatMap(({ row, bytes }) => bytes === null ? [] : [{ pid: row.pid, type: processType(row.command), footprintMb: bytes / 1024 ** 2 }])
}

export const sumFootprintMb = (processes: readonly ProcessFootprint[]) => processes.reduce((total, entry) => total + entry.footprintMb, 0)

export const footprintMbOfType = (processes: readonly ProcessFootprint[], type: string) => sumFootprintMb(processes.filter((entry) => entry.type === type))

// CPU time delta of every process in the tree over one window, as a percent of one core; a process that started inside the window counts from zero.
export const cpuPercentByType = (start: readonly ProcessRow[], end: readonly ProcessRow[], windowSeconds: number) => {
  const before = new Map(start.map((row) => [row.pid, row.cpuSeconds]))
  const byType: Record<string, number> = {}

  for (const row of end) {
    const type = processType(row.command)

    byType[type] = (byType[type] ?? 0) + (row.cpuSeconds - (before.get(row.pid) ?? 0)) / windowSeconds * 100
  }

  return { byType, total: Object.values(byType).reduce((total, value) => total + value, 0) }
}
