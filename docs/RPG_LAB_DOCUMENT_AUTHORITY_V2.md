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
