# Somnia forward runtime, 29 December 2026

Scope: `somnia_orario_current` / `danmachi.somnia`. Existing Docs pack and session are not migrated or rewritten. A new explicitly confirmed semantic event initializes the forward-only state. The same reducer runs for prepare and confirm.

Read-only World V3 `rpgLabSessionV1.prepareTurn` accepts a GM-confirmed candidate event with `somniaPlan` (array of 1–32 operations). Never send manual effects or engineActions alongside it. Supply the actual current pack/session revisions. Do not equate preview with commit.

Operations:
- openRift / enterRift / exitRift / closeRift, unique live `rift_...` ID, template grove or registered Goliath copy, time ratio 1–4, three cores. Any open instance or active barrier requires explicit plans, including time advancement; external world time and local physical time are distinct.
- volley, charge, streams (1–3), target practice or goliath. Combat requires confirmed clear line and actual distance and a fully sufficient burst against the registered copy (an incomplete attack is rejected for GM adjudication). There is no automatic victory over the real Dungeon boss.
- collect, ID: one deterministic independent slot draw per defeated copy; no original magic stone. Historical inventory is not reconstructed. New physical loot uses forward-only material IDs.
- craft, training_set_25 or training_set_8, count: source-attested batch recipes from E981/E982; output is a set ledger unit, not 25 duplicated generic items.
- equip, full map of 13 named slots with owned item IDs or null: only catalogued E495/R805/E983 stats; slot changes cost 5 seconds each, no free HP/MP on increasing cap, two-hand pair atomic.
- barrier / barrierImpact: confirmed casting duration, 13 MP activation, physical-time maintenance and repair, external-time XP, direct projectile reflection only; spillover requires GM adjudication.
- hands, heal, clean, meditate, wait, rest: bounded concrete operations with actual costs, XP, time and regeneration. Skills at known levels only; no invention of new synthesis or unknown recipes.
- for changed loadouts, use somniaPlan rather than the older static engineActions. The advanced path updates the typed state and resource caps; old save with legacy original loadout remains compatible.

Source anchors: 02 OOC-MANA-795 and E806-SYNTH; 04 E970/E981/E982/E986/E1004/R994; 05 ID v1.0 and E970/E971; 13 E495 / R804 / R805-FINAL-LOOT; 14 E983/E987 and latest inventory. The boss loot roll seed is based on session ID and monotonic new encounter number, not caller-provided seed or preview reference. Scope of the loot draw is only the registered Goliath copy at current LUK10.

Faction policy: key actors have independent source-grounded goals; matching existing DanMachi voice/deep cores (66 of 100 imported IDs, including verified aliases) are reused as GM guidance only, no canon-fact/arc imports. New observations are deduplicated by independent origin, graded for direct vs relayed evidence, and can trigger a time-bounded assessment. Reports remain reports; confidentiality is preserved by existing relay guards. No automatically successful negotiation, forced recruitment, omniscient spy network, or invented NPC feelings. Natural language portrayal remains GM work; model-free deterministic checks cannot verify prose-level canon.

Unsupported conditions must be explicitly adjudicated, not filled with invented values: unknown item/recipe quantities, new skill merges, unregistered encounter types, non-clear-line fights, artificial summons and unverified effects, historical inventory holes. None of these are silently treated as success.
