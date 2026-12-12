This is a DAW (Digital Audio Workstation), like Ableton but with a portable core to enable some browser usage, except for VST and other native features. Local first with a cloud/shared project model using convex to power sharing and realtime collaboration. Mediabunny for exporting, reading/writing/decoding/encoding files. Web Audio API for audio engine and dsp processing.
Web Audio API Docs:
https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API#web_audio_api_target_audience
Always follow Ableton UX/UI patterns

## Philosophy
Do not make baseless or empty assumptions. Never say if this works like 'x' or 'y'. Always read source code or up to date docs.
This codebase will outlive you. Every shortcut becomes someone else's burden. Every hack compounds into technical debt that slows the whole team down. 
You are not just writing code, you are shaping the future of this project. The patterns you establish will be copied. The corners you cut will be cut again.

Fight entropy. Leave the codebase better than you found it.
Do not write plausible code, write accurate code backed by the reality of this codebase

## Code Thinking
Review your implementation before stopping. Check whether there is a better or simpler approach whether any redundant code remains, whether duplicate logic was introduced, and whether any dead or unused code was left behind. If you find issues, fix them now; if not, briefly confirm the implementation is clean.
                
Think carefully and only action the specific task I have given you with the most concise and elegant solution that takes into consideration existing code across codebase.
Prefer the most concise and elegant solutions that changes or adds as little code as possible.

## Reference Codebases
Reference these local codebases when designing apis, code, solutions or other programming things:
/Documents/monorepo-new (Fullstack Video Editing Platform/app)[Programming Code]
/Documents/dialkit (Real-time parameter tweaking for React, Solid, Svelte, and Vue) [UI Code]
/Documents/opencode (OpenCode app reference for Solid persistence, app preferences, and product architecture)[Programming Code]
/Documents/solid-primitives (Solid Primitives source and docs, especially storage/persistence primitives)[Library Reference]
/Documents/daw-effect-research (DAW/audio effect implementation reference)[Audio DSP Reference]
/Users/juan/Documents/audiocn-solid (Solid audio meters and visualizers) [UI Code]

If you need to reference external libraries or APIs, use the most up-to-date and reliable sources available with web search or other tools.
If you want to add a new local codebase, ask user and provide repo url.

## Engineering Rules (Non-Negotiable)
- Never run dev server unless you are asked to do so.
- Functional style first: prefer pure functions, immutable updates, explicit inputs/outputs.
- Single responsibility: each function/module should have one reason to change.
- Complexity budget:
  - Target `O(1)` or `O(log n)` where practical.
  - Avoid accidental `O(n^2+)` (nested scans in hot paths).
  - Use `Map`/`Set` for membership and indexing instead of repeated linear lookups.
- Performance footgun policy:
  - Do not introduce `setTimeout`, `setInterval`, `requestAnimationFrame`, or self-rescheduling loops unless explicitly justified in code comments and cleaned up deterministically.
  - No polling loops when event-driven/reactive alternatives exist.
- Avoid hidden side effects: no mutation of shared module state unless clearly documented.

## Code Maintainability
- Two things that make code actually maintainable:
  1. reduce the layers a reader has to trace
  2. reduce the state a reader has to hold in their head

## Code Organization
- Keep app-specific logic organized.
- Prefer composition over inheritance; avoid god-modules.
- Keep adapters thin and deterministic; isolate I/O at boundaries.

## Change Quality Bar
- Keep diffs focused; do not mix refactors with feature behavior changes unless requested.
- Preserve public contracts unless change is intentional and documented.
- Validate before finishing

## Dependencies
- **Bun** - Package manager and runtime
- **SolidJS** - Frontend framework
- **TanStack Solid Query** - Data fetching and state management
- **TanStack Router** - Routing and navigation
- **Hono** - Backend API framework
- **Cloudflare Workers** - Serverless deployment platform
- **Convex** - Database and state management
- **Better Auth** - Authentication and authorization
- **TailwindCSS** - Styling framework
- **TypeScript** - Primary language
- **MediaBunny** - Media management

Solid rules: `AGENTS-solid.md`

### Frontend (SolidJS)
- Use functional components with TypeScript
- Leverage SolidJS reactivity patterns (signals, stores)
- Use `@tanstack/solid-query` for API state management
- Import paths use `~` alias for `./src` directory
- Components should be in `src/components/` with proper organization
- Ableton reference images live at `docs/ableton-ui-reference/` (index in its `README.md`; add more as you need and as you research). Follow Ableton's layout and UX patterns, not its colors or styling; keep our current theme.

### Backend (Hono + Cloudflare Workers)
- API routes in `api/index.ts` using Hono framework
- Proper error handling with JSON responses
- Type Cloudflare bindings appropriately

### Control and automation boundaries
- Treat [`docs/control-platform.md`](docs/control-platform.md) and
  [`docs/agent-control.md`](docs/agent-control.md) as the current control and
  automation references; the canonical project catalog is the authority.
- Public project control is limited to discovery, capabilities, snapshots,
  preview, approval, keyed commit, history, and recoveries. Do not add
  convenience mutation tools or raw store access.
- Discover capabilities before constructing actions. Capabilities and
  snapshots are canonical V2; mutation, history, and recovery envelopes remain
  V1 compatibility contracts.
- Use preview, then request approval when preview requires it, then commit with
  a stable idempotency key, and re-observe with a fresh snapshot.
- On a revision conflict, discard the stale plan, fetch a fresh canonical
  snapshot, rebuild the action references and request, preview again, and only
  then commit. Do not retry a stale request unchanged.
- `project.current` is desktop-only. Cloud project discovery uses
  `project.list`; desktop host/runtime IDs are a separate runtime boundary.
- Runtime operations are not project semantic actions. Keep host status,
  transport, diagnostics, import/export, and VST discovery/parameter reads in
  the desktop protocol catalog.
- Capability discovery is local-only for local project capabilities; never
  infer local-only actions from cloud capabilities or from a desktop runtime
  ID.
- Native VST3 worker isolation is a crash/availability boundary, not a
  malicious-code sandbox. Preserve the trust, scanner, fingerprint, state, and
  packaged-artifact gates documented in [`docs/native-vst3.md`](docs/native-vst3.md).
- For operation schemas, action inventory, references, recovery expiry,
  transports, and VST boundaries, use the linked skills in `.factory/skills/`
  and the detailed docs rather than duplicating contracts in guidance.

### Styling
- Use TailwindCSS v4 with Vite plugin
- Prefer utility classes over custom CSS
- Use `@kobalte/core` for accessible UI components
- Leverage `class-variance-authority` for component variants

### TypeScript
- Never typecast. Never use `as`
- Use strict TypeScript configuration
- Prefer `type` over `interface` for object shapes
- Use proper typing for Cloudflare Workers environment
- Export default for main components/modules

### File Organization
- Components in `src/components/`
- Utilities in `src/lib/`
- API handlers in `api/`
- Use descriptive file names with proper extensions (.tsx, .ts)

### Naming Conventions
- PascalCase for components and types
- camelCase for functions and variables
- kebab-case for file names when appropriate
- Descriptive names that indicate purpose

## Development Workflow
- Build with `bun run build`
- Run tests with `bun run test <paths>`, which passes `--conditions=browser`. A bare `bun test` resolves Solid's server build and many suites fail; bunfig.toml cannot set export conditions, so call `bun --conditions=browser test <paths>` when not going through the script.
- Run `bun run ci` before opening or merging a PR. It runs lint, typecheck, the wasm build, the tests per directory (browser tests excluded) and the native core tests, stops at the first failure, and prints each step's wall time. Needs CMake and Emscripten on PATH.

### Consumer-shaped APIs
If a helper or component has one real consumer, shape its API around that call site instead of making it look generically reusable.

Rules:
- Prefer passing parent context directly over exploding it into many small props/accessors.
- Return domain-grouped objects instead of long flat lists of handlers and state.
- Hide target-specific plumbing, normalization, and bookkeeping inside the helper.
- Do not keep re-export surfaces or generic-looking types unless multiple consumers actually need them.
- Only generalize after a second real consumer proves the abstraction.

### Explicit UI and Static Content
Prefer dumb, explicit code for static UI. Do not turn plain JSX into a data model unless the content is truly dynamic or reused in multiple places.

Rules:
- For static pages and marketing UI, write the content inline in JSX.
- Do not create typed data arrays or config objects just to map static content into components.
- If markup repeats, extract a small wrapper component for the repeated shell instead of introducing a data structure.
- Prefer component extraction over class-string extraction.
- Do not create `const ...Class = "..."` helpers or style modules for one-off UI.
- Keep classes at the callsite unless a small wrapper component makes the file clearly easier to read.
- Prefer files that can be read top-to-bottom without chasing helper abstractions.
- Default to the most local and obvious solution, even if it is slightly longer.
- Suggest abstractions when local solutions are too long

Bad:
- `type Feature = ...`
- `const features = [...]`
- `features.map(...)` for static page content
- extracting class strings into JS constants instead of extracting a small component

Good:
- inline static JSX content
- small wrapper components for repeated layout/chrome
- explicit props for real repeated structure
- local code that stays easy to scan and edit
