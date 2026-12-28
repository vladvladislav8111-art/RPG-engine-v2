# RPG Lab stage 5 — cumulative world response and isolated live proof

Scope: engine only. No edits to Chroma, Morgana, Somnia or Liandr source documents or sessions.
The pinned control manifest remains in prepare, with no mapped production project,
no checkpoint imports and no freeze. Stage-only playtest opt-in was read back.
The legacy global runtime route is disabled on successful managed release (the
legacy save is preserved, not deleted). Old isolated KV projects remain unchanged.

## State model

* Each eligible reaction can require multiple distinct source events and weighted
  significance points. Duplicate rows and retellings of a single origin don't
  multiply evidence. Superseded records, disproved/doubted or unknown evidence
  are excluded. Escalation is one-shot and survives the decision window archive.
* Explicit reporting routes carry public important observations with per-route
  delay across locations. Each hop is attributed, not an objective confirmation.
  Private observations do not leak through the scheduler.
* A preconfigured reaction can open a durable independent investigation; approved
  stages execute at subsequent review times. No new player prompt to finish it.
* An explicit retired KV partition allows validation of the whole legacy inventory
  without copying selected closed campaigns. No actual legacy project is retired
  or imported by the prepare manifest.
* A bounded, resumable 16-turn synthetic playtest runs on the already provisioned
  stage Docs using the real semantic commit path; at most 3 turns per tick.
  Verification after each committed turn uses fresh readback; stage proof is
  independently persisted and reported in runtime health. Live test fixture has
  no original campaign lore.
* Preserve and test lossless world journal rotation over 256 entries.

## Verification

32 local targeted tests succeeded using Node's TS transform with a Deno.test shim,
including 300 semantic turns and 525 memory observations from the earlier suite,
and 288 world journal entries. Native Deno CI must pass before merging.
The stage test uses real storage interfaces with a simulated Docs transport
locally. Actual Google service-account writes are a separate production proof.

## Remaining limits

Rules, actors, communications and authorized outcomes need to be configured once
per campaign. The deterministic engine does not infer a faction's personality,
unknown knowledge or all possible actions from free-form prose. Current typed
world-evidence and world-project registries still have finite active capacities;
the existing event/memory/world journal archives protect history, not every
registry. A single major time skip can advance a defined project by one stage in
the current implementation. No campaign is automatically migrated.
