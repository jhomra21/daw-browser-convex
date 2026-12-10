// The product name is a placeholder until the owner decides it; every packaged name derives from this file.
export const productName = "Crossplat DAW"

// Kept from the first name: changing it changes the macOS identity, keychain items and update channel.
export const appBundleId = "dev.jhomra21.browserdaw"

// Electron derives userData (~/Library/Application Support/<this>) from the name set with app.setName,
// so it must not follow productName or existing local projects and settings would appear to vanish.
export const userDataDirectoryName = "daw-browser"

export const releaseRepository = { owner: "jhomra21", name: "daw-browser-convex" }

export const productSlug = productName.replaceAll(" ", "-")

// Versionless so releases/latest/download/<this file> always serves the newest DMG.
export const macDmgFileName = `${productSlug}-arm64.dmg`
