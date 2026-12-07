# Tempo

**Last updated: 2026-12-07**

Changing the project tempo keeps the arrangement on its beats, as Ableton Live does. Clips, automation, the loop and locators stay on their beat positions and move with the new tempo.

## Clips follow tempo

- **MIDI and warped audio clips** keep their beat positions and scale their length. A clip four beats long stays four beats long at any tempo.
- **Unwarped audio clips** keep their length in seconds. Their start still follows its beat.
- **Automation points, the loop brace and locators** move with the beat.
- **Frozen tracks** stay current. A tempo change alone does not make a freeze stale; see [Track Freeze](track-freeze.md#tempo).

## Changing the tempo

- A local project changes its tempo and every clip, automation point, loop and locator in one transaction.
- A cloud project changes its tempo with one `project.settings.set` action in project control. The moves are one atomic write. A change that would move more than 8,000 clips, automation lanes and locators is refused.
- Each tempo change is one undo step in both kinds of project.
- Only the project owner can change a cloud project's tempo.
- Dragging the tempo field changes the tempo when you release it, not while you drag.
- Changing tempo while playing locates the transport to the same beat, with a brief audible jump. A paused playhead also stays on its beat.
- When another client changes a cloud project's tempo (a collaborator, or the owner in another tab), your transport locates to the same beat as soon as the subscription shows the new tempo. The tempo and the moved clips arrive in one snapshot. Every cloud tempo change, your own and your own undo or redo included, is located once, by the subscription, from the playhead at that moment.
- A take being recorded is never located, and opening or switching to a project does not locate.
- A local project's tempo cannot change while a take is recording.
- A collaborator's clip or automation edit carries the tempo it was made at. If the owner changed the tempo before the edit reached the server, the server moves the edit to keep its beat. Unwarped audio keeps its length in seconds.

- A cloud undo or redo of a clip move, resize, split, clip create, or automation edit carries the tempo the entry's seconds were made at, recorded when the entry was pushed. After a tempo change, undo puts the clip back on its old beat, and redo puts it back on the new one. Unwarped audio keeps its length in seconds. Local projects need no record: a tempo change is its own undo step, so older steps replay only after it is undone.

## Known limits

- Undo of a clip delete, a range delete, a consolidate (all restored from a deletion record), and undo or redo of clip fades and locator edits replay stored seconds with no tempo. After a tempo change by someone else, they come back at the old seconds, not the old beat.
- An edit that waited in the offline queue is stamped with the tempo at the moment it reached history, which can be later than the tempo it was made at.
