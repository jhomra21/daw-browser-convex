import { $ } from "bun"
import { cpuSeconds, ownedTree, summarize, type ProcessRow } from "./stats"

const readRows = async (): Promise<ProcessRow[]> => {
  const output = await $`ps -axo pid=,ppid=,rss=,time=,command=`.text()

  return output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)

    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), rssKb: Number(match[3]), cpuSeconds: cpuSeconds(match[4] ?? ""), command: match[5] ?? "" }] : []
  })
}

// Opt-in recorder for the Electron baseline: startup stamps, RSS after the fixture opens, and a CPU/RSS window while playing.
export const createElectronBaselineProbe = (outPath: string, appPid: number) => {
  const spawnedAt = performance.now()
  const marks: Record<string, number> = {}
  const snapshots: Record<string, ReturnType<typeof summarize>> = {}
  const tree = async () => ownedTree(await readRows(), appPid)

  return {
    mark: (name: string) => { marks[name] = performance.now() - spawnedAt },
    snapshot: async (name: string) => { snapshots[name] = summarize(await tree()) },
    // Single fixed window; CPU is the cputime delta across it, not a sampled loop.
    hold: async (seconds: number) => {
      const start = await tree()
      const startedAt = performance.now()

      await Bun.sleep(seconds * 1000)

      const windowSeconds = (performance.now() - startedAt) / 1000

      snapshots.playing = summarize(await tree(), start, windowSeconds)
      await Bun.write(outPath, JSON.stringify({ startupMs: marks, windowSeconds, snapshots }, null, 2))
    },
  }
}
