import { expect, test } from "bun:test"
import { prepareRendererClose } from "./renderer-close-preparation"

test("a page with no timeline attached has nothing to flush, so closing it is prepared", async () => {
  expect(await prepareRendererClose(undefined)).toEqual({ flushed: true })
})

test("an attached timeline decides whether the close is prepared", async () => {
  expect(await prepareRendererClose(async () => ({ flushed: true }))).toEqual({ flushed: true })
  expect(await prepareRendererClose(async () => ({ flushed: false }))).toEqual({ flushed: false })
})

test("an attached timeline that throws is a failed preparation, not a prepared one", async () => {
  await expect(prepareRendererClose(async () => { throw new Error("flush refused") })).rejects.toThrow("flush refused")
})
