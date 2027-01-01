# Document-authoritative RPG Lab v2

Opt-in, read-only path for campaigns whose existing Google Docs are authoritative.
No campaign migration, background simulation, server-state writes or automatic Google writes.

Use World Simulation V3 `world_review` with exactly one payload key `rpgLabDocumentV2`.
Include `sources: [{code,documentId},...]` with the existing master 08 and archive 09;
06 is the NPC core source. Include all referenced source documents to report complete
pointer coverage. Each source is read once per batch. Read-only Google accounts may omit revisionId; the bridge uses an explicit SHA-256 content snapshot in that case, never as a Docs CAS token. Do not copy document IDs into
repository configuration and do not request broader access than already granted.

Modes:
- `prepare`: request = {utterance, npcIds, aliases?, maxPerNpc?, graph?, rankCheck?}.
  Returns latest confirmed cursor, source revisions, core candidate, actor-owned
  structured memories, actor-owned verified historical ranges, latest actor deltas,
  GM-only legacy candidates, recent and schedule source candidates, private high-importance identity anchors even without an explicit cue, active/preparation world states and optional calculations.
  Legacy search is lexical, not a proof of witnessed knowledge; exact original remains
  available via lookup. A STATE card is not current-state proof. No autonomous actor choices are made.
- `lookup`: code and hash retrieve exact original paragraph, as ordered parts,
  GM-only. Never pass an entire source paragraph as a character memory unless
  ownership is verified.
- `plan_write`: expectedRevision, expectedPrevious, event. Returns a document-native
  batchUpdate plan using requiredRevisionId; if a master has only a content digest, supply connectorRevision from a fresh editor-authorized read of the same master (compare the cursor and source content); the digest itself cannot authorize writes. Apply via authorized Docs connector,
  read back and verify the sourceRef. A plan is not a saved event. A stale revision
  requires reread and regeneration. Never call server commit for these campaigns.

## Existing document format

Only in master 08: one JSON paragraph prefixed `RPG_EVENT_V2 | ` per confirmed new
turn; `RPG_WORLD_BASELINE_V2 | ` initial world state, and
`RPG_RECALL_INDEX_V2 | ` verified historical memory metadata (no duplicated passage).
Existing `↳ REF NN | E123 | #<16 hex> · оригинал записи; не новое событие.` is a
reference, never a new event. Unresolved references are reported. Fingerprints are
addresses, not security hashes; edits to original paragraphs require reindexing.
Episode spans capture original significant words/actions and witnessed context, not
the entire conversation. Use episode categories, importance 1–10, per-actor meaning,
explicit cues and related owned source refs. Historical offsets are UTF-16 ranges
of the trimmed original paragraph. Only index explicitly observed information.

Event shape: sourceRef, time, summary, knownBy, observations (per-actor fact/channel/
confidence/privacy), episode, optional links, actorChanges, mechanicalChanges
(key,before,after,sourceRef), realities, rankUses. The same turn's event is not
duplicated in profiles; update through source-linked deltas. First historic
mechanical baseline must be checked against existing documents; subsequent deltas
validate before/after continuity. No fabricated numbers. World realities are
versioned proposed/preparation/active/retired, with source and activation time.
For a governed rank action record the actual rank decision in rankUses; a
contradictory or premature decision is rejected. No full automatic NPC simulator.
Narrator still interprets canonical identity, character growth and current schedule.

## Mechanics
`mechanic_graph` accepts a versioned graph, base values, equipped instance IDs and
tags. Derived nodes recalculate dependencies; additive effects precede multipliers,
uniqueGroup prevents stacking designated effects, tags enable conditional modifiers.
For Docs prepare, graph.sourceCode="04" loads the single source graph paragraph instead of requiring a copied definition; supply base values and equipped instances only. No arbitrary JavaScript. Missing input and cycles fail closed. Existing rulebook and
procedural biome jobs remain available. Migration of hand-entered historical skill
values into verified formulas is separate from changing those values.

## Multi-document current-state mode
Add a single `RPG_MULTIDOC_V1 | {"version":1,"requiredSources":["00",...,"14"]}`
configuration paragraph to the existing 08. This opts in without advancing a turn.
All 15 sources must then be available before preparing a scene. Document 01 contains
one `RPG_HERO_PRESENTATION_V1 | JSON` permanent perception profile and compact
`RPG_STATE_VIEW_V1 | {"key":"hero.form","value":"male","sourceRef":"E123"}`
rows with the last confirmed appearance/visibility/aura/posture/location/contact.
The profile is GM-only; distinguish what witnesses actually see, hear or sense.
It is loaded even for zero NPCs and unrelated/empty utterances. No automatic
attraction, changes of appearance or expanded NPC simulation.

New typed `event.stateChanges` entries are {code,key,value,before?}; `before` is
required if a current row already exists. Values must be scalar (including null
for a cleared value); sourceRef is inherited from the journal event. Routes:
01 hero/perception, 02 stats, 03 combat, 04 skills, 05 rifts, 06 NPCs, 07 calendar,
10 finance, 11 world, 12 dungeon, 13 economy/recipes, 14 inventory. Actor changes,
mechanical changes, observations (latest event pointer, not private text), and
realities also derive views automatically; duplicate output keys fail.

`plan_write` returns the original 08 plan and `projectionPlans` for affected
documents only. Supply fresh editor CAS revisions in `connectorRevisions` keyed
by document code when the runtime's Google account is viewer-only. Apply 08
first, verify event, then apply each view CAS and verify sourceRef. The same
field row is replaced rather than appended again. Google Docs does not provide
cross-document atomic transactions. The next `prepare` returns pending
projections and `documentViews.readyForPlay=false` for interrupted writes; no
subsequent event can be prepared for writing until repaired. `repair_views`
(expectedRevision, expectedPrevious, connectorRevisions) returns only stale or
missing view updates from the committed journal, never a new event or server
save. A newer conflicting view fails closed. Legacy source paragraphs/tables
remain as historical or unmigrated baseline, not overwritten automatically.
