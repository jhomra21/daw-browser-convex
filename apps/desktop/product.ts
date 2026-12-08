// The product name is a placeholder until the owner decides it; every packaged name derives from this file.
export const productName = "Browser DAW"
export const appBundleId = "dev.jhomra21.browserdaw"
export const releaseRepository = { owner: "jhomra21", name: "daw-browser-convex" }

export const productSlug = productName.replaceAll(" ", "-")

// Versionless so releases/latest/download/<this file> always serves the newest DMG.
export const macDmgFileName = `${productSlug}-arm64.dmg`
