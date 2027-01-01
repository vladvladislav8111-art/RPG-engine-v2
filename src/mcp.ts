import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@2.3.0";
import * as z from "npm:zod@4.6.5/v4";

import { commitTurn, prepareCommit } from "./commit.ts";
import { config } from "./config.ts";
import { getTurnContext } from "./context.ts";
import { bridgeFeatureStatus } from "./bridge_integration.ts";
import { sheetsBatchGet } from "./google.ts";
import { getHudSnapshot, HUD_HTML, HUD_RESOURCE_URI, HUD_UI_VERSION } from "./hud.ts";
import {
  ACTION_PROFILES,
  deriveStaminaBaseMax,
  resolveExertion,
  resolveInjurySimulation,
  resolveRest,
} from "./physiology.ts";
import { intBetween } from "./rng.ts";
import { WORLD_V3_OPERATIONS, type WorldV3BatchRequest } from "./world_sim_v3/runtime_facade.ts";
import { simulateWorldV3BatchLive } from "./world_sim_v3/live_gateway.ts";
import {createLabCampaign,commitLabCampaignEvent,readLabConfirmedEvent,loadLabSessionFromKv,
 listLabCampaignInventory,archiveLabCampaigns,installFreshDanmachiWorld,promoteLabOriginalNpc} from "./rpg_lab_v1/http.ts";
import type {LabNpc} from "./rpg_lab_v1/engine.ts";
import {readLabRoleplayScene,reviewLabRoleplayScene,readLabRoleplayWorldCycle,
 readLabPlayerFog,readLabStoryOptions,readLabMentionedNpcDialogue} from "./rpg_lab_v1/roleplay_adapter.ts";
import {getRpgBridgeGmGuide} from "./rpg_lab_v1/gm_guide.ts";
import type {LabConfirmedEvent} from "./rpg_lab_v1/events.ts";
import { RULESET_VERSION } from "./rules.ts";
import { resolveRoutineAction } from "./routine.ts";

const docKeySchema = z.enum([
  "LIVE_CANON_INDEX",
  "LIVE_PLAYER_INVENTORY",
  "LIVE_JOURNAL_LANGUAGE_DISCOVERIES",
  "LIVE_NPCS_KNOWLEDGE_SOCIAL",
  "LIVE_MAPS_LOCATIONS_STATE",
  "LIVE_WORLD_OPPORTUNITIES",
  "LIVE_PROJECTS_LONGFORM",
  "LIVE_SESSION_LOG",
  "LIVE_TRANSACTION_ARCHIVE",
]);

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const hudSnapshotSchema = z.object({
  uiVersion: z.string(),
  saveId: z.string(),
  name: z.string(),
  level: z.number(),
  day: z.number(),
  time: z.string(),
  location: z.string(),
  resources: z.object({
    hp: z.object({ current: z.number(), max: z.number() }),
    stamina: z.object({ current: z.number(), max: z.number(), baseMax: z.number() }),
    mana: z.object({ current: z.number(), max: z.number() }),
    satiety: z.object({ current: z.number(), max: z.number() }),
    hydration: z.object({ current: z.number(), max: z.number() }),
    money: z.number(),
    generalXp: z.object({ current: z.number(), max: z.number() }),
    sup: z.number(),
  }),
  statuses: z.array(z.object({
    label: z.string(),
    severity: z.enum(["good", "warn", "danger", "neutral"]),
  })),
  water: z.union([
    z.object({ value: z.string(), unit: z.string(), notes: z.string(), display: z.string() }),
    z.null(),
  ]),
});

const turnContextSchema = z.object({
  turnId: z.string().min(1),
  turnClass: z.enum(["MICRO", "NORMAL", "COMPLEX", "HIGH_STAKES"]),
  tags: z.array(z.string()).optional(),
  actorIds: z.array(z.string()).max(20).optional(),
  actorRefs: z.array(z.string().min(1)).max(20).optional(),
  recentChatLimit: z.number().int().min(0).max(20).optional(),
  plannedElapsedSeconds: z.number().int().min(0).max(604800).optional(),
  requireNpcContextGate: z.boolean().optional(),
  lookups: z.array(z.object({
    source: z.enum(["TEMP_RUNTIME", "GM_PREGEN"]),
    sheet: z.string().min(1),
    range: z.string().min(1),
    query: z.string().optional(),
  })).optional(),
  docQueries: z.array(z.object({
    documentKey: docKeySchema,
    query: z.string(),
    maxMatches: z.number().int().min(1).max(50).optional(),
  })).optional(),
  languageConcepts: z.array(z.string().min(1)).max(30).optional(),
  includeWorldLanguage: z.boolean().optional(),
});

const routineActionSchema = z.discriminatedUnion("type", [
  z.object({ type:z.literal("walk"), destinationId:z.string().min(1), mode:z.enum(["normal","loaded"]).optional() }),
  z.object({ type:z.literal("eat"), serviceId:z.string().min(1), foodId:z.enum(["food.bread_loaf","food.light_snack","food.ordinary_meal","food.substantial_meal","food.field_ration","food.fruit_portion"]).optional(), quotedPriceC:z.number().nonnegative().optional(), durationMinutes:z.number().positive().optional() }),
  z.object({ type:z.literal("sleep"), serviceId:z.string().min(1).optional(), durationMinutes:z.number().positive(), quotedPriceC:z.number().nonnegative().optional() }),
  z.object({ type:z.literal("use_service"), serviceId:z.string().min(1), quotedPriceC:z.number().nonnegative().optional(), durationMinutes:z.number().positive().optional() }),
  z.object({ type:z.literal("buy"), serviceId:z.string().min(1), quantity:z.number().int().positive().optional(), quotedPriceC:z.number().nonnegative().optional(), durationMinutes:z.number().positive().optional(), itemId:z.string().min(1), templateId:z.string().min(1), item:z.string().min(1), unit:z.string().min(1), inventoryLocation:z.string().min(1).optional(), tags:z.string().optional(), conditionNotes:z.string().optional() }),
]);

const structuredTableSchema = z.enum([
  "OPPORTUNITIES_CURRENT",
  "PROJECTS_CURRENT",
  "NPC_CURRENT",
  "NPC_KNOWLEDGE",
  "PLAYER_LANGUAGE",
  "PLAYER_LEXICON",
  "PLAYER_GRAMMAR",
  "SERVICES_CURRENT",
  "MAP_KNOWLEDGE_CURRENT",
  "ENTITY_INDEX",
  "MILESTONES",
  "WORLD_CLOCKS",
  "WEATHER_CURRENT",
  "BODY_INJURIES_CURRENT",
  "DIVINE_ATTENTION_CURRENT",
  "ACTIVE_CONTEXT",
]);

const learningModifiersSchema = z.object({
  novelty: z.number().positive().optional(),
  feedback: z.number().positive().optional(),
  difficulty: z.number().positive().optional(),
  repetition: z.number().positive().optional(),
  fatigue: z.number().positive().optional(),
});

const semanticSchema = z.object({
  turnToken: z.string().optional(),
  elapsedSeconds: z.number().nonnegative().optional(),
  control: z.object({
    worldDay: z.number().int().min(1).optional(),
    worldTime: z.string().optional(),
    locationId: z.string().optional(),
    locationDisplay: z.string().optional(),
    sceneId: z.string().optional(),
    explorationPace: z.string().optional(),
    explorationStance: z.string().optional(),
  }).optional(),
  resourceDeltas: z.array(z.object({ resource: z.string(), delta: z.number() })).optional(),
  resourceSets: z.array(z.object({ resource: z.string(), value: z.number() })).optional(),
  inventoryEvents: z.array(z.object({
    itemId: z.string().min(1),
    qtyDelta: z.number().optional(),
    qtySet: z.number().nonnegative().optional(),
    templateId: z.string().min(1).optional(),
    item: z.string().min(1).optional(),
    unit: z.string().min(1).optional(),
    location: z.string().min(1).optional(),
    custodian: z.string().min(1).optional(),
    conditionNotes: z.string().optional(),
    tags: z.string().optional(),
    lastUpdated: z.string().optional(),
    massKgOverride: z.number().nonnegative().nullable().optional(),
    volumeLOverride: z.number().nonnegative().nullable().optional(),
    reason: z.string().optional(),
  })).optional(),
  conditions: z.array(z.object({
    conditionId: z.string(),
    value: z.string(),
    unit: z.string().optional(),
    notes: z.string().optional(),
    updatedAt: z.string().optional(),
  })).optional(),
  survival: z.object({
    segments: z.array(z.object({
      durationMinutes: z.number().nonnegative(),
      activity: z.enum(["sleep", "rest", "normal", "travel", "work", "heavy"]),
      satietyMultiplier: z.number().nonnegative().optional(),
      hydrationMultiplier: z.number().nonnegative().optional(),
    })).optional(),
    defaultActivity: z.enum(["sleep", "rest", "normal", "travel", "work", "heavy"]).optional(),
    foodIntakes: z.array(z.object({
      foodId: z.enum([
        "food.bread_loaf",
        "food.light_snack",
        "food.ordinary_meal",
        "food.substantial_meal",
        "food.field_ration",
        "food.fruit_portion",
      ]),
      count: z.number().nonnegative().optional(),
      satietyOverride: z.number().nonnegative().optional(),
      hydrationOverride: z.number().nonnegative().optional(),
    })).optional(),
    waterLiters: z.number().nonnegative().optional(),
    heatMultiplier: z.number().nonnegative().optional(),
  }).optional(),
  choiceResolutions: z.array(z.object({
    choiceId: z.string().min(1),
    selectedOption: z.string().min(1),
    notes: z.string().optional(),
  })).optional(),
  exertionEvents: z.array(z.object({
    actionId: z.string().min(1),
    durationMinutes: z.number().nonnegative().optional(),
    count: z.number().nonnegative().optional(),
    loadMultiplier: z.number().nonnegative().optional(),
    environmentMultiplier: z.number().nonnegative().optional(),
    conditionMultiplier: z.number().nonnegative().optional(),
    recoveryMultiplier: z.number().nonnegative().optional(),
    explicitEfficiencyMultiplier: z.number().nonnegative().optional(),
    explicitCeilingMultiplier: z.number().nonnegative().optional(),
    allowForcedExertion: z.boolean().optional(),
    reason: z.string().optional(),
  })).optional(),
  restEvents: z.array(z.object({
    restId: z.enum(["rest.break", "rest.short", "rest.full"]),
    durationMinutes: z.number().nonnegative(),
    recoveryMultiplier: z.number().nonnegative().optional(),
    usefulSleep: z.boolean().optional(),
    reason: z.string().optional(),
  })).optional(),
  injuryEvents: z.array(z.object({
    injuryId: z.string().optional(),
    targetEntityId: z.string().optional(),
    seed: z.string().min(1),
    weaponForce: z.enum(["light", "solid", "heavy", "extreme"]),
    hitQuality: z.enum(["glancing", "ordinary", "direct", "exceptional"]),
    location: z.enum(["head_face", "neck", "torso_chest", "torso_abdomen", "arm", "hand", "leg", "foot"]),
    armorMitigation: z.number().nonnegative().optional(),
    tags: z.array(z.string()).optional(),
    toxin: z.object({
      class: z.enum(["weak", "medium", "strong", "extreme"]),
      doseModifier: z.number().optional(),
      deliveryModifier: z.number().optional(),
      specificImmunity: z.number().nonnegative().optional(),
      protection: z.number().nonnegative().optional(),
    }).optional(),
    simulationOnly: z.boolean().optional(),
    reason: z.string().optional(),
  })).optional(),
  generalXpEvents: z.array(z.object({
    sourceType: z.enum(["combat", "objective", "discovery", "survival", "breakthrough", "other"]),
    reason: z.string(),
    sourceRef: z.string().optional(),
    exactXpOverride: z.number().nonnegative().optional(),
    effectiveThreatRating: z.number().optional(),
    contribution: z.number().min(0).max(1).optional(),
    complexityBonus: z.number().min(0).max(0.5).optional(),
    thresholdFraction: z.number().min(0).max(0.25).optional(),
  })).optional(),
  adaptationEvents: z.array(z.object({
    characteristic: z.string().min(1),
    band: z.enum(["trace", "useful", "substantial", "major", "exceptional"]),
    secondary: z.boolean().optional(),
    exactUnitsOverride: z.number().int().nonnegative().optional(),
    reason: z.string().min(1),
    evidence: z.string().optional(),
  })).optional(),
  relationshipEvents: z.array(z.object({
    operation: z.enum(["UPSERT", "RETIRE"]).optional(),
    relationshipId: z.string().min(1),
    actorId: z.string().min(1),
    towardId: z.string().min(1),
    trust: z.string().optional(),
    respect: z.string().optional(),
    warmth: z.string().optional(),
    fear: z.string().optional(),
    tension: z.string().optional(),
    obligationDebt: z.string().optional(),
    economicInterest: z.string().optional(),
    valueCompatibility: z.string().optional(),
    currentStance: z.string().optional(),
    evidenceRefs: z.array(z.string().min(1)).max(50).optional(),
    lastChanged: z.string().optional(),
    lastEvaluated: z.string().optional(),
    status: z.enum(["ACTIVE", "DORMANT"]).optional(),
    notes: z.string().optional(),
  })).optional(),
  socialMemoryEvents: z.array(z.object({
    operation: z.enum(["UPSERT", "TOUCH", "RETIRE"]).optional(),
    memoryId: z.string().min(1),
    participants: z.array(z.string().min(1)).min(1).max(20).optional(),
    originEvent: z.string().optional(),
    meaning: z.string().optional(),
    whoUnderstands: z.array(z.string().min(1)).max(20).optional(),
    emotionalTone: z.string().optional(),
    recurrenceDelta: z.number().int().min(0).max(1000).optional(),
    lastUsed: z.string().optional(),
    importance: z.enum(["ROUTINE", "IMPORTANT", "ANCHOR"]).optional(),
    source: z.string().optional(),
    tags: z.array(z.string()).optional(),
    notes: z.string().optional(),
  })).optional(),
  threadEvents: z.array(z.object({
    operation: z.enum(["OPEN", "UPDATE", "RESOLVE", "EXPIRE"]),
    threadId: z.string().min(1),
    participants: z.array(z.string().min(1)).min(1).max(20).optional(),
    topic: z.string().optional(),
    summary: z.string().optional(),
    openedAt: z.string().optional(),
    lastTouched: z.string().optional(),
    waitingOn: z.string().optional(),
    triggerDue: z.string().optional(),
    importance: z.enum(["ROUTINE", "IMPORTANT"]).optional(),
    promoteTarget: z.enum(["NONE", "SOCIAL_MEMORY", "NPC_KNOWLEDGE", "CANON"]).optional(),
    promoteRef: z.string().min(1).optional(),
    source: z.string().optional(),
    tags: z.array(z.string()).optional(),
    notes: z.string().optional(),
  })).optional(),
  chatEvents: z.array(z.object({
    messageId: z.string().min(1),
    channelId: z.string().min(1),
    timestamp: z.string().optional(),
    senderId: z.string().min(1),
    receiverId: z.string().min(1),
    direction: z.enum(["IN", "OUT"]),
    text: z.string(),
    delivery: z.enum(["QUEUED", "SENT", "DELIVERED", "FAILED"]).optional(),
    readStatus: z.enum(["UNREAD", "READ"]).optional(),
    notes: z.string().optional(),
  })).optional(),
  learningEvents: z.array(z.object({
    competenceId: z.string(),
    specialization: z.string().optional(),
    band: z.enum(["tiny", "useful", "substantial", "breakthrough", "exceptional"]),
    productiveMinutes: z.number().nonnegative(),
    modifiers: learningModifiersSchema.optional(),
    exactXpOverride: z.number().nonnegative().optional(),
    specializationQuality: z.enum(["trace", "useful", "substantial", "expert", "breakthrough"]).optional(),
    exactSpecializationProgressOverride: z.number().nonnegative().optional(),
    reason: z.string().optional(),
  })).optional(),
  rowUpserts: z.array(z.object({
    table: structuredTableSchema,
    key: z.string(),
    values: z.record(z.string(), scalarSchema),
  })).optional(),
  rowUpdates: z.array(z.object({
    table: structuredTableSchema,
    key: z.string(),
    patch: z.record(z.string(), scalarSchema),
  })).optional(),
  rowDeletes: z.array(z.object({
    table: structuredTableSchema,
    key: z.string(),
  })).optional(),
  session: z.object({
    inworldStart: z.string(),
    inworldEnd: z.string().optional(),
    sceneId: z.string().optional(),
    actionSummary: z.string(),
    deltas: z.unknown().optional(),
    newCanon: z.unknown().optional(),
    worldAdvances: z.unknown().optional(),
    notes: z.string().optional(),
    source: z.string().optional(),
  }),
});

const commitSchema = z.object({
  turnId: z.string().min(1),
  txId: z.string().min(1),
  expectedSaveId: z.string(),
  saveTo: z.string(),
  preconditions: z.array(z.object({
    range: z.string().min(1),
    equals: scalarSchema,
  })).optional(),
  sheetWrites: z.array(z.object({
    range: z.string().min(1),
    values: z.array(z.array(scalarSchema)),
  })).optional(),
  docAppends: z.array(z.object({
    documentKey: docKeySchema,
    text: z.string(),
  })).optional(),
  semantic: semanticSchema.optional(),
});

function toolJson(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function buildServer() {
  const server = new McpServer(
    {
      name: "rpg-v2-runtime",
      title: "RPG V2 Runtime",
      version: "2.10.0",
    },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.registerTool(
    "runtime_health",
    {
      title: "Runtime health",
      description:
        "Read the authoritative RPG V2 save id, world time, location, scene, Google connectivity state, and whether writes are currently enabled.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if(config.runtimeMaintenance)return toolJson({ok:true,engineVersion:RULESET_VERSION,saveId:"LAB-MAINTENANCE",
       writesEnabled:false,runtimeControl:config.runtimeControl});
      if(config.legacyRuntimeDisabled)return toolJson({ok:true,engineVersion:RULESET_VERSION,
       saveId:config.rpgLabStorage==="google-docs"||config.rpgLabRequireDocsForNew?"LAB-DOCS":"LAB-PREPARE",worldTime:null,sceneId:null,locationId:null,
       storage:config.rpgLabRequireDocsForNew?"mixed":config.rpgLabStorage,legacyRuntimeDisabled:true,writesEnabled:config.allowWrites,runtimeControl:config.runtimeControl,
       rawCommitsEnabled:false,worldSimulationV3:"READ_ONLY_PROPOSALS"});
      const state = await sheetsBatchGet(config.files.TEMP_RUNTIME, [
        "CONTROL!B2",
        "CONTROL!B5",
        "CONTROL!B6",
        "CONTROL!B8",
      ]);
      return toolJson({
        ok: true,
        engineVersion: RULESET_VERSION,
        architectureVersion: "world-automation-v2",
        runtimeControl:config.runtimeControl,
        bridgeIntegration:bridgeFeatureStatus(),
        worldSimulationV3: config.worldSimV3Enabled ? "READ_ONLY_PROPOSALS" : "DISABLED",
        hudUiVersion: HUD_UI_VERSION,
        writesEnabled: config.allowWrites,
        rawCommitsEnabled: config.allowRawCommits,
        saveId: state["CONTROL!B2"]?.[0]?.[0] ?? null,
        worldTime: state["CONTROL!B5"]?.[0]?.[0] ?? null,
        locationId: state["CONTROL!B6"]?.[0]?.[0] ?? null,
        sceneId: state["CONTROL!B8"]?.[0]?.[0] ?? null,
      });
    },
  );

  if(config.runtimeMaintenance)return server;
  if(!config.legacyRuntimeDisabled){
  server.registerTool(
    "get_turn_context",
    {
      title: "Get RPG turn context",
      description:
        "Load one compact authoritative context packet for an RPG turn. For a substantive NPC reply, pass actorRefs or actorIds and requireNpcContextGate=true (the gate also defaults on for explicit actors). Explicit actors bypass player-location filtering and receive live state, durable identity resolution, knowledge, social memory, open threads, bounded recent System chat, KEY-NPC activity rules and actor-linked clocks. The returned actorContext.contextGate.readyForSubstantiveReply must be true before rendering a substantive NPC reply. Stable identities that are not currently materialized are reported as dormant/rematerialization-required instead of being recreated, and stale KEY-NPC snapshots can require off-screen causal advancement before dialogue.",
      inputSchema: turnContextSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => toolJson(await getTurnContext(input)),
  );

  server.registerTool(
    "resolve_routine_action",
    {
      title: "Resolve routine RPG action",
      description:
        "Read-only calculator for player-selected routine actions. Computes canonical walking routes/time, deterministic prices from numeric service ranges, routine service durations, and a semanticDraft for commit_turn. It never chooses a destination, purchase, meal, lodging, sleep duration or service for Shura and never commits anything.",
      inputSchema: routineActionSchema,
      annotations: { readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false },
    },
    async (input) => toolJson(await resolveRoutineAction(input as any)),
  );

  server.registerTool(
    "prepare_turn",
    {
      title: "Prepare RPG commit",
      description:
        "Validate a turn and build its manifest without writing. Semantic fast-path commits resolve XP, specialization progress, row addressing and structured session logging inside the engine.",
      inputSchema: commitSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => toolJson(await prepareCommit({ ...input, dryRun: true })),
  );

  server.registerTool(
      "commit_turn",
      {
        title: "Commit RPG turn",
        description:
          "Commit an RPG turn. Ordinary gameplay must use one semantic fast-path payload; raw sheet commits are disabled by default and reserved for deliberate migration/repair. Prefer one semantic fast-path payload: route meaningful social context through socialMemoryEvents/threadEvents/chatEvents, update only affected live-state rows, append reusable permanent knowledge to the appropriate LIVE document via docAppends, write the valid SESSION_LOG transaction, then verify current state. Chat direction/participants are validated. Resolving or expiring a thread with a non-NONE promoteTarget requires same-transaction destination evidence via promoteRef. Fleeting dialogue should not be persisted merely because it occurred.",
        inputSchema: commitSchema,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input) => toolJson(await commitTurn({ ...input, dryRun: false })),
    );


  server.registerResource(
    "rpg-hud-v2",
    HUD_RESOURCE_URI,
    {},
    async () => ({
      contents: [
        {
          uri: HUD_RESOURCE_URI,
          mimeType: "text/html;profile=mcp-app",
          text: HUD_HTML,
          _meta: {
            ui: {
              prefersBorder: false,
            },
            "openai/ui": {
              availableDisplayModes: ["inline"],
            },
          },
        },
      ],
    }),
  );

  server.registerTool(
    "render_hud",
    {
      title: "Render RPG HUD",
      description:
        "Render the compact player-facing System HUD from the latest committed authoritative state. Use after a committed gameplay turn when a visual status card improves the response; never use it as a source of hidden GM information.",
      inputSchema: z.object({}),
      outputSchema: hudSnapshotSchema,
      _meta: {
        ui: { resourceUri: HUD_RESOURCE_URI },
        "openai/outputTemplate": HUD_RESOURCE_URI,
        "openai/toolInvocation/invoking": "Обновляю HUD…",
        "openai/toolInvocation/invoked": "HUD обновлён.",
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const snapshot = await getHudSnapshot();
      return {
        structuredContent: snapshot,
        content: [{
          type: "text" as const,
          text:
            `HUD: ${snapshot.name}, уровень ${snapshot.level}, день ${snapshot.day}, ${snapshot.time}; HP ${snapshot.resources.hp.current}/${snapshot.resources.hp.max}, выносливость ${snapshot.resources.stamina.current}/${snapshot.resources.stamina.max}, мана ${snapshot.resources.mana.current}/${snapshot.resources.mana.max}; сытость ${snapshot.resources.satiety.current}/${snapshot.resources.satiety.max}, гидратация ${snapshot.resources.hydration.current}/${snapshot.resources.hydration.max}; деньги ${snapshot.resources.money}c; XP ${snapshot.resources.generalXp.current}/${snapshot.resources.generalXp.max}.`,
        }],
      };
    },
  );


  server.registerTool(
    "render_current_hud",
    {
      title: "Render current RPG HUD",
      description:
        "Display the current authoritative player-visible HUD. Reads authoritative runtime state server-side and does not advance time or modify state.",
      inputSchema: z.object({}),
      outputSchema: hudSnapshotSchema,
      _meta: {
        ui: { resourceUri: HUD_RESOURCE_URI },
        "openai/outputTemplate": HUD_RESOURCE_URI,
        "openai/toolInvocation/invoking": "Обновляю HUD…",
        "openai/toolInvocation/invoked": "HUD обновлён.",
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const snapshot = await getHudSnapshot();
      return {
        structuredContent: snapshot,
        content: [{
          type: "text" as const,
          text:
            `HUD: ${snapshot.name}, уровень ${snapshot.level}, день ${snapshot.day}, ${snapshot.time}; HP ${snapshot.resources.hp.current}/${snapshot.resources.hp.max}, выносливость ${snapshot.resources.stamina.current}/${snapshot.resources.stamina.max}, мана ${snapshot.resources.mana.current}/${snapshot.resources.mana.max}; сытость ${snapshot.resources.satiety.current}/${snapshot.resources.satiety.max}, гидратация ${snapshot.resources.hydration.current}/${snapshot.resources.hydration.max}; деньги ${snapshot.resources.money}c; XP ${snapshot.resources.generalXp.current}/${snapshot.resources.generalXp.max}.`,
        }],
      };
    },
  );


  server.registerTool(
    "simulate_exertion",
    {
      title: "Simulate stamina exertion",
      description:
        "Read-only deterministic calculator for Current Stamina and Stamina Ceiling costs. It never changes campaign state.",
      inputSchema: z.object({
        actionId: z.string().min(1),
        durationMinutes: z.number().nonnegative().optional(),
        count: z.number().nonnegative().optional(),
        current: z.number().nonnegative(),
        ceiling: z.number().nonnegative(),
        baseMax: z.number().positive(),
        endurance: z.number().positive(),
        competenceLevel: z.number().nonnegative().optional(),
        specializationStars: z.number().nonnegative().optional(),
        loadMultiplier: z.number().nonnegative().optional(),
        environmentMultiplier: z.number().nonnegative().optional(),
        conditionMultiplier: z.number().nonnegative().optional(),
        recoveryMultiplier: z.number().nonnegative().optional(),
        explicitEfficiencyMultiplier: z.number().nonnegative().optional(),
        explicitCeilingMultiplier: z.number().nonnegative().optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => toolJson(resolveExertion(input)),
  );

  server.registerTool(
    "simulate_rest",
    {
      title: "Simulate stamina recovery",
      description:
        "Read-only deterministic calculator for ordinary break, short rest, or full useful sleep. It never changes campaign state.",
      inputSchema: z.object({
        restId: z.enum(["rest.break", "rest.short", "rest.full"]),
        durationMinutes: z.number().nonnegative(),
        current: z.number().nonnegative(),
        ceiling: z.number().nonnegative(),
        baseMax: z.number().positive(),
        endurance: z.number().positive(),
        recoveryMultiplier: z.number().nonnegative().optional(),
        usefulSleep: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => toolJson(resolveRest(input)),
  );

  server.registerTool(
    "simulate_injury",
    {
      title: "Simulate physical injury",
      description:
        "Read-only deterministic physical injury/toxin simulation. The physically plausible severity range is established first; seeded randomness then selects within it. It never changes campaign state.",
      inputSchema: z.object({
        seed: z.string().min(1),
        weaponForce: z.enum(["light", "solid", "heavy", "extreme"]),
        hitQuality: z.enum(["glancing", "ordinary", "direct", "exceptional"]),
        location: z.enum(["head_face", "neck", "torso_chest", "torso_abdomen", "arm", "hand", "leg", "foot"]),
        armorMitigation: z.number().nonnegative().optional(),
        endurance: z.number().positive(),
        tags: z.array(z.string()).optional(),
        toxin: z.object({
          class: z.enum(["weak", "medium", "strong", "extreme"]),
          doseModifier: z.number().optional(),
          deliveryModifier: z.number().optional(),
          specificImmunity: z.number().nonnegative().optional(),
          protection: z.number().nonnegative().optional(),
        }).optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => toolJson(resolveInjurySimulation(input)),
  );

  }
  server.registerTool(
    "rpg_lab_campaign_inventory",
    {
      title:"RPG Lab: list current and archived isolated campaigns",
      description:"READ ONLY. Shows saved RPG Lab project/session IDs, revisions, game clocks and archive flags. Use to find old campaigns before a clean start. Does not list legacy Shura saves or hidden memories. No deletion, creation or migration.",
      inputSchema:z.object({includeArchived:z.boolean().default(false)}),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await listLabCampaignInventory(input.includeArchived));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_INVENTORY_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_archive_campaigns",
    {
      title:"RPG Lab: reversible archive of selected older campaigns",
      description:"WRITE ACTION. Archive ONLY explicitly supplied RPG Lab project/session pairs using their current expectedRevision. Requires explicit player request and confirmation phrase. No delete; blocks further gameplay commits, hides archived sessions from active index, leaves old event archive and Shura intact. Never call to wipe all data without inventory review.",
      inputSchema:z.object({
        confirm:z.literal("ARCHIVE_RPG_LAB_ONLY"),
        reason:z.string().min(8).max(300),
        targets:z.array(z.object({
          projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
          sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
          expectedRevision:z.number().int().min(1),
        })).min(1).max(4),
      }),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await archiveLabCampaigns(input.targets,input.reason));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_ARCHIVE_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_install_danmachi_world",
    {
      title:"RPG Lab: install fresh DanMachi canon templates into a new project",
      description:"WRITE ACTION. Create a brand new DanMachi project/pack with broad anime character cores, character speech idiolects, fog-ready setting and conditional story arcs. Does NOT create a campaign session, overwrite any old project or import earlier Linos/Daedalus memories. The project ID must be unused. Use only after the user chooses a new fresh world.",
      inputSchema:z.object({
        confirm:z.literal("INSTALL_NEW_DANMACHI_WORLD"),
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
      }),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await installFreshDanmachiWorld(input.projectId));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_WORLD_INSTALL_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_story_paths",
    {
      title:"RPG Lab: preview causal and alternative DanMachi plot routes",
      description:"READ ONLY, GM PRIVATE. Review arcs and beats actually enabled by confirmed story flags, with missing prerequisites, mutually exclusive routes and independently trained NPC techniques. Canon scenes are anchors, not mandatory occurrences. Do not show hidden future events to the player.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabStoryOptions(loadLabSessionFromKv,input.projectId,input.sessionId));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_STORY_READ_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_player_fog",
    {
      title:"RPG Lab: player-known map and lore only",
      description:"READ ONLY. Reveal only previously observed, reported or documented player knowledge and discovered areas. Explicitly excludes GM-only secrets, NPC private memories and hidden story arc blueprint. Use this for player-facing journal and map instead of leaking the GM scene brief.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabPlayerFog(loadLabSessionFromKv,input.projectId,input.sessionId));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_FOG_READ_FAILED"});}
    },
  );

  server.registerTool(
    "rpg_lab_create_campaign",
    {
      title:"RPG Lab: create a clean, isolated campaign",
      description:"WRITE ACTION. Creates a NEW versioned RPG Lab campaign in its own KV keyspace, including an optional natural, unblessed Linos profile when characterProfile=linos and the world is DanMachi. Does not select location unless supplied. NEW campaigns use strict NPC roleplay commit validation by default; existing campaigns remain compatible. Never modifies Shura or an existing campaign. Only invoke on an explicit user decision to begin a campaign.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        gameClock:z.string().min(1).max(100),
        characterProfile:z.enum(["none","linos"]).default("none"),
        locationId:z.string().min(1).max(80).optional(),
      }),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await createLabCampaign(input));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_CREATE_FAILED"});}
    },
  );

  server.registerTool(
    "rpg_lab_read_event",
    {
      title:"RPG Lab: recover one archived campaign event",
      description:"READ ONLY. Retrieve the exact confirmed prior turn by its sourceRef from a separate RPG Lab campaign event ledger, even when its summary has rolled out of the active session. Never touches the Shura save.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sourceRef:z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabConfirmedEvent(input.projectId,input.sessionId,input.sourceRef));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_EVENT_READ_FAILED"});}
    },
  );

  server.registerTool(
    "rpg_lab_read_session",
    {
      title:"RPG Lab: audit authoritative isolated session state",
      description:"READ ONLY. Return the actual player.linos state, resources, stats, inventory, location and a paginated index of confirmed events in one named RPG Lab session. Also reports revision, archive count and NPC memory/feature counts without exposing private NPC memories. Never writes, advances time, or reads the legacy Shura save. Use before reconciling narrative state with saved mechanics.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        eventOffset:z.number().int().min(0).max(1000000).optional(),
        eventLimit:z.number().int().min(1).max(40).optional(),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{
        const {session,sessionRevision,packRevision}=await loadLabSessionFromKv(input.projectId,input.sessionId);
        const offset=input.eventOffset??0;
        const limit=input.eventLimit??30;
        return toolJson({
          ok:true,
          schema:"RPG_LAB_SESSION_AUDIT_V1",
          projectId:input.projectId,
          sessionId:input.sessionId,
          revision:sessionRevision,
          packRevision,
          gameClock:session.gameClock,
          player:session.player,
          discovered:session.discovered,
          activeEventCount:session.events.length,
          archivedEventCount:session.archivedEventCount??0,
          eventOffset:offset,
          eventLimit:limit,
          events:session.events.slice(offset,offset+limit),
          npcIndex:Object.entries(session.npcs).map(([npcId,npc])=>({
            npcId,
            memoryCount:npc.memories.length,
            featureCount:Object.keys(npc.perceptions??{}).length,
            relationshipCount:Object.keys(npc.relationships??{}).length,
            hasCurrentGoal:!!npc.currentGoal,
          })),
          worldEventCount:session.worldEvents?.length??0,
          roleplayGuard:session.roleplayGuard??"legacy",
          readOnly:true,
          legacySaveTouched:false,
        });
      }catch(error){
        return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_SESSION_AUDIT_FAILED"});
      }
    },
  );

  server.registerTool(
    "rpg_runtime_guide",
    {
      title:"RPG Runtime Bridge: GM instruction and tool usage guide",
      description:"READ ONLY. Return a durable GM-only operating manual listing every supported Legacy/Shura and RPG Lab workflow, exact tool names, boundaries between read/previews/writes, and how to use canon, NPC private memory, strict scene validation and offscreen project continuity. Use at the beginning of a new roleplay conversation, after a context reset, or when unsure which tool to call. This is not proof of any game event.",
      inputSchema:z.object({}),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async ()=>{
      try{return toolJson(getRpgBridgeGmGuide());}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_GM_GUIDE_FAILED"});}
    },
  );

  server.registerTool(
    "rpg_lab_world_cycle",
    {
      title:"RPG Lab: source-backed independent NPC world cycle",
      description:"READ ONLY, GM PRIVATE. Unified NPC situation assessment, autonomous intent, canonical temperament cues, social encounters, owned offscreen research and traceable rumor candidates for the specified actual RPG Lab campaign and game-time window. Returns only proposals and no guaranteed research, NPC speech or rewards. Use before advancing in-world time and during major discoveries. Decisions and outcomes must be adjudicated and committed in rpg_lab_commit_event with source refs and strict narrationPlan.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        npcIds:z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/)).min(1).max(16),
        toMinute:z.number().int().min(0).max(1e9),
        maxPerActor:z.number().int().min(1).max(8).optional(),
        focusEventRef:z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/).optional(),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabRoleplayWorldCycle(loadLabSessionFromKv,input));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_WORLD_CYCLE_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_scene_context",
    {
      title:"RPG Lab: load an NPC scene with private character memories",
      description:"READ ONLY, GM PRIVATE. Preferred first step BEFORE every meaningful RPG Lab NPC scene. Source-backed per-NPC canon anchors, current mood, remembered conversations, prior refusals, first-sighting cues, ongoing research and individual knowledge. Supports toMinute for offscreen project reviews. Unlike generic world_v3 this requires NO legacy Shura saveId. Never copy NPC private thoughts into player-visible narration.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        npcIds:z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/)).max(8).default([]),
        dialogueText:z.string().min(1).max(6000).optional(),
        eventRef:z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/).optional(),
        featureIds:z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/)).max(24).optional(),
        maxMemories:z.number().int().min(1).max(24).optional(),
        toMinute:z.number().int().min(0).max(1e9).optional(),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabRoleplayScene(loadLabSessionFromKv,input));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_ROLEPLAY_SCENE_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_mention_context",
    {
      title:"RPG Lab: retrieve mentioned DanMachi NPC cores and their own memories",
      description:"READ ONLY, GM PRIVATE. Detect actually named NPCs in dialogue, load canon-informed deep personality cores, voice, personal memories and individual relations from this exact isolated campaign. Naming is NOT witnessing or physical presence. Ambiguous names are reported instead of guessing. Never reveal private thoughts to the player or share one NPC's memories with another.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        dialogueText:z.string().min(1).max(6000),
        maxActors:z.number().int().min(1).max(8).optional(),
        maxMemories:z.number().int().min(1).max(24).optional(),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await readLabMentionedNpcDialogue(loadLabSessionFromKv,input));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_MENTION_CONTEXT_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_promote_original_npc",
    {
      title:"RPG Lab: atomically register a fully evidenced original NPC",
      description:"WRITE ACTION, GM ONLY. Promote a background original NPC to a full private character core only after a confirmed encounter AND a separately witnessed independent decision. Requires explicit confirmation and both current pack/session revisions. Atomically writes pack and this session; refuses archived and Drive-controlled campaigns. Does not advance time, grant friendship, modify existing NPCs or touch Shura. Never call for a hypothetical NPC.",
      inputSchema:z.object({
        confirm:z.literal("PROMOTE_CONFIRMED_ORIGINAL_NPC"),
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        expectedPackRevision:z.number().int().min(1),
        expectedSessionRevision:z.number().int().min(1),
        seed:z.object({
          npcId:z.string().min(1).max(80),publicName:z.string().min(1).max(150),
          workplaceId:z.string().min(1).max(80),observedAppearance:z.string().min(1).max(500),
          firstEncounterRef:z.string().min(1).max(80),
          independentChoiceRef:z.string().min(1).max(80),
          witnessNpcId:z.string().min(1).max(80)
        }),
        profile:z.record(z.string(),z.unknown()),
      }),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await promoteLabOriginalNpc({...input,profile:input.profile as LabNpc}));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_ORIGINAL_PROMOTION_FAILED"});}
    },
  );
  server.registerTool(
    "rpg_lab_review_narration",
    {
      title:"RPG Lab: check a planned NPC scene against saved knowledge",
      description:"READ ONLY, GM PRIVATE. Check actor beats, sourceRef memories, sighting familiarity, prior stance, claims of measured vs rumored facts, and important scene focus. Use to revise an NPC scene before showing it. Does not generate dialogue or guarantee canonical phrasing. Strict/new campaigns also validate the same structured plan when the confirmed event is committed.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        expectedSessionRevision:z.number().int().min(1),
        npcIds:z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/)).min(1).max(8),
        contextEventRef:z.string().regex(/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/).optional(),
        requiredMemoryRefs:z.array(z.object({
          npcId:z.string().min(1),sourceRef:z.string().min(1),
        })).max(16).optional(),
        beats:z.array(z.object({
          actorId:z.string().min(1),
          kind:z.enum(["speech","action","reaction"]),
          summary:z.string().min(1).max(400),
          factRefs:z.array(z.string().min(1)).max(16),
          featureRefs:z.array(z.object({
            featureId:z.string().min(1),
            knowledge:z.enum(["seen","heard","either"]),
          })).max(16).optional(),
          worldClaims:z.array(z.object({
            factId:z.string().min(1),
            assertion:z.enum(["established","tentative","reported"]),
          })).max(16).optional(),
          decision:z.object({
            subjectId:z.string().min(1),
            stance:z.enum(["accept","refuse","counteroffer","defer",
              "challenge","withdraw","ignore","approach","confront","cooperate","avoid"]),
            revision:z.number().int().min(1).optional(),
          }).optional(),
          projectId:z.string().min(1).optional(),
        })).min(1).max(32),
      }),
      annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
    },
    async input=>{
      try{return toolJson(await reviewLabRoleplayScene(loadLabSessionFromKv,input));}
      catch(error){return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_NARRATION_REVIEW_FAILED"});}
    },
  );

  server.registerTool(
    "rpg_lab_commit_event",
    {
      title:"RPG Lab: commit ONE confirmed campaign event",
      description:"WRITE ACTION. Advance only the named isolated RPG Lab session by a source-backed confirmed event (CAS revision). Strict/new campaigns REQUIRE event.narrationPlan:{npcIds,beats} whenever an NPC actively reacts, decides, interacts or owns work; in long game-time advances with active NPCs, event.worldCycleReview:{fromMinute,toMinute,actorReviews} is also required; each beat identifies actorId, kind, summary, factRefs and relevant featureRefs/worldClaims/decision/projectId. First load a private scene brief via simulate_world_v3 world_review rpgLabSceneV1; strict commits reject skipped reactions, unverified extraordinary claims and omitted due work. No simulated loot/rewards from previews. Do not modify unrelated campaigns or Shura. Never use for hypothetical scenes or unsupported player actions.",
      inputSchema:z.object({
        projectId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        sessionId:z.string().regex(/^[A-Za-z0-9_-]{3,64}$/),
        expectedRevision:z.number().int().min(1),
        expectedPackRevision:z.number().int().min(1).optional(),
        event:z.record(z.string(),z.unknown()),
      }),
      annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    },
    async input=>{
      try{
       return toolJson(await commitLabCampaignEvent({
        projectId:input.projectId,sessionId:input.sessionId,
        expectedRevision:input.expectedRevision,
        expectedPackRevision:input.expectedPackRevision,
        event:input.event as LabConfirmedEvent,
       }));
      }catch(error){
       return toolJson({ok:false,error:error instanceof Error?error.message:"LAB_COMMIT_FAILED"});
      }
    },
  );

  server.registerTool(
    "simulate_world_v3",
    {
      title: "RPG V3: batch world simulations",
      description: "READ ONLY. For Google-Docs-only campaigns use world_review payload.rpgLabDocumentV2 (prepare, lookup, plan_write or repair_views, explicit source document IDs; no server save). In multi-document mode read heroPresentation/current and confirm readyForPlay. Apply the master write first, then projectionPlans with Google Docs CAS and readback; never use server event commits for these campaigns. Calculate bounded world proposals. For RPG Lab scenes use world_review payload.rpgLabSceneV1 with projectId,sessionId,npcIds to obtain private personal memory, canon, mood and commitments. For time advance use rpgLabTickV1; to check planned narration use rpgLabNarrationV1 with saved revision, actor beats and event context. These are optional read-only probes but strict/new RPG Lab sessions REQUIRE a source-linked narrationPlan when committing meaningful NPC events. Never treat this calculation as a game commit.",
      inputSchema: z.object({
        expectedSaveId: z.string().min(1),
        jobs: z.array(z.object({
          id: z.string().min(1).max(180),
          operation: z.enum(WORLD_V3_OPERATIONS),
          payload: z.record(z.string(), z.unknown()),
        })).min(1).max(12),
      }),
      annotations: { readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false },
    },
    async (input) => {
      if (!config.worldSimV3Enabled) return toolJson({ ok:false, code:"WORLD_V3_DISABLED" });
      try {
        return toolJson(await simulateWorldV3BatchLive(input as WorldV3BatchRequest));
      } catch (error) {
        const stale = error instanceof Error && error.message === "WORLD_V3_STALE_SAVE";
        return toolJson({ ok:false, code:stale ? "WORLD_V3_STALE_SAVE" : "WORLD_V3_SIMULATION_REJECTED" });
      }
    },
  );

  server.registerTool(
    "rng_int",
    {
      title: "Deterministic RPG random integer",
      description:
        "Resolve bounded RPG randomness deterministically from an explicit seed. Use only after the physically possible outcome range has already been established.",
      inputSchema: z.object({
        seed: z.string().min(1),
        min: z.number().int(),
        max: z.number().int(),
      }).refine((v) => v.max >= v.min, { message: "max must be >= min" }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ seed, min, max }) => toolJson({ value: intBetween(seed, min, max) }),
  );

  return server;
}

const mcpHandler = createMcpHandler(() => buildServer());

export async function handleMcp(request: Request): Promise<Response> {
  if((config.runtimeMaintenance||config.legacyRuntimeDisabled)&&request.method==="POST"){
    // Also guard the transport: an already-initialized client cannot invoke a
    // formerly registered write tool after the migration fence is set.
    const allowed=(m:unknown)=>{
      if(!m||typeof m!=="object"||Array.isArray(m))return false;
      const call=m as {method?:string;params?:{name?:string}};
      const name=call.params?.name??"";
      const safeTool=config.runtimeMaintenance?name==="runtime_health":
       name==="runtime_health"||name==="simulate_world_v3"||name==="rng_int"||
       ["rpg_lab_campaign_inventory","rpg_lab_archive_campaigns","rpg_lab_install_danmachi_world",
        "rpg_lab_story_paths","rpg_lab_player_fog","rpg_lab_create_campaign","rpg_lab_read_event",
        "rpg_lab_read_session","rpg_runtime_guide","rpg_lab_world_cycle","rpg_lab_scene_context",
        "rpg_lab_mention_context","rpg_lab_promote_original_npc","rpg_lab_review_narration","rpg_lab_commit_event"].includes(name);
      return ["initialize","notifications/initialized","ping","tools/list","resources/list","resources/templates/list","prompts/list"].includes(call.method??"")||
       call.method==="tools/call"&&safeTool;
    };
    let message:unknown;
    try{message=await request.clone().json();}catch{return Response.json({error:"LAB_MIGRATION_MAINTENANCE"}, {status:503});}
    if(!(Array.isArray(message)?message.length>0&&message.every(allowed):allowed(message)))
     return Response.json({error:config.runtimeMaintenance?"LAB_MIGRATION_MAINTENANCE":"LEGACY_RUNTIME_DISABLED"},{status:config.runtimeMaintenance?503:410});
  }
  return await mcpHandler.fetch(request);
}

export async function diagnoseMcp(): Promise<{
  ok: boolean;
  httpStatus: number;
  contentType: string | null;
  protocolVersion: string | null;
  serverName: string | null;
  serverVersion: string | null;
  toolsCapability: boolean;
  resourcesCapability: boolean;
}> {
  const req = new Request("https://diag.local/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "rpg-runtime-diag", version: "2.10.0" },
      },
    }),
  });

  const response = await mcpHandler.fetch(req);
  const text = await response.text();
  let data: any = null;

  try {
    data = JSON.parse(text);
  } catch {
    // Streamable HTTP may frame the JSON-RPC response as SSE:
    // event: message
    // data: { ...json... }
    const dataLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"));
    if (dataLine) {
      try {
        data = JSON.parse(dataLine.slice(5).trim());
      } catch {
        data = null;
      }
    }
  }

  return {
    ok: response.ok && Boolean(data?.result),
    httpStatus: response.status,
    contentType: response.headers.get("content-type"),
    protocolVersion: data?.result?.protocolVersion ?? null,
    serverName: data?.result?.serverInfo?.name ?? null,
    serverVersion: data?.result?.serverInfo?.version ?? null,
    toolsCapability: Boolean(data?.result?.capabilities?.tools),
    resourcesCapability: Boolean(data?.result?.capabilities?.resources),
  };
}

