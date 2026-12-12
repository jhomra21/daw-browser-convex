export type ProcessRow = {
  readonly pid: number
  readonly ppid: number
  readonly rssKb: number
  readonly cpuSeconds: number
  readonly command: string
}

// ps prints cumulative CPU as [H:]MM:SS.cc.
export const cpuSeconds = (value: string) =>
  value.split(":").reduce((total, part) => total * 60 + Number(part), 0)

export const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)

  return sorted.length % 2 === 1 ? (sorted[middle] ?? Number.NaN) : ((sorted[middle - 1] ?? Number.NaN) + (sorted[middle] ?? Number.NaN)) / 2
}

export const ownedTree = (rows: readonly ProcessRow[], rootPid: number): ProcessRow[] => {
  const children = Map.groupBy(rows, (row) => row.ppid)
  const result: ProcessRow[] = []
  const pending = [rootPid]

  for (let pid = pending.pop(); pid !== undefined; pid = pending.pop()) {
    const row = rows.find((candidate) => candidate.pid === pid)

    if (row) result.push(row)

    for (const child of children.get(pid) ?? []) pending.push(child.pid)
  }

  return result
}

// Chromium helpers carry --type=; anything else is labelled by its executable name (main process, native audio host).
export const processType = (command: string) =>
  /--type=([\w-]+)/.exec(command)?.[1] ?? command.split(/\s--/)[0]?.split("/").at(-1)?.trim() ?? "unknown"

// With a baseline and window, CPU is the cumulative-cputime delta over the window as a percent of one core.
export const summarize = (tree: readonly ProcessRow[], baseline?: readonly ProcessRow[], windowSeconds?: number) => {
  const byPid = new Map(baseline?.map((row) => [row.pid, row.cpuSeconds]))
  const byType: Record<string, { count: number; rssMb: number; cpuPercent: number }> = {}

  for (const row of tree) {
    const type = processType(row.command)
    const entry = byType[type] ?? { count: 0, rssMb: 0, cpuPercent: 0 }
    const cpuDelta = windowSeconds === undefined ? 0 : (row.cpuSeconds - (byPid.get(row.pid) ?? row.cpuSeconds)) / windowSeconds * 100

    byType[type] = { count: entry.count + 1, rssMb: entry.rssMb + row.rssKb / 1024, cpuPercent: entry.cpuPercent + cpuDelta }
  }

  return {
    processCount: tree.length,
    totalRssMb: tree.reduce((total, row) => total + row.rssKb, 0) / 1024,
    totalCpuPercent: Object.values(byType).reduce((total, entry) => total + entry.cpuPercent, 0),
    byType,
  }
}
