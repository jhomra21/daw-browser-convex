import { expect, test } from "bun:test"
import createFuzzHost from "./ae-08-processor-state-fuzz-host"
import createWaiterLedger from "./ae-08-processor-state-fuzz-hook-waiters"
import { initialContent } from "./ae-08-processor-state-fuzz-oracle"

// A flush or preview refused for a target that native's graph does not carry cannot reach native: its settlement belongs to
// the ending incarnation, so the ledger records it as cancelled instead of judging it a lost edit in the live domain.
test.each(["flush", "preview"])("hook waiters: a %s refused while native carries no target settles cancelled in the ending incarnation", async (name) => {
  const failures: string[] = []
  const host = createFuzzHost(() => {}, undefined, false, () => {}, () => {}, true)

  const ledger = createWaiterLedger({ h: host, record: () => {}, fail: (invariant, detail) => { failures.push(`${invariant} ${detail}`) },
    checked: () => {}, desired: () => initialContent, prepared: () => true })

  const settlement = Promise.resolve({ state: "refused", reason: "stale" })
  const waiter = ledger.watch(name, settlement)

  await settlement
  ledger.refuse(waiter)
  ledger.checkRejections()

  expect(host.nativeFields(host.active).gain).toBeNull()
  expect(ledger.rejectionClasses).toEqual([{ id: waiter.id, name, classification: "cancelled", domain: "ending-incarnation" }])
  expect(failures).toEqual([])
})
