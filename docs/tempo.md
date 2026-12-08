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
- A cloud clip move, resize, split, consolidate, paste, duplicate or MIDI insert, and each cloud undo entry it leaves, carry the tempo the edit's seconds were made at: the tempo the write used, not the tempo when the entry reached history. Before an undo or redo replays, the client converts the entry's seconds to the project tempo now, with the rules above, and the replay projects and sends the converted seconds. Unwarped audio keeps its length in seconds. The entry then holds the converted seconds under the current tempo, so the next replay converts only what changed since. Local projects need no record: a tempo change is its own undo step, so older steps replay only after it is undone.
- A cloud clip delete and a consolidate restore their clips from a deletion record. The record holds the project tempo at the delete, and the restore puts the clip where its beat is at the tempo now, with the rules above. The editor shows the same conversion until the snapshot arrives. A record from before this was kept has no tempo and restores the old seconds.
- A cloud range delete records the project tempo in its recovery, and the recovery's drift check compares the remaining clips and automation by beat. Undoing it after a tempo change restores the deleted clips and automation points on the beats they had, with the rules above. A collaborator's edit in between still refuses the undo as drifted. A recovery from before the tempo was recorded compares seconds, and a tempo change in between refuses it.
- A cloud range delete's history entry carries the tempo the range was made at, so its undo and redo convert the range like a clip move. Redo after a tempo change cuts the beats it first cut. An entry from before this was kept has no tempo and redoes the old seconds.
- A cloud locator edit carries the tempo it was made at, so its undo and redo convert like a clip move. A fade is not converted: its seconds do not follow tempo, and every write clamps it to the clip's length at that moment.
- The converted replay names the current tempo as its basis, so the server converts again only if the tempo changes while the replay is in flight.

## Known limits

- A range delete's undo compares fades in seconds. If a tempo change in between shortened a beat-following clip and clamped its fade, the undo is refused as drifted.
- A cloud automation lane edit, a sample detail or warp change, a recording and an imported clip are stamped with the tempo when they reach history, which can be later than the tempo they were made at. This includes an edit that waited in the offline queue.
- If the tempo changes while an undo or redo is on its way to the server, the server keeps the beat, but the editor can briefly show the seconds the replay sent until the new tempo reaches this client. A redo of a paste that also wrote automation can keep showing those seconds until the next edit or reload.
- A replay clamps fades to the clip length at the tempo it prepared at. If the tempo changes in flight and the clip gets longer, the stored fade stays clamped; the undo entry keeps the full fade.
