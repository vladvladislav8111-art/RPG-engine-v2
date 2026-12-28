# RPG Lab document-storage release gate: checkpoint import and server proof

This is the third part of the same candidate, not an independent production deploy.

## External campaign checkpoint import
A prose save is never silently treated as a full typed session. Reconcile all source documents, preserve unknowns instead of inventing stats, and prepare one private native Google Doc containing JSON with schema LAB_RECONCILED_CHECKPOINT_V1.
Required fields:
- projectId, sessionId, checkpointRef (original historical source ID)
- pack: complete validated RPG_LAB_PACK_V1
- session: complete validated RPG_LAB_SESSION_V1, strict, exact game clock and player location
- sources: each native Google Doc ID, SHA-256 of exact Drive text/plain export (UTF-8, no trimming), sections covered
- sections to cover: rules, player, inventory, finance, npcMemory, calendar, world, history
- unresolved: [] (no unresolved material discrepancies)
- historicalSourceRefs: all existing confirmed source IDs including checkpointRef, not just recent window

All source documents must stay frozen until cutover. The importer independently reads each source, rejects changed hashes or missing coverage, verifies schema and references, and refuses any nonempty destination. This proves provenance and mechanical validity, not that a human-readable source was interpreted correctly. Prepare the checkpoint by actual reconciliation; do not make a fake empty or partial pack to satisfy the schema. Original prose, deep NPC context and archives remain unchanged. Historical IDs imported from prose reject replays but are NOT engine-certified gameplay rewards or proofs. Import starts a new storage revision 1 while preserving original checkpoint ID and game clock. A read-only validation must precede import.

Private runtime config: RPG_LAB_DOCS_CHECKPOINT_MAP maps projectId -> reconciled bundle Google Doc ID.
POST /rpg-lab/v1/import-checkpoint with authenticated body:
  {"projectId":"example","expectedSha256":"<exact bundle export SHA-256>","confirm":"VALIDATE_RECONCILED_CHECKPOINT"}
Then (only after the validation and explicit reconciliation):
  {"projectId":"example","expectedSha256":"<same digest>","confirm":"IMPORT_RECONCILED_CHECKPOINT"}
Both require Docs backend, writes enabled and RPG_LAB_DOCS_MIGRATION_ENABLED=true. No document IDs are committed to the repository. Source Docs are read-only to the runtime; separate dedicated save Docs are Editor.

## Deno service-account proof
With the same gate enabled, POST /rpg-lab/v1/docs-probe with {"confirm":"PROBE_EMPTY_LABCORE_STAGE"}. Only the dedicated labcore-stage project can be used, and it must be empty. It creates a synthetic binary/Unicode record, verifies it, updates it, rejects an old CAS stamp, verifies cleanup and leaves no gameplay record. If interrupted after a write, inspect the dedicated stage document before retrying; never point the probe at real campaigns.

## Codec correction
For Docs only, pack and session serialization bypasses old KV per-value compression/chunk ceilings. Outer Docs transaction storage compresses and hashes the entire image. KV mode retains old codecs for compatibility and migration reads.

## Release gate
0. Freeze campaign writers and enumerate all existing campaign IDs. Preserve the originals.
1. Configure separate private test Docs, run server proof with real service account, verify no other campaign changed.
2. Provision per-project heads and archives. For already typed KV campaigns use snapshot copy and verify exact readback. For narrative Docs reconcile every source domain, prepare private JSON bundles and validate before importing. Do not copy stale headers over newer corrections.
3. Smoke-test loaded state: exact clock, inventory, resources, NPC knowledge and goals, due activities, and a synthetic isolated turn. Do not advance an actual player's save during testing.
4. Only when every required campaign is verified, perform a single coordinated production cutover with Docs/autonomy enabled, old legacy runtime disabled, migration flag off; verify main and retain original source backups. Do not delete the cosmic captain because of an old alias.
5. The legacy Shura retirement is reversible disabling of legacy routes, not deletion of source data before cutover.

Pending external gates: authenticated production runtime settings, actual server Docs proof, private reconciliation of narrative campaign checkpoints and approved exact rule profiles. Existing narrative sources are NOT automatically imported by this candidate. No production cutover if any gates fail.
