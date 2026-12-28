# RPG Lab managed release — one code deployment, private Docs configuration

The production runtime now uses a pinned native Google Doc manifest (SHA-256 of
its ID, not the ID itself) under the same owner as the existing runtime anchor.
The runtime service account has Reader access; no credentials or private IDs
are added to the repository. Production-only selection uses Deno's production
timeline; Preview/branch builds never discover the manifest or run migration.
A missing, invalid or inaccessible control document results in maintenance,
not a fallback to writable KV.

## Runtime phases
- prepare: old gameplay remains in its old backend. A background job, explicitly
  authorized by the private manifest, proves actual Docs write/read and stale CAS
  refusal on a dedicated empty staging document, saves a receipt, and inventories
  every existing Lab project/session by ID/revision. Runtime Bridge health
  reports this status. Health itself does not perform migration writes.
- freeze: all gameplay writes and legacy gameplay routes stop (only health
  remains available through the existing Bridge). A durable Docs fence prevents
  accidental rollback to writable KV. After at least 120 seconds of quiescence,
  the job requires an exact inventory plan and all required narrative checkpoints.
  Copy the complete typed KV project, including pack-only projects and archives,
  atomically into its dedicated Docs head; verify byte-preserving rows and source
  stability. Reconcile narrative source packages using the previous explicit
  checkpoint importer, never as fabricated empty campaigns. A retry verifies an
  exact prior copy rather than overwriting it. Record activation proof only after
  every job verifies and frozen source inventory is unchanged.
- active: the owner explicitly advances the private manifest to active, with
  the same approved mappings and job fingerprint. This is possible without
  another code deploy. The server requires the persisted proof before exposing
  Docs/autonomy and disabling the old Shura runtime. It does not open KV for
  normal active gameplay or silently resume legacy writes when Docs fails.

A background timer is opportunistic (the host may terminate idle workers);
it also starts independently at a worker startup. Read-only Bridge tools do
not authorize or directly execute migration tasks. An authorized health call
can observe progress. All control flags are request-scoped; no shared mutable
global switch or raw API credentials are introduced.

## Operational constraints
The prepare manifest is NOT an activated migration. The existing production
runtime is unchanged until the package is published. After publishing, verify
real service-account stage proof and inventory before supplying a complete
frozen plan. Do not select active before the proof. A successful CI test or
Preview build is not a real service-account integration receipt. Production
configuration is private; never paste credentials or IDs into public PRs.

Head and archives are finite, pre-provisioned separately. If a probe is
interrupted, inspect the dedicated synthetic stage only; never reset an
actual campaign. If source or target disagrees, stop in maintenance rather
than overwrite or generate facts. Preserve original narrative Docs and all
old KV rows; retire legacy Shura by removing its active routes after the
verified cutover, not by deleting unrelated characters who reuse the alias.
