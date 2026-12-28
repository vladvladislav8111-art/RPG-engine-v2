import type {WorldRegistry} from "./world_registry_archive.ts";
/** Roleplay-specific, source-backed RPG Lab tool adapter.
 * No dependency on any legacy Shura saveId or world-context packet.
 * Purely read-only, GM-private; does not decide dialogue or mutate state.
 */
import {buildLabSceneBrief,dueLabWorldProjects} from "./living_world.ts";
import {readLabAmbientRumors} from "./ambient_rumors.ts";
import {findLabNpcMentions,recallLabNpcPersonalMemories,readLabMentionedNpcCores} from "./npc_mentions.ts";
import {narrativeMinute} from "./events.ts";
import {previewLabLivingWorldCycle} from "./living_world_cycle_v2.ts";
import {previewLabStoryPaths} from "./story_consequences.ts";
import {readLabPublicFog} from "./fog_of_war.ts";
import {reviewLabNarration,type LabNarrativeReviewRequest} from "./narrative_guard.ts";
import type {LabPack} from "./engine.ts";
import {readDanmachiEraNpcContext} from "./danmachi_era_cores_v2.ts";
import {proposeDanmachiNpcIntentCycle,type DanmachiActorSignal} from "./danmachi_intentions_v2.ts";
import {auditDanmachiEraScene,type DanmachiNarrativeBeat} from "./danmachi_scene_audit_v2.ts";
import {readOrarioPlayerHud} from "./orario_player_event.ts";
import {readOrarioPlayerAnchors,readOrarioGmAnchors} from "./orario_player_anchors.ts";
import {previewArmyBalance} from "./danmachi_shadow_balance.ts";
import {readPrivateNpcSuspicion} from "./danmachi_suspicion.ts";
import {RPG_LAB_SCENE_REMINDER,RPG_BRIDGE_GM_GUIDE_VERSION,
 CHROMA_GM_WELCOME_CARD,CHROMA_GM_FIVE_POST_CHECK} from "./gm_guide.ts";
import type {LabSession,LabMemory} from "./session.ts";
import type {RecallPair} from "./npc_memory_archive.ts";

type Loaded={
 pack:LabPack;packRevision:number;session:LabSession;sessionRevision:number;
 readArchivedMemories?:(ids:string[])=>Promise<Record<string,LabMemory[]>>;
 recallOwnedRefs?:(pairs:RecallPair[])=>Promise<void>;
 recallRegistry?:(beats:import("./narrative_guard.ts").LabNarrativeBeat[])=>Promise<WorldRegistry>;
};
export type LabRoleplayLoader=(projectId:string,sessionId:string)=>Promise<Loaded>;
const good=(s:unknown)=>typeof s==="string"&&/^[A-Za-z0-9_-]{3,64}$/.test(s);
const loadExact=async(load:LabRoleplayLoader,projectId:string,sessionId:string)=>{
 if(!good(projectId)||!good(sessionId))
  throw Error("LAB_ROLEPLAY_REF_INVALID");
 const snapshot=await load(projectId,sessionId);
 if(snapshot.pack.projectId!==projectId||
    snapshot.session.projectId!==projectId||
    snapshot.session.sessionId!==sessionId)
  throw Error("LAB_ROLEPLAY_SOURCE_MISMATCH");
 return snapshot;
};
export type LabRoleplaySceneRequest={
 projectId:string;sessionId:string;npcIds?:string[];
 eventRef?:string;featureIds?:string[];maxMemories?:number;
 toMinute?:number;dialogueText?:string;
 danmachiSignals?:DanmachiActorSignal[];
};
export async function readLabRoleplayScene(load:LabRoleplayLoader,
 request:LabRoleplaySceneRequest){
 const s=await loadExact(load,request.projectId,request.sessionId);
 const mentionLookup=request.dialogueText===undefined?null:
  findLabNpcMentions(s.pack,request.dialogueText,8);
 const npcIds=[...new Set([...(request.npcIds??[]),
   ...(mentionLookup?.npcIds??[])])];
 // A Chroma solo Dungeon scene needs the GM card and cadence too.
 if(npcIds.length>8||(npcIds.length===0&&
   s.session.player.hero?.id!=="hero.chroma"))
  throw Error("LAB_ROLEPLAY_SCENE_NPC_SELECTION_INVALID");
 if(request.eventRef&&s.recallOwnedRefs)await s.recallOwnedRefs(npcIds.map(npcId=>({npcId,sourceRef:request.eventRef!})));
 const brief=buildLabSceneBrief(s.pack,s.session,{
  npcIds,eventRef:request.eventRef,
  featureIds:request.featureIds,maxMemories:request.maxMemories??8,
 });
 const archive=request.dialogueText!==undefined&&s.readArchivedMemories?await s.readArchivedMemories(npcIds):{};
 const dialogueMemories=request.dialogueText===undefined?[]:
  npcIds.map(npcId=>({npcId,
   memories:recallLabNpcPersonalMemories(
    s.session,npcId,request.dialogueText!,request.maxMemories??8,archive[npcId]??[])}));
 const from=narrativeMinute(s.session.gameClock);
 const to=request.toMinute;
 const autonomousProfile=s.pack.autonomyRules?.profilePolicy==="profile_v1";
 if(to!==undefined&&(from===null||!Number.isSafeInteger(to)||
   to<from||(!autonomousProfile&&to-from>10080)))
  throw Error("LAB_ROLEPLAY_SCENE_TICK_INVALID");
 const previewTo=from===null?null:Math.min(to??from,from+10080);
 const due=to!==undefined?dueLabWorldProjects(s.session.worldProjects,to):[];
 const worldCycle=from!==null?
   previewLabLivingWorldCycle(s.pack,s.session,{
     npcIds,fromMinute:from,toMinute:previewTo!,
     focusEventRef:request.eventRef,maxPerActor:2,
   }):null;
 const answer={...brief,schema:"RPG_LAB_ROLEPLAY_CONTEXT_V1",
  packRevision:s.packRevision,sessionRevision:s.sessionRevision,
  sourceAttestedBySave:true,
  gmReminderVersion:RPG_BRIDGE_GM_GUIDE_VERSION,
  gmReminder:RPG_LAB_SCENE_REMINDER,
   ...(s.session.player.hero?.id==="hero.chroma"?{
    gmWelcomeCard:CHROMA_GM_WELCOME_CARD,
    gmPostCadence:{
     confirmedPosts:s.session.gmPostCadence?.count??0,
     exactTrackingStarted:s.session.gmPostCadence!==undefined,
     reminderDue:(s.session.gmPostCadence?.count??0)>0&&
      (s.session.gmPostCadence!.count%5===0),
     nextReminderAt:5*(Math.floor((s.session.gmPostCadence?.count??0)/5)+1),
     reminderWhenDue:(s.session.gmPostCadence?.count??0)>0&&
      (s.session.gmPostCadence!.count%5===0)?CHROMA_GM_FIVE_POST_CHECK:[],
     instruction:"One gmPostRef per visible game reply; reuse it for every server event inside that reply.",
    },
    npcPersonalRecallCues:npcIds.map(npcId=>({
     npcId,name:s.pack.npcProfiles[npcId].name,
     sources:(s.session.npcs[npcId]?.memories??[]).slice(-3).map(m=>({
      sourceRef:m.sourceRef,channel:m.channel??"unspecified",
      learnedAt:m.learnedAt,sourceActor:m.sourceActor??null,
      relayedSourceRef:m.relayedSourceRef??null,
      perceivedFact:(m.perceivedFact??m.summary).slice(0,160),
     })),
     mentionedDoesNotMeanPresent:true,
     memoriesCannotTransferBetweenNpc:true,
    })),
   }:{}),
  roleplayGuard:s.session.roleplayGuard??"legacy",
  currentInworldMinute:from,
  ...(to!==undefined?{reviewThroughMinute:to}:{}),
  dueWorldProjects:due,
  ...(autonomousProfile?{engineAutonomy:{confirmedRecentWorldActions:(s.session.worldEvents??[]).slice(-12),
   previewThroughMinute:previewTo,requestedThroughMinute:to??from,
   previewTruncated:to!==undefined&&previewTo!==null&&to>previewTo,
   note:"These journal actions were actually committed. The forecast remains advisory; the engine resolves eligible work and reports on commit. Do not copy GM-only actions into player knowledge."}}:{}),
  localAmbientRumors:s.session.player.locationId?
   readLabAmbientRumors(s.session,s.session.player.locationId,6):[],
  ambientRumorsAreUnverified:true,
  ...(mentionLookup?{resolvedByDialogue:mentionLookup,
    dialogueRelevantPersonalMemories:dialogueMemories,
    dialogueLookupDoesNotProveWitnessing:true}:{}),
  livingWorldCycle:worldCycle,
  ...(s.pack.worldId==="danmachi.orario"?{
   danmachiEraContext:readDanmachiEraNpcContext(s.pack,s.session,npcIds,
     request.dialogueText??""),
   danmachiNpcSuspicion:readPrivateNpcSuspicion(s.session,npcIds),
   danmachiNpcIntents:from===null?null:proposeDanmachiNpcIntentCycle(
    s.pack,s.session,{npcIds,fromMinute:from,toMinute:previewTo!,
     signals:request.danmachiSignals??[]}),
  }:{}),
  ...(s.session.player.jinwoo?{
   orarioPlayerSystem:readOrarioPlayerHud(s.session),
   orarioPlayerAnchors:readOrarioPlayerAnchors(s.session,s.pack),
   orarioPrivateSceneAnchors:readOrarioGmAnchors(s.session,npcIds),
   orarioPlayerArmy:previewArmyBalance(s.session.player.jinwoo),
   playerOnlySystemMenus:true
  }:{}),
  storyRoutes:previewLabStoryPaths(s.pack,s.session),
  playerKnownSummary:{knownFacts:Object.keys(s.session.playerFog?.entries??{}).length,
   exploredAreas:Object.keys(s.session.playerFog?.areas??{}).length},
  resolutionRequired:!autonomousProfile&&due.length>0,
  mustUseSourceBoundCommit:s.session.roleplayGuard==="strict",
  note:"GM ONLY; do not disclose private memories or proposal decisions to player."};
 if(JSON.stringify(answer).length>60000)throw Error("LAB_ROLEPLAY_CONTEXT_TOO_LARGE");
 return answer;
}
/** GM-only conditional story options, separate from confirmed outcomes. */
export async function readLabStoryOptions(load:LabRoleplayLoader,
 projectId:string,sessionId:string){
 const s=await loadExact(load,projectId,sessionId);
 return {...previewLabStoryPaths(s.pack,s.session),
  packRevision:s.packRevision,sessionRevision:s.sessionRevision,
  sourceAttestedBySave:true};
}
/** Player safe: only what the player actually observed/heard/learned. */
export async function readLabPlayerFog(load:LabRoleplayLoader,
 projectId:string,sessionId:string){
 const s=await loadExact(load,projectId,sessionId);
 return {...readLabPublicFog(s.session),
   ...(s.session.player.jinwoo?{
    orarioPlayer:readOrarioPlayerHud(s.session),
    orarioPlayerAnchors:readOrarioPlayerAnchors(s.session,s.pack)
   }:{}),
   sessionRevision:s.sessionRevision};
}
export type LabRoleplayWorldCycleRequest={
 projectId:string;sessionId:string;npcIds:string[];
 toMinute:number;maxPerActor?:number;focusEventRef?:string;
};
export async function readLabRoleplayWorldCycle(load:LabRoleplayLoader,
 request:LabRoleplayWorldCycleRequest){
 const s=await loadExact(load,request.projectId,request.sessionId);
 const from=narrativeMinute(s.session.gameClock);
 if(from===null)throw Error("LAB_LIVING_CYCLE_CLOCK_OPAQUE");
 const cycle=previewLabLivingWorldCycle(s.pack,s.session,{
  fromMinute:from,toMinute:request.toMinute,npcIds:request.npcIds,
  focusEventRef:request.focusEventRef,maxPerActor:request.maxPerActor,
 });
 return {...cycle,
   ...(s.pack.worldId==="danmachi.orario"?{
    danmachiNpcIntents:proposeDanmachiNpcIntentCycle(s.pack,s.session,{
     npcIds:request.npcIds,fromMinute:from,toMinute:request.toMinute})
   }:{}),
   packRevision:s.packRevision,
  sessionRevision:s.sessionRevision,sourceAttestedBySave:true};
}
export type LabRoleplayNarrationRequest=LabNarrativeReviewRequest&{
 projectId:string;sessionId:string;
 danmachiAuditBeats?:DanmachiNarrativeBeat[];
};
export async function reviewLabRoleplayScene(load:LabRoleplayLoader,
 request:LabRoleplayNarrationRequest){
 const s=await loadExact(load,request.projectId,request.sessionId);
 if(s.recallOwnedRefs){
  const pairs=[...(request.requiredMemoryRefs??[]),...request.beats.flatMap(b=>b.factRefs.map(sourceRef=>({npcId:b.actorId,sourceRef})))];
  if(pairs.length>128)throw Error("LAB_MEMORY_RECALL_BATCH_LIMIT");
  await s.recallOwnedRefs(pairs);
 }
 const reviewed=reviewLabNarration(s.pack,s.session,{
  npcIds:request.npcIds,expectedSessionRevision:request.expectedSessionRevision,
  beats:request.beats,contextEventRef:request.contextEventRef,
  requiredMemoryRefs:request.requiredMemoryRefs,
 },s.sessionRevision,s.recallRegistry?await s.recallRegistry(request.beats):undefined);
 const eraAudit=request.danmachiAuditBeats===undefined?null:
  auditDanmachiEraScene(s.pack,s.session,request.danmachiAuditBeats);
 return {...reviewed,
  ...(eraAudit?{danmachiEraAudit:eraAudit,
   readyToRender:reviewed.readyToRender&&eraAudit.readyToRender}:{}),
  packRevision:s.packRevision};
}

/** Private read-only tool: choose profiles from a dialogue without pretending
 * that the named characters witnessed, attended or learned the dialogue.
 */
export type LabRoleplayMentionRequest={
 projectId:string;sessionId:string;dialogueText:string;
 maxActors?:number;maxMemories?:number;
};
export async function readLabMentionedNpcDialogue(load:LabRoleplayLoader,
 request:LabRoleplayMentionRequest){
 const s=await loadExact(load,request.projectId,request.sessionId);
 const selection=readLabMentionedNpcCores(s.pack,s.session,
  request.dialogueText,request.maxActors??8,request.maxMemories??8);
 return {...selection,
  ...(s.pack.worldId==="danmachi.orario"?{
   danmachiEraContext:readDanmachiEraNpcContext(s.pack,s.session,
    selection.actors.map(x=>x.npcId),request.dialogueText)}:{}),
  packRevision:s.packRevision,
  sessionRevision:s.sessionRevision,sourceAttestedBySave:true};
}

