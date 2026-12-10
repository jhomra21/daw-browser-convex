import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { appBundleId, macDmgFileName, productName, productSlug, userDataDirectoryName } from "./product"

test("names the product Crossplat DAW and derives the packaged names from it", () => {
  expect(productName).toBe("Crossplat DAW")
  expect(productSlug).toBe("Crossplat-DAW")
  expect(macDmgFileName).toBe("Crossplat-DAW-arm64.dmg")
})

test("keeps the macOS identity and the user data folder independent of the product name", () => {
  expect(appBundleId).toBe("dev.jhomra21.browserdaw")
  expect(userDataDirectoryName).toBe("daw-browser")
})

test("the static share tags in index.html use the product name", async () => {
  const html = await readFile(new URL("../../index.html", import.meta.url), "utf8")
  expect(html).toContain(`<meta property="og:title" content="${productName}" />`)
  expect(html).toContain(`content="${productName} screenshot"`)
  expect(html).not.toContain("Browser DAW")
})
