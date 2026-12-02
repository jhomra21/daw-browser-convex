import { createFileRoute } from '@tanstack/solid-router'

import EffectsSection from '~/components/devices/effects-section'
import InstrumentsSection from '~/components/devices/instruments-section'

export const Route = createFileRoute('/devices')({
  head: () => ({
    meta: [
      { title: 'Devices | Browser DAW' },
      { name: 'description', content: 'Explore the built-in effects, instruments, and MIDI tools in Browser DAW.' },
    ],
  }),
  component: Devices,
})

function Devices() {
  return (
    <main class="min-h-screen bg-gradient-to-b from-neutral-950 to-neutral-900 px-4 pb-20 text-neutral-100">
      <header class="mx-auto max-w-6xl pt-16 pb-12">
        <a href="/about" class="text-sm text-neutral-400 hover:text-white">← About</a>
        <p class="mt-8 text-sm uppercase tracking-widest text-neutral-400">The device library</p>
        <h1 class="mt-3 text-4xl font-semibold tracking-tight sm:text-6xl">Shape your sound.</h1>
        <p class="mt-4 max-w-2xl text-neutral-300">Browse the built-in effects and instruments. Open any device for a short guide and the real panel to try.</p>
      </header>
      <EffectsSection />
      <InstrumentsSection />
    </main>
  )
}
