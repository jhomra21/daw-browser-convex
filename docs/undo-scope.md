# Undo scoped to the individual: analysis and plan

Read-only research at origin/master (6ba3126e4, read through a detached worktree at /tmp/undo-research). Nothing in the main checkout was touched. Line numbers are at that commit.

## 0. Summary

- **The stacks are already per person.** Each (project, user) scope has its own UndoManager (src/hooks/useTimelineHistory.ts:144-190), and entries only come from that client's own writes. A collaborator's action never appears in your stack, so "undo only pops what I did" already holds.
- **The rule is broken in what an undo writes, not in what it pops.** Almost every entry replays an absolute snapshot (the "from" or "to" side) with no check that the live value is still the one you wrote. That overwrites a collaborator's later change, often at a coarser grain than the thing you edited: a whole effect params object, a whole automation lane, a whole clip timing, a whole routing.
- **Redo has the same flaw, and it is the one Figma names.** Redo writes the stored "to" value after a collaborator may have changed it since your undo.
- **The best existing patterns in the codebase:**
  - name-entry.ts:22-24 and locator-entry.ts:13-23 write only if the stored value is still what the entry expects, through the control path with a revision check.
  - tempo-entry.ts:24-26 does the same for tempo.
  - exec.ts:202-205 does a send-level partial write for track routing.
  - exec.ts:406-431 writes only the changed MIDI note fields.
  - clips.ts:1908 limits clip-delete recoveries to the actor who deleted.
- **The over-conservative path is the server recovery drift check.** It refuses the whole undo when a collaborator touched one trimmed neighbour or one automation lane (controlRecovery.ts:1361-1399, docs/tempo.md:28).

Proposed rule, in one line: **a replay writes a property only if the live value still equals the value this entry last wrote on that property. Otherwise it skips that property and tells the user. Deleted things come back next to other people's work and never trim or move it.**

---

## 1. Inventory and classification

Key:
- (a) already only touches the user's own changes
- (b) clobbers someone else's change
- (c) refuses when it could safely apply the user's part
- (d) unclear or not fully verified

"Absolute" means the replay writes the entry's stored value with no compare against live state. Persistence helpers live in src/lib/undo/history-persistence.ts (hp:) and track-mix-history-persistence.ts (mix:). Dispatcher: exec.ts:945-981.

| Entry type | Undo and redo today (file:line) | With a collaborator change in between | Class |
|---|---|---|---|
| section-edit (split, consolidate, paste) | exec.ts:756-802. Cloud clip-only sections go through section-atomic.ts:193-281 and convex/clipSectionEdit.ts:30-122 as one transaction. Otherwise children replay one by one with compensation on error. | Child rules apply (clip-create, clip-delete, clip-timing). The transaction is all-or-nothing, so one conflicting child blocks the rest or clobbers. The timing write is absolute (section-atomic.ts:151-177). | b, with c semantics when it throws |
| control-range-delete | Undo: recovery.restore through control with expectedRevision and a retry (exec.ts:612-668). Server: controlRecovery.ts:1339-1450. Redo: preview, approval and commit (exec.ts:670-754). | Clips the delete trimmed or split must still match a digest, or "Recovery state has drifted" (controlRecovery.ts:1361-1367, 1371-1381). Automation must match too (1383-1399). A collaborator's **new clip inside the range is not checked**: deleted clips are re-inserted at their original place (1420-1436), so they **overlap alongside** it. The collision check only looks at the original clip ids (1349-1354). | c for drift, a for adds. Redo is d. |
| clip-create | Undo removes the clip by id (exec.ts:804-824, hp:762-800). Redo recreates it (825-840). | Undo deletes the clip even if a collaborator moved or edited it since. Nothing compares live to the snapshot. | b (mild) |
| clip-delete | Undo restores from a server recovery (exec.ts:460-602). Server: clips.ts:1901-2022. Redo removes the recreated clips (exec.ts:842-875). | Undo is **user-scoped**: recovery.actorUserId must equal the caller (clips.ts:1908). It restores at the original position with **no overlap check**, so it lands alongside. It is rejected if the track is gone with no historyRef replacement (1929-1948), or locked by another user (1948). Redo deletes the recreated clip even if a collaborator edited it. | a (undo), b-mild (redo) |
| clips-move | Absolute from or to {track, startSec} through clips.moveMany (exec.ts:877-892, hp:956-982, clips.ts:1037-1102). | Undo moves the clip back even if a collaborator moved it. The server has no compare. A clip they deleted gives a "not found" failure. | b |
| clip-timing (resize, trim, gain, warp, fades) | Whole-timing absolute write: startSec, duration, offsets, fades, gain, warp (exec.ts:373-386, hp:817-876, clips.ts:334-356). | Undoing a resize also resets startSec, fades and gain to your old values, so it clobbers a collaborator's later move or fade on the same clip. | b |
| clip-fades | Absolute fades (exec.ts:397-404, hp:907-931). | Same-property overwrite. | b |
| clip-audio-warp | Absolute warp object (exec.ts:388-395, hp:878-905). | Overwrite. | b |
| clip-color | Absolute (exec.ts:449-458). | Overwrite. | b |
| clip-midi-notes | Per-note ops that write only changed fields (exec.ts:406-447). The server applies them as clip.midi.set against a fresh snapshot (editor-persistence.ts:204-239, 351-359). | Different fields or different notes survive. A collaborator's change to the **same field** of the same note is overwritten. A note a collaborator **deleted** makes an update throw MidiEditorConflictError (editor-persistence.ts:235-237), which fails the **whole entry**. | b (same field), c (removed note) |
| track-create | Undo deletes the track (exec.ts:894-908, hp:802-815). | Deletes the track **and any clips a collaborator added to it**. | b (strong) |
| track-clip-create | Same, plus the clip (track-entry-executors.ts:257-338). | Same as track-create. | b (strong) |
| track-delete | No recovery id. Undo **recreates new rows from the snapshot** (track-entry-executors.ts:381-531). Redo removes the track. | Undo mostly restores alongside. Inbound routing merge (499-515): mergeTrackRouting takes the snapshot's output target over the live one (244-255). Redo deletes whatever is on the track now, including a collaborator's clips. | a (undo, mostly), b (routing merge, redo) |
| track-volume, track-pan, track-mute, track-solo | Absolute (exec.ts:155-186, mix:59-112). Scope local or shared is chosen at push (useTimelineMixerController.ts:152, 205). | **shared**: clobbers a collaborator's later mix change. **local**: per-user, so it never touches others. | a (local), b (shared) |
| track-routing | Cloud sole-send changes write only that send (exec.ts:201-209). Otherwise the whole routing is written. | The "equal" shortcut compares the entry's own two sides, not live state (202). So a collaborator's change to that same send, or to the output target, is overwritten. | b (partly) |
| track-color, track-color-cascade | Absolute (exec.ts:213-246, hp:234-271). | Overwrite. | b |
| track-group, track-ungroup | exec.ts via track-entry-executors.ts:52-242. Group undo removes the group track and resets children's group and output. Ungroup undo uses the server op tracks.restoreUngroup (hp:384-461). | Children a collaborator moved into the group are reset. I did not read the server op's own guards. | b / d |
| track-reorder | Writes every track's index (exec.ts:248-281). | Reorders a collaborator's tracks too. | b |
| effect-params | **Whole params object** from or to, for the instance (exec.ts:336-363, hp:641-711). | Undoing a knob tweak resets **every other param** of that device to its old value. This is the biggest clobber surface. | b (strong) |
| automation-envelope-change | **Whole envelope** (all points) before or after, or delete (exec.ts:365-371, hp:713-760). | Overwrites or deletes a lane a collaborator edited. | b (strong) |
| locator-change | Undo of an update writes "to" if the locator exists, with no compare to the value you set (locator-entry.ts:13-23). A missing locator makes an update a no-op. | A collaborator's rename or move is overwritten. | b (update), a (restore) |
| name-change | Writes only if the stored name equals the expected one (name-entry.ts:22-24). | Skips silently. **This is the target pattern.** | a, but silent |
| tempo-change | Writes only if the current bpm equals the expected one (tempo-entry.ts:24-26). | Skips silently. | a, but silent |
| midi-mapping-change | Absolute (midi-mapping-entry.ts:14-21). | Overwrites. | b |
| device-delete | Undo: recovery.restore. Redo: removeDevice by instance id (device-delete-entry.ts:79-100). | Undo is refused on a collision (controlRecovery.ts:840-846). Redo removes the device even if a collaborator edited it. Recovery is not checked against the actor (see 1.2). | c (undo), b-mild (redo) |
| track-freeze-change | Writes the stored freeze record through control (track-freeze-entry.ts:42-80). | The server refuses if the locked inputs changed. | d |
| track-flatten, track-flatten-cloud, track-bounce, track-bounce-cloud | Whole-state apply or server unflatten (track-flatten-entry.ts:9-52). | Whole-track state. Not analysed deeply. | d |

### 1.1 Range delete in detail

The restore path is controlRecovery.ts:1339-1450:
1. Every deleted clip's original id must be absent, or the restore throws "collides" (1349-1354).
2. Every **trimmed survivor** must match its stored after-digest. The digest is by beat when the recovery recorded a tempo (range-recovery-tempo.ts:17-27, docs/tempo.md:28). A mismatch throws "drifted" (1361-1367).
3. Every **split-created half** must match its digest and ownership digest, and must still be on a selected track (1371-1381).
4. Every automation lane the delete trimmed must match its digest (1383-1399).
5. Only then does it delete the halves, patch the survivors back to their "before" state, re-insert the deleted clips and restore the automation points (1401-1449).

What this means:
- A collaborator **adds a clip inside the range**: nothing checks this. Undo succeeds and restores the original clips next to the new one, so they overlap. Restore never trims or moves their clip (restore alongside).
- A collaborator **moves, trims or deletes a trimmed survivor**: the whole undo is refused (c). The user gets "The project changed after this step, so it can't be undone." (failure-reason.ts:16-19, 47-49). The untouched clips could be restored safely.
- A collaborator **edits a trimmed automation lane**: same refusal (c).

### 1.2 One adjacent gap

The control path's loadRecovery only checks project, consumed and expiry (controlRecovery.ts:794). It does not check that the actor is the one who captured the recovery. The client only holds ids from its own deletes, so this is not reachable from the UI. For a hard "individual" guarantee on the control path it is worth a server check, but it is not required for the rule.

---

## 2. How other editors scope undo (sources)

- **Figma** (https://www.figma.com/blog/how-figmas-multiplayer-technology-works/, "Implementing undo"): per property, last writer wins. Figma states the principle: "if you undo a lot, copy something, and redo back to the present \u2026 the document should not change." Single-player redo ("put back what I did") may overwrite what others did next, so **an undo modifies the redo history at the time of the undo, and a redo modifies the undo history at the time of the redo.** Deleted objects are not kept on the server. They live in the deleting client's undo buffer, and that client restores all properties on undo.
  - Third-party summaries say a \u2318Z "won't bring back a frame a teammate deleted or moved" and that a collaborator's edits "sit completely outside" your stack. These are secondary sources (wpdean.com, figmaplugins.co). I did not find Figma help-centre text with that exact wording.
- **Google Docs:** I did not find an authoritative statement. The Docs help thread I found was not conclusive. I do not rely on it.
- **Ableton:** Live has no multi-user undo (Link syncs tempo and phase only). I did not verify an "Ableton trims the clip underneath" rule. The Arrangement manual text I fetched (https://www.ableton.com/en/live-manual/12/arrangement-view/) does not state it. A forum post says dropping or resizing in Arrangement overwrites. In **this codebase** the server never trims on move, create or restore. The client avoids overlap by nudging the start (src/lib/clip-drag-placement.ts:147-151, calcNonOverlapStart), and convex/clips.ts has no trim logic outside split and consolidate. So "a restore trims a collaborator's clip" would be new behaviour and would violate the rule. Please treat any Ableton overlap claim as unverified.

---

## 3. Proposed semantics

### 3.1 Principle

Every entry already knows two values per property: **from** (before my edit) and **to** (what I wrote). Treat the live value as one of three states.

| Live value on property P | Undo | Redo |
|---|---|---|
| equals "to" (my write still stands) | write "from" | n/a |
| equals "from" (already there) | no-op, counted as applied | no-op, counted as applied |
| anything else (someone changed it) | **skip P**, their value wins | n/a |

Redo is the mirror image: write "to" only if the live value equals "from". This is the Figma principle without having to rewrite stacks: undo then redo cannot change anyone else's work.

- Compare in the right unit: beats for beat-following clips, locators and automation points (the entry is already retempoed before replay, tempo-replay.ts:133-143), a small epsilon for floats, and a canonical form for params objects.
- Skip per property, not per entry. Resizing and moving are different properties, so a collaborator moving the clip does not stop you undoing your resize.
- For params objects (effect-params, automation) diff **from vs to** to find the keys this entry changed, then write only those keys. A collaborator's other knobs and other points stay.

### 3.2 Per type decisions

| Case | Decision |
|---|---|
| Deleted clip, deleted track, deleted device restored by undo | **Restore alongside, never trim or move others.** A restore is not "placing". Overlap is already representable, and the rule forbids touching other people's clips. If the user wants it moved, they move it. |
| Restore target track was deleted by someone else | Refuse that item with "Something this step needs was deleted." (failure-reason.ts:50). Do not recreate their deleted track. |
| Undo of a create (clip, track) when the object has since been edited by others | Compare live to the created snapshot. Same: delete. Different: **skip and keep the object**, with a notice. For a track, also skip if it holds clips that are not in the entry. |
| Redo of a delete | Same compare, applied to the object being re-deleted. |
| Range delete undo | Restore each deleted clip. Revert each trimmed survivor only if its digest still matches. Skip survivors and lanes that drifted. A partial restore plus a notice replaces the all-or-nothing refusal. |
| MIDI notes | Skip a note that a collaborator deleted. Skip a field a collaborator changed. Apply the rest. |
| Fully skipped entry | Drop it from both stacks (a redo of it would skip too). One key press is still one step. Do not auto-advance. |
| Partially applied entry | Apply, move it to redo as usual, and show a notice listing what was skipped. |
| Same entry, two collaborators | Last live value wins by the compare. No author tracking is needed. |

### 3.3 What the user sees

- Fully refused (nothing safe to write): keep the existing blocking "Undo failed" dialog (useTimelineHistory.ts:511-516) with reasons from failure-reason.ts. Add one reason: "Everything this step changed was edited by someone else, so there is nothing of yours to undo."
- Partial success: a **non-blocking** notice. The current notify is a blocking app message (Timeline.tsx:238-240). I found no toast library in package.json, so this needs a small new notice surface, or an interim reuse of the same dialog, which is worse UX. Copy example: "Undone. Left as is, because someone else changed it: clip position."
- Never name who changed it (no authorship data exists today).

### 3.4 Atomicity: where the compare happens

- **Control-path entries** (locator, name, tempo, mapping, device delete, range delete, freeze) already do snapshot, build action, preview, commit with expectedRevision, and rebuild once on conflict (project-control-commit.ts:8-29). The compare happens inside "build action from snapshot", which is **race-free without a deploy**. Control actions exist per property: clip.move, clip.timing.set (duration, gain, fades, offsets), clip.fades.set, clip.audioWarp.set, clip.color.set, track.mix.set, track.color.set, automation.set, effect.upsert (packages/control/src/actions.ts). Moving more entries onto this path gives the compare without server changes.
- **Direct Convex mutations** (moveMany, setTiming, setVolume, setMix, tracks.remove, clips.removeMany) have no compare. A client-side check against the synced rows leaves a short race window. Close it later by adding an optional "expected" argument server-side (this is the only deploy step).

---

## 4. Phased plan

Write the failing test first in each PR. Per your rules, prefer E2E-style tests that drive execUndo and execRedo against two simulated clients and leave a repeatable artifact, with a small unit test only for the pure compare helpers.

Existing templates: name-entry.test.ts, locator-entry.test.ts, track-send-history.test.ts, range-delete-tempo.test.ts, packages/control-core/src/range-recovery-tempo.test.ts, convex/controlRangeRecoveryTempo.test.ts.

### Phase 0: replay outcome contract (no behaviour change). Client only, no deploy.
- Add a result to the replay: { applied, skipped: string[] }. The apply functions at exec.ts:945-981 return it. Dispatcher and useTimelineHistory.ts:322-516 pass it up.
- Add the non-blocking notice and the new failure reason (failure-reason.ts).
- Tests first: a replay that applies nothing consumes the entry and does not move it to redo; a partial one moves it to redo and emits a notice; existing behaviour unchanged for fully applied entries.
- Touches: exec.ts, useTimelineHistory.ts, manager.ts, failure-reason.ts, Timeline.tsx (wiring).
- Certification-watched keys: src/components/Timeline.tsx, only if the notice is wired there.
- Risk: low. Many entry tests assert void returns, so change the type carefully.

### Phase 1: control-path entries, silent skips become notices. Client only.
- Types: name-change, tempo-change, locator-change (add the compare to the update path, locator-entry.ts:18), midi-mapping-change (add the compare), device-delete redo.
- Tests first: collaborator renames a locator, my undo leaves it and notices; same for mapping update; tempo already passes, add the notice assertion.
- Risk: low. These already run through commitProjectAction.

### Phase 2: per-property clip replays. Client only (race window accepted for now).
- Types: clips-move, clip-timing, clip-fades, clip-audio-warp, clip-color, section-edit timing children.
- Split clip-timing's whole write into per-field writes (startSec and track, duration, fades, gain, warp, offsets), each guarded by the live-equals-"to" check. Prefer control actions (clip.move, clip.timing.set) so the check and the write share a revision.
- Tests first: collaborator moves the clip after my resize; my undo reverts the duration only. Redo after a collaborator move leaves their position. Beat-based compare after a tempo change.
- Files: exec.ts, history-persistence.ts, section-atomic.ts, tempo-replay.ts.
- Risk: medium. The retempo conversion must happen before the compare, and fades are clamped to length at write time (tempo-replay.ts:28-33).

### Phase 3: params and lanes (the biggest clobber). Client only.
- Types: effect-params, automation-envelope-change, track-volume, track-pan, track-mute, track-solo, track-color, track-routing (whole routing path), track-reorder.
- effect-params: diff from vs to, write only the changed keys. Automation: three-way merge of points by compare, skip lanes a collaborator changed.
- Tests first: collaborator changes knob B after I change knob A; my undo restores A only. Same for lanes and for shared volume.
- Files: exec.ts, history-persistence.ts, track-mix-history-persistence.ts, builders.ts, create-timeline-effect-commit.ts (if the entry gains a field).
- Certification-watched keys: src/components/timeline/create-timeline-effect-commit.ts if it changes. Check the effects-panel files too if the effect commit contract moves: create-effects-panel-controller.ts, create-effects-panel-state.ts, create-persisted-effect-state.ts, parameter-gesture-owner.ts, create-effects-panel-audio-effects-state.ts.
- Risk: high. effect-params is wired into the live processor engine (replayInstanceEffectParams, reserveInstanceEffectEdit, exec.ts:285-363) and the acceptance fuzz harnesses under tools/acceptance. A partial write must still produce a consistent engine state.

### Phase 4: create and delete symmetry. Client only.
- Types: clip-create undo, clip-delete redo, track-create, track-clip-create, track-delete redo, track-group undo, track-ungroup.
- Undo of a create skips when live differs from the creation snapshot, or when a track now holds clips not in the entry.
- Tests first: collaborator adds a clip to my new track; my undo of "create track" keeps the track and says why. Collaborator moves my created clip; undo leaves it.
- Risk: medium.

### Phase 5: partial range-delete and recovery restore. **Convex change, needs a deploy.**
- convex/controlRecovery.ts restoreTimelineRange (1339-1450): instead of throwing on drift, restore what is safe. Return a per-item result (restored, skipped, reason) through the commit result so the client can build the notice. Keep the "collides" refusal for deleted clips whose id exists.
- packages/control-core and packages/control: add an optional result field. Recoveries stay V1 envelopes (AGENTS.md), so version the field additively.
- Tests first: convex/controlRangeRecoveryTempo.test.ts style. A collaborator trims one survivor; the rest restore. A collaborator adds a clip in the range; the restore lands alongside with no changes to it.
- Docs: update docs/tempo.md:28 and :35 (they describe refusing as drifted) and docs/agent-control.md recovery section.
- Risk: high. Recovery payloads are hash-checked and versioned (controlRecovery.ts:802). Old clients must still handle the old all-or-nothing contract.

### Phase 6 (optional hardening): server-side compare for direct mutations. **Convex change, needs a deploy.**
- Add an optional "expected" argument to moveMany, setTiming, setVolume, setMix. Reject or no-op on mismatch. This closes the race window left by phases 2 and 3.
- Optionally add an actor check to loadRecovery for control-path restores (see 1.2).
- Risk: medium. Backward compatible because the argument is optional.

### Order and dependencies
Phase 0 first. Phases 1 to 4 are independent after that, ordered by value over risk: 2 and 3 matter most, 1 is cheapest. Phases 5 and 6 are the only Convex deploys.

### Certification summary
tools/certification/expectations.json ['manifest']['entries'] has 62 keys (listed from the file). None is under src/lib/undo, convex/, or packages/control-core. The undo-adjacent keys you might touch are:
- src/components/Timeline.tsx (notice wiring, phase 0)
- src/components/timeline/create-timeline-effect-commit.ts (phase 3)
- src/components/timeline/create-effects-panel-controller.ts, create-effects-panel-state.ts, create-persisted-effect-state.ts, create-effects-panel-audio-effects-state.ts, parameter-gesture-owner.ts (phase 3, only if the commit contract changes)
- src/hooks/useTimelinePlayback.ts, src/lib/timeline-audio-import.ts: not in scope.
Each is a hash entry, so editing one needs the certification rebase flow (tools/certification/rebase.ts).

---

## 5. Decisions

Settled by the owner. Phase 0 builds the contract and the notice; later phases make entries use them.

1. **Undo of a create when someone else changed or added to the object:** keep the object and explain. A track that holds clips not in the entry is kept too.
2. **A step where everything it changed was since changed by others:** drop it from both stacks with a notice. The next undo goes to the previous step. The notice reads "Nothing of yours left to undo: someone else changed everything in this step." (redo: "...to redo...").
3. **Partial results** show a small non-blocking notice that fades on its own, for example "Undone. Left as is because someone else changed it: clip position." No blocking dialog. A replay that fails outright keeps the blocking "Undo failed" dialog, with the reasons from `failure-reason.ts`.
4. **Range-delete undo** follows the same rule (partial restore with a notice, phase 5), rather than refusing the whole step.

### Phase 0 contract (built)

- `execUndo` and `execRedo` return `{ applied: boolean; skipped: string[] }` (`ReplayOutcome` in `src/lib/undo/exec.ts`). `skipped` holds user-facing labels of properties left as is. An entry's `apply` that returns nothing counts as fully applied.
- `useTimelineHistory` drops the entry from both stacks (`UndoManager.dropReserved`) and shows the "nothing left" notice when `applied` is false and nothing threw. When `applied` is true and `skipped` is not empty, it completes normally and shows the partial notice. Errors keep the blocking dialog.
- The notice is `TimelineNotice` (`src/components/timeline/TimelineNotice.tsx`): one polite `role="status"` live region that shows the latest message and fades after about five seconds.

## 6. What I did not verify
- The server-side guards inside tracks.restoreUngroup, trackFreezes.unflatten and trackFreezes.rebounce (entries marked d).
- That a toast primitive does not exist outside package.json (I searched imports for sonner and found none).
- Google Docs undo behaviour from a primary source.
- Any Ableton "trim the clip underneath" rule.
- No tests were run. This is static reading only.
