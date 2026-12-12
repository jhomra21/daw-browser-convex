#!/usr/bin/env bun
// bun run perf:gate -- --before <dir with summary-*.json> --after <dir with summary-*.json>
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { compareSummaries } from "./gate"
import { argumentValue, summaryFile } from "./spec"

const readSummaries = async (directory: string) => {
  const names = (await readdir(directory)).filter((name) => /^summary-.*\.json$/.test(name))

  if (names.length === 0) throw new Error(`No summary-*.json in ${directory}`)

  return Promise.all(names.map(async (name) => summaryFile.parse(JSON.parse(await readFile(path.join(directory, name), "utf8")))))
}

const before = path.resolve(argumentValue("--before", ""))
const after = path.resolve(argumentValue("--after", ""))
const result = compareSummaries(await readSummaries(before), await readSummaries(after))

for (const row of result.rows) console.log(`${row.pass ? "PASS" : "FAIL"} ${row.target}/${row.fixture} ${row.metric}: before ${row.before.toFixed(1)} after ${row.after.toFixed(1)} (${(row.ratio * 100).toFixed(0)}%)`)

for (const failure of result.failures) console.log(`FAIL ${failure}`)

console.log(result.pass ? "perf:gate PASS" : "perf:gate FAIL")

process.exit(result.pass ? 0 : 1)
