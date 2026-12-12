#!/usr/bin/env bun
// Per-thread busy/total sample counts and top self frames from a macOS `sample` report.
// Usage: bun tools/performance/profile/summarize-sample.ts <sample.txt> [threads=6]
// Module marker: keeps top-level names out of the global scope.
export {}

const lines = (await Bun.file(Bun.argv[2] ?? "").text()).split("\n")
const limit = Number(Bun.argv[3] ?? "6")
const idle = ["mach_msg", "kevent", "__ulock_wait", "__psynch_cvwait", "semaphore_wait", "__workq_kernreturn", "__select", "poll", "__semwait", "__psynch_mutexwait", "_pthread_cond_wait", "__sigwait", "read", "__read_nocancel", "_dispatch_workloop_worker_thread"]
const start = lines.findIndex((line) => line.startsWith("Call graph:")) + 1
const end = lines.findIndex((line) => line.startsWith("Total number in stack"))

type Thread = { name: string; total: number; nodes: { depth: number; count: number; name: string }[] }

const threads: Thread[] = []

for (const line of lines.slice(start, end)) {
  const match = /^(\s*[+!:| ]*)(\d+) (.*)$/.exec(line)

  if (!match) continue
  const depth = match[1]!.length
  const count = Number(match[2])
  const name = match[3]!

  if (name.includes("Thread_") && depth <= 6) threads.push({ name: name.trim().slice(0, 70), total: count, nodes: [] })
  else threads.at(-1)?.nodes.push({ depth, count, name })
}

const summaries = threads.map((thread) => {
  const self = new Map<string, number>()
  thread.nodes.forEach((node, index) => {
    let childSum = 0
    const next = thread.nodes[index + 1]

    if (next && next.depth > node.depth) {
      for (let cursor = index + 1; cursor < thread.nodes.length && thread.nodes[cursor]!.depth > node.depth; cursor += 1) {
        if (thread.nodes[cursor]!.depth === next.depth) childSum += thread.nodes[cursor]!.count
      }
    }

    const own = node.count - childSum

    if (own > 0) { const key = node.name.replace(/\s+\(in .*/, "").slice(0, 80); self.set(key, (self.get(key) ?? 0) + own) }
  })
  const busy = [...self].filter(([key]) => !idle.some((prefix) => key.startsWith(prefix))).sort((a, b) => b[1] - a[1])

  return { thread, busy, busyTotal: busy.reduce((sum, [, count]) => sum + count, 0) }
}).sort((a, b) => b.busyTotal - a.busyTotal).slice(0, limit)

for (const { thread, busy, busyTotal } of summaries) {
  console.log(`${busyTotal} / ${thread.total} busy  ${thread.name}`)

  for (const [key, count] of busy.slice(0, 6)) console.log(`    ${count} ${key}`)
}
