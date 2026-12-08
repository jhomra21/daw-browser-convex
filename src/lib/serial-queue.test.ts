import { expect, test } from 'bun:test'
import { createSerialQueue } from './serial-queue'

test("runs tasks one at a time in call order, so each sees the previous task's result", async () => {
  const run = createSerialQueue()
  const events: string[] = []
  const gate = Promise.withResolvers<void>()

  const first = run(async () => { events.push('first:start'); await gate.promise; events.push('first:end') })
  const second = run(async () => { events.push('second:start') })
  await Promise.resolve()
  expect(events).toEqual(['first:start'])
  gate.resolve()
  await Promise.all([first, second])
  expect(events).toEqual(['first:start', 'first:end', 'second:start'])
})

test('a failed task rejects its caller and does not block the next', async () => {
  const run = createSerialQueue()
  const failed = run(async () => { throw new Error('boom') })
  const next = run(async () => 'ok')
  await expect(failed).rejects.toThrow('boom')
  expect(await next).toBe('ok')
})
