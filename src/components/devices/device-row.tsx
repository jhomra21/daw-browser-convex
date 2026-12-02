import { createSignal, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'

import DevicePlayground from '~/components/devices/device-playground'

// One labelled part of a device guide.
export function GuidePart(props: { title: string; children: JSX.Element }) {
  return (
    <div>
      <h4 class="text-xs font-semibold uppercase tracking-wider text-neutral-300">{props.title}</h4>
      <p class="mt-2 text-sm leading-6 text-neutral-400">{props.children}</p>
    </div>
  )
}

// A collapsed row with the device thumbnail; expanding it shows the guide and mounts the real panel.
export default function DeviceRow(props: { id: string; title: string; description: string; children: JSX.Element }) {
  const [expanded, setExpanded] = createSignal(false)

  return (
    <article id={props.id} class="overflow-hidden border border-neutral-800 bg-neutral-900/60">
      <button
        type="button"
        aria-expanded={expanded() ? 'true' : 'false'}
        aria-controls={`${props.id}-details`}
        onClick={() => {
          setExpanded((value) => !value)
        }}
        class="flex w-full flex-col gap-4 p-4 text-left hover:bg-neutral-800/50 sm:flex-row sm:items-center"
      >
        <img
          src={`/devices/${props.id}.png`}
          alt={`${props.title} device panel`}
          class="h-32 w-full shrink-0 border border-neutral-800 bg-neutral-950 object-contain p-2 sm:w-72"
          loading="lazy"
        />
        <span class="min-w-0">
          <span class="block text-lg font-semibold text-neutral-100">{props.title}</span>
          <span class="mt-1 block text-sm text-neutral-400">{props.description}</span>
        </span>
        <span class="ml-auto hidden text-sm text-neutral-500 sm:block">{expanded() ? '−' : '+'}</span>
      </button>
      <Show when={expanded()}>
        <div id={`${props.id}-details`} class="border-t border-neutral-800 p-5" data-device-details={props.id}>
          <div class="grid max-w-5xl gap-6 md:grid-cols-3">{props.children}</div>
          <div class="mt-5 overflow-x-auto border border-neutral-800 bg-neutral-950">
            {/* The marketing pages are dark whatever the visitor's system theme, so the panels are pinned to the dark theme. */}
            <div data-device-playground={props.id} data-kb-theme="dark" class="dark mx-auto flex w-max bg-neutral-950 p-4">
              <DevicePlayground id={props.id} />
            </div>
          </div>
        </div>
      </Show>
    </article>
  )
}
