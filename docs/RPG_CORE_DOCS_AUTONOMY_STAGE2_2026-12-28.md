# RPG Core — stage 2: long campaigns and exact time

Status: candidate on the same draft PR. No production cutover. Native service-account runtime integration and authenticated data migration remain release gates.

## Added since the first candidate
- One authoritative project-head document plus ordered, pre-provisioned write-once archive slots. Archive up to 256 immutable rows per shard. Rotate when 512 eligible rows accumulate or the head crosses its conservative capacity threshold. Each pointer includes a SHA-256 digest, category filter, row count and Bloom membership index; a positive membership result is verified against the actual row. No archive is visible until the head CAS commits. Failed or concurrent publication can leave an orphan, never overwrites a nonempty slot, and never makes an orphan visible. Slots may be finite, and the head still has a capacity limit for mutable state.
- NPC working memory is compacted into exact, owner-specific immutable records, preserving privacy and provenance. Relevant and significant memories are preferred; pinned adaptation, active-order and evidence refs remain active. Old references can be recalled for scene checks and event commitments. Archive queries merge deduplicated historical and active records. Automatic rumor recipients are checked against archived origin indexes. One-shot automation decisions are also compacted, with retained completion IDs so that archived tasks never execute again.
- Exact clock calculations support D/Д/Day and ordinal-year dates including seconds and milliseconds. Legacy integer-minute cursors remain integer. Cross-year ordinal clocks fail closed until the year-length model is specified. New mechanical actions may specify secondsPerUse as an alternative to minutesPerUse.
- Continuous background production and regeneration consume/produce pack-defined resources proportionally to precise elapsed time, constrained by inputs, output capacity, activation and location. New activation becomes effective next interval. Rule order is deterministic; this is not a full concurrent factory/physics simulator. No inferred rates.
- A zero-delay faction reaction can use a directly witnessed discovery in the same committed turn. Superseded evidence cannot trigger new reactions. Actors without configured rules are not falsely marked reviewed.
- Long native Google Docs notes can be read up to 4 MB, with bounded head/tail excerpts; oversize structured rule imports fail. Source files remain unchanged. Save checkpoints are diagnosed, not automatically selected. No-change Google folder checks avoid rewriting the head when possible.
- Bounded transient Google read retry; no automatic replay of uncertain writes. Proven existing service-account permissions provisioned on empty staging docs outside the repository. No private IDs committed.

## Configuration
Keep RPG_LAB_STORAGE=google-docs; RPG_LAB_DOCS_MAP maps project -> head ID.
RPG_LAB_DOCS_ARCHIVE_MAP maps project -> ordered array of archive doc IDs. Each slot contains exactly:
RPG_LAB_ARCHIVE_V1 <projectId> <zero-based-slot>
EMPTY

Preserve the order and IDs of every published slot permanently. Add slots by APPENDING them. Do not copy, edit or recycle a published or uncertain orphan slot. Slots require the same private service-account Editor permission as the head; no public links. Check current save readback on staging before any real migration.

## Known remaining gates / limitations
- The source documents for existing narrative campaigns contain long human-readable journals and corrections, not complete validated LabPack/LabSession imports. A source excerpt or latest turn number is not an authoritative snapshot. Reconcile inventory, exact clocks, stats, skills, actor knowledge, calendars and corrections against the originals; do not generate missing values. Use explicit project IDs and source receipts, keeping original documents untouched.
- Archive slots currently must be provisioned by an operator; the head has finite capacity. The 4096-completion-ID per NPC cap, non-archiveable canon/active project limits, finite world evidence, and pinned memory limits still need long-run policy. If capacity is exhausted, preserve the last committed save and report a blocker.
- The scheduler processes authorized rules on game turns, not a real-time world worker. Full independent NPC/faction policy, distant communication channels, nuanced identity and world-specific combat/economy need actual approved campaign packs. Unconfigured projects still require resolution; no claim that they were simulated.
- Actual service-account Google Docs operations must be tested from Deno, not just from the account connector. Private staging documents were initialized and shared; connector CAS refused stale revisions, but connector quota returned a 429. No production migration, deletion of legacy Shura, or release yet.
