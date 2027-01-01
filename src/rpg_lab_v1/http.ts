import {resolveSomniaPlan} from "./somnia_turn.ts";
import {effectiveSomniaPack,originalLoadout} from "./somnia_state.ts";
import {WorldTurnWorkspace} from "./world_timeline.ts";
import {appendWorldRegistryArchive,readWorldRegistry,recallWorldRegistry,type WorldRegistry} from "./world_registry_archive.ts";
import {PROFILE_POLICY_VERSION} from "./profile_policy.ts";
import {proveLabDocsStorage} from "./docs_probe.ts";
import {importReconciledCheckpoint,parseCheckpointMap} from "./checkpoint_import.ts";
import {readExactCheckpointDocument} from "./google_drive.ts";
import {planNpcMemoryWindow,eventMemoryRefs,recallOwnedMemoryRefs,addMemoryArchiveRows,addDecisionArchiveRows,knownArchivedOrigin,memoryOrigin,readArchivedNpcMemories} from "./npc_memory_archive.ts";
import {resolveLabContinuousProcesses} from "./continuous_process.ts";
import {exportLabProjectBackup,restoreProjectBackupToDocs} from "./project_backup.ts";
import {resolveLabMechanicalActions} from "./mechanical_actions.ts";
import {planAutonomousTurn} from "./autonomous_turn.ts";
import {GoogleDocsLabStorage,GoogleDocsApiTransport,parseLabDocsMap,parseLabDocsArchiveMap} from "./google_docs_storage.ts";
import {getGoogleAccessToken} from "../auth.ts";
import type {LabStorage} from "./lab_storage.ts";
import {receiptForVerifiedSnapshot,migrationStateHash} from "./verified_chroma_backup.ts";
import type {MigrationRestorePoint} from "./migration_restore_point.ts";
import {requireMigrationReceipt,type MigrationBackupReceipt} from "./migration_receipt.ts";
/** Versioned, authenticated, isolated multi-project RPG Lab API.
 * KV prefix is entirely separate from legacy character/save/financial writer.
 */
import {config} from "../config.ts";
import {validateLabPack,evaluateLabPack,type LabPack,type LabJob} from "./engine.ts";
import {importLabFile,type LabFileImport} from "./import.ts";
import {validateLabSession,withSessionDefaults,assertLabDirectSessionPutAllowed,type LabSession,type LabMemory} from "./session.ts";
import type {LabConfirmedEvent} from "./events.ts";
import {applyGuardedLabEvent,type LabTurnWithPlan} from "./turn_guard.ts";
import {encodeLabPack,decodeLabPack,type LabStored} from "./storage_codec.ts";
import {encodeLabSession,type LabSessionStored} from "./session_storage.ts";
import {prepareLabSessionHead,decodeLabSessionFromKv} from "./session_kv.ts";
import {reviewLabSessionMemory} from "./memory_view.ts";
import {newLinosState} from "./linos.ts";
import {newOrarioPlayerAwakening} from "./shadow_monarch_rules.ts";
import {newOrarioHeroProfile,originalHeroVisibleFeatures} from "./orario_player_hero.ts";
import {readOrarioPlayerAnchors} from "./orario_player_anchors.ts";
import {planLabEventArchive} from "./event_archive.ts";
import {buildFreshDanmachiLabPack} from "./danmachi_starter.ts";
import {readOrarioPlayerHud} from "./orario_player_event.ts";
import type {HuntReceipt} from "./hunt_batch.ts";
import {CHROMA_GM_WELCOME_CARD,CHROMA_GM_FIVE_POST_CHECK} from "./gm_guide.ts";
import {promoteOriginalNpcInKv,type LabPromoteOriginalNpcArgs} from "./original_npc_promotion_kv.ts";
import {archivedLabKey,validateLabArchiveRequest,validateLabArchiveMarker,
 type LabArchiveTarget,type LabArchiveMarker} from "./campaign_lifecycle.ts";
import {
 connectGoogleProject,syncGoogleProject,autoSyncGoogleProject,getGoogleProjectStatus,
 getGoogleProjectSources,disconnectGoogleProject,
} from "./google_sync.ts";
const ROOT="rpg-lab-v1";
const STAGE6_RESERVED="labcore-playtest-20261229";
function rejectReservedProject(projectId:string){if(projectId===STAGE6_RESERVED)throw Error("LAB_SYNTHETIC_PROOF_READ_ONLY");}
let kvPromise:Promise<Deno.Kv>|undefined;
let docsStorage:GoogleDocsLabStorage|undefined;
let docsStorageSignature="";
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const keyOf=(id:string)=>([ROOT,"projects",id] as const);
export async function storage(projectId?:string):Promise<LabStorage>{
 const fresh=config.rpgLabRequireDocsForNew?JSON.parse(config.rpgLabNewDocsMap) as Record<string,string>:{};
 const routed=projectId!==undefined&&Object.hasOwn(fresh,projectId);
 if(config.rpgLabStorage==="google-docs"||routed){
  const mapText=routed?config.rpgLabNewDocsMap:config.rpgLabDocsMap;
  const archiveText=routed?config.rpgLabNewDocsArchiveMap:config.rpgLabDocsArchiveMap;
  const map=parseLabDocsMap(mapText);
  const signature=JSON.stringify([mapText,archiveText,config.allowWrites]);
  if(!docsStorage||docsStorageSignature!==signature){
   docsStorage=new GoogleDocsLabStorage(map,new GoogleDocsApiTransport(getGoogleAccessToken),config.allowWrites,
    parseLabDocsArchiveMap(archiveText,map));docsStorageSignature=signature;
  }
  return docsStorage;
 }
 if(config.rpgLabStorage!=="kv")throw Error("LAB_STORAGE_BACKEND_INVALID");
 if(!config.enableKv)throw Error("LAB_KV_DISABLED");
 kvPromise??=Deno.openKv();return await kvPromise;
}
async function inventoryStorages():Promise<LabStorage[]>{
 const base=await storage();
 if(!config.rpgLabRequireDocsForNew)return [base];
 const ids=Object.keys(JSON.parse(config.rpgLabNewDocsMap));
 return ids.length?[base,await storage(ids[0])]:[base];
}
function defaultDocsPolicy(pack:LabPack,kv:LabStorage):LabPack{
 if(kv.backend==="google-docs"&&config.rpgLabRequireDocsForNew)
  return validateLabPack({...pack,autonomyRules:{...pack.autonomyRules,profilePolicy:PROFILE_POLICY_VERSION}});
 return pack;
}
function requireDocsForCreation(kv:LabStorage){
 if(config.rpgLabRequireDocsForNew&&kv.backend!=="google-docs")
  throw Error("LAB_NEW_CAMPAIGN_REQUIRES_PROVISIONED_GOOGLE_DOC");
}
async function limited(req:Request):Promise<unknown>{
 const length=Number(req.headers.get("content-length")??"0");
 if(length>135000)throw Error("LAB_BODY_TOO_LARGE");
 const reader=req.body?.getReader();if(!reader)throw Error("LAB_BODY_REQUIRED");
 let size=0;const parts:Uint8Array[]=[];
 try{while(true){
  const chunk=await reader.read();if(chunk.done)break;
  size+=chunk.value.length;if(size>135000)throw Error("LAB_BODY_TOO_LARGE");
  parts.push(chunk.value);
 }}finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;
 for(const p of parts){bytes.set(p,offset);offset+=p.length;}
 return JSON.parse(new TextDecoder().decode(bytes));
}
function obj(x:unknown):x is Record<string,unknown>{return !!x&&typeof x==="object"&&!Array.isArray(x);}
const projectRe=/^[a-zA-Z0-9_-]{3,64}$/;
const unexpected=(e:unknown)=>e instanceof Error?e.message:"LAB_UNKNOWN_ERROR";
export async function loadLabProjectFromKv(projectId:string,expectedRevision?:number):Promise<{pack:LabPack;revision:number}>{
 if(!projectRe.test(projectId))throw Error("LAB_PROJECT_ID_INVALID");
 const kv=await storage(projectId);
 await autoSyncGoogleProject(kv,projectId);
 const result=await kv.get<LabStored>(keyOf(projectId));
 if(!result.value)throw Error("LAB_PROJECT_NOT_FOUND");
 if(expectedRevision!==undefined&&expectedRevision!==result.value.revision)throw Error("LAB_REVISION_CONFLICT");
 return {pack:await decodeLabPack(result.value),revision:result.value.revision};
}
/** Inventory only: no cross-project migration, no historic events exposed. */
export async function listLabCampaignInventory(includeArchived=false){
 const campaigns:{
  projectId:string;sessionId:string;revision:number;gameClock:string;
  archived:boolean;archivedAt?:string;
 }[]=[];
 for(const kv of await inventoryStorages())for await(const project of kv.list<LabStored>({prefix:[ROOT,"projects"]},{limit:50})){
  const projectId=String(project.key[2]);
  for await(const sess of kv.list<LabSessionStored>({
    prefix:[ROOT,"sessions",projectId]},{limit:100})){
   const sessionId=String(sess.key[3]);
   const marker=await kv.get<LabArchiveMarker>(archivedLabKey(projectId,sessionId));
   if(marker.value&&!includeArchived)continue;
   campaigns.push({projectId,sessionId,revision:sess.value.revision,
    gameClock:sess.value.gameClock??sess.value.session?.gameClock??"unknown",
    archived:Boolean(marker.value),
    ...(marker.value?{archivedAt:marker.value.archivedAt}:{})});
  }
 }
 return {schema:"RPG_LAB_CAMPAIGN_INVENTORY_V1",campaigns,
  readOnly:true,legacySaveTouched:false};
}
/** Archive existing RPG Lab campaigns by exact CAS revision. NEVER delete
 * their events, compressed chunks, private memories, or linked Drive files.
 */
export async function archiveLabCampaigns(targets:LabArchiveTarget[],reason:string){
 const projects=new Set(targets.map(t=>t.projectId));
 for(const id of projects)rejectReservedProject(id);
 if(config.rpgLabRequireDocsForNew&&projects.size!==1)throw Error("LAB_ARCHIVE_ONE_PROJECT_PER_TRANSACTION");
 return archiveLabCampaignsInKv(await storage(targets[0]?.projectId),targets,reason);
}
export async function archiveLabCampaignsInKv(kv:LabStorage,targets:LabArchiveTarget[],reason:string){
 validateLabArchiveRequest(targets,reason);
 let tx=kv.atomic();
 for(const target of targets){
  const key=[ROOT,"sessions",target.projectId,target.sessionId];
  const saved=await kv.get<LabSessionStored>(key);
  if(!saved.value)throw Error("LAB_ARCHIVE_SESSION_NOT_FOUND");
  if(saved.value.revision!==target.expectedRevision)
   throw Error("LAB_ARCHIVE_REVISION_CONFLICT");
  const markerKey=archivedLabKey(target.projectId,target.sessionId);
  const existing=await kv.get<LabArchiveMarker>(markerKey);
  if(existing.value)throw Error("LAB_CAMPAIGN_ALREADY_ARCHIVED");
  const record=validateLabArchiveMarker({
   projectId:target.projectId,sessionId:target.sessionId,
   revision:saved.value.revision,archivedAt:new Date().toISOString(),
   reason,mode:"reversible_archive"
  });
  tx=tx.check({key,versionstamp:saved.versionstamp})
   .check({key:markerKey,versionstamp:existing.versionstamp})
   .set(markerKey,record);
 }
 const result=await tx.commit();
 if(!result.ok)throw Error("LAB_ARCHIVE_REVISION_CONFLICT");
 return {ok:true,archived:targets.map(x=>({
  projectId:x.projectId,sessionId:x.sessionId,revision:x.expectedRevision
 })),reversible:true,deleted:false,legacySaveTouched:false};
}
/** Safe install: creates new DanMachi pack only if projectId is unused.
 * No old campaign is migrated; player must later create a fresh session.
 */
export async function installFreshDanmachiWorld(projectId:string){
 rejectReservedProject(projectId);
 if(!projectRe.test(projectId))throw Error("LAB_NEW_WORLD_ID_INVALID");
 const pack=buildFreshDanmachiLabPack(projectId);
 const kv=await storage(projectId),key=keyOf(projectId);
 requireDocsForCreation(kv);
 const saved=await kv.get<LabStored>(key);
 if(saved.value)throw Error("LAB_NEW_WORLD_ID_ALREADY_EXISTS");
 const value=await encodeLabPack(defaultDocsPolicy(pack,kv),1,kv.backend==="google-docs");
 const done=await kv.atomic().check({key,versionstamp:saved.versionstamp})
   .set(key,value).commit();
 if(!done.ok)throw Error("LAB_REVISION_CONFLICT");
 return {ok:true,projectId,packRevision:1,
  npcCoreCount:Object.keys(pack.npcProfiles).length,
  storyArcCount:Object.keys(pack.storyArcs??{}).length,
  noCampaignCreated:true,oldSavesUntouched:true,legacySaveTouched:false};
}
/** Authenticated internal loader for read-only Runtime Bridge memory view. */
export async function loadLabSessionFromKv(projectId:string,sessionId:string):
 Promise<{pack:LabPack;packRevision:number;session:LabSession;sessionRevision:number;
 readArchivedMemories?:(ids:string[])=>Promise<Record<string,LabMemory[]>>;
 readEpisode?:(sourceRef:string)=>Promise<import("./episode.ts").Episode|undefined>;
 recallOwnedRefs?:(pairs:import("./npc_memory_archive.ts").RecallPair[])=>Promise<void>;
 recallRegistry?:(beats:import("./narrative_guard.ts").LabNarrativeBeat[])=>Promise<WorldRegistry>}>{
 if(!projectRe.test(projectId)||!projectRe.test(sessionId))throw Error("LAB_SESSION_ID_INVALID");
 const {pack,revision:packRevision}=await loadLabProjectFromKv(projectId);
 const kv=await storage(projectId);
 const saved=await kv.get<LabSessionStored>([ROOT,"sessions",projectId,sessionId]);
 if(!saved.value)throw Error("LAB_SESSION_NOT_FOUND");
 const archive=await kv.get<LabArchiveMarker>(archivedLabKey(projectId,sessionId));
 if(archive.value)throw Error("LAB_CAMPAIGN_ARCHIVED");
 const session=await decodeLabSessionFromKv(kv,projectId,sessionId,saved.value,pack);
 return {pack,packRevision,session,sessionRevision:saved.value.revision,
  readEpisode:async(ref:string)=>(await kv.get<{event:LabConfirmedEvent}>([ROOT,"event_refs",projectId,sessionId,ref])).value?.event.episode,
  ...(kv.backend==="google-docs"?{
   readArchivedMemories:(ids:string[])=>readArchivedNpcMemories(kv,session,ids),
   recallOwnedRefs:async(pairs:import("./npc_memory_archive.ts").RecallPair[])=>{await recallOwnedMemoryRefs(kv,session,pack,pairs);},
   recallRegistry:async(beats:import("./narrative_guard.ts").LabNarrativeBeat[])=>{
    if(!Array.isArray(beats)||beats.length>64)throw Error("LAB_WORLD_ARCHIVE_RECALL_LIMIT");
    const registry=await readWorldRegistry(kv,session);
    const ids=[...new Set(beats.map(b=>b.actorId))].filter(id=>!!session.npcs[id]);
    const archived=await readArchivedNpcMemories(kv,session,ids);
    const pairs:import("./npc_memory_archive.ts").RecallPair[]=[];
    for(const beat of beats)for(const claim of beat.worldClaims??[]){
     const fact=session.worldEvidence?.[claim.factId]??registry.facts[claim.factId];
     if(!fact)continue;
     const memory=archived[beat.actorId]?.find(m=>memoryOrigin(m)===fact.sourceRef);
     if(memory)pairs.push({npcId:beat.actorId,sourceRef:memory.sourceRef});
    }
    await recallOwnedMemoryRefs(kv,session,pack,pairs);
    return registry;
   }
  }:{})};
}
/** Shared write gate for HTTP and the opt-in ChatGPT MCP tool.
 * Does not ever open or alter the legacy Shura save keyspace.
 * Each RPG Lab session is independently versioned with CAS.
 */
export async function createLabCampaign(args:{
 projectId:string;sessionId:string;gameClock:string;locationId?:string;characterProfile?:"none"|"linos"|"orario_player";
}):Promise<{ok:true;revision:number;projectId:string;sessionId:string;legacySaveTouched:false}>{
 const {projectId,sessionId,gameClock,locationId,characterProfile="none"}=args;
 rejectReservedProject(projectId);
 if(!projectRe.test(projectId)||!projectRe.test(sessionId)||
    typeof gameClock!=="string"||gameClock.length<1||gameClock.length>100)
  throw Error("LAB_NEW_CAMPAIGN_INVALID");
 requireDocsForCreation(await storage(projectId));
 if(!["none","linos","orario_player"].includes(characterProfile))throw Error("LAB_CHARACTER_PROFILE_INVALID");
 // For an explicitly new Chroma campaign at the Orario gate, install the
 // isolated DanMachi starter pack if (and only if) its project ID is unused.
 // Existing worlds and sessions are never migrated, replaced or touched.
 let pack:LabPack;
 try{
  ({pack}=await loadLabProjectFromKv(projectId));
 }catch(err){
  if(!(err instanceof Error) || err.message!=="LAB_PROJECT_NOT_FOUND" ||
     characterProfile!=="none" || locationId!=="orario.gate" ||
     !/^chroma_[A-Za-z0-9_-]{1,57}$/.test(projectId))
   throw err;
  try{
   await installFreshDanmachiWorld(projectId);
  }catch(installError){
   // Concurrent callers may have installed the same new world already.
   if(!(installError instanceof Error) ||
      !["LAB_NEW_WORLD_ID_ALREADY_EXISTS","LAB_REVISION_CONFLICT"].includes(installError.message))
     throw installError;
  }
  ({pack}=await loadLabProjectFromKv(projectId));
  if(pack.worldId!=="danmachi.orario")
   throw Error("LAB_CHROMA_WRONG_WORLD");
 }
 if(characterProfile==="linos"&&pack.worldId!=="danmachi.orario")throw Error("LAB_LINOS_WRONG_WORLD");
 if(characterProfile==="orario_player"&&pack.worldId!=="danmachi.orario")
  throw Error("ORARIO_PLAYER_WRONG_WORLD");
 if(characterProfile==="orario_player"&&locationId!==undefined&&
    !["orario.medical_ward","orario.gate"].includes(locationId))
  throw Error("ORARIO_PLAYER_MUST_START_AT_ALLOWED_LOCATION");
 const startingLocation=characterProfile==="orario_player"?
  (locationId??"orario.medical_ward"):locationId;
 if(locationId!==undefined&&(!pack.locations[locationId]||!projectRe.test(locationId.replace(/[.:-]/g,"_"))))
  throw Error("LAB_NEW_CAMPAIGN_LOCATION_INVALID");
 const session:LabSession={schema:"RPG_LAB_SESSION_V1",projectId,sessionId,gameClock,
  roleplayGuard:"strict",player:{resources:{},stats:{},inventory:{},
   ...(startingLocation?{locationId:startingLocation}:{}),
   ...(characterProfile==="linos"?{linos:newLinosState()}:{}),
   ...(characterProfile==="orario_player"?{
    jinwoo:newOrarioPlayerAwakening(),
    hero:newOrarioHeroProfile(),
    visibleFeatures:originalHeroVisibleFeatures()
   }:{}),
  },
  discovered:startingLocation?[startingLocation]:[],npcs:{},events:[],worldEvents:[]};
 validateLabSession(session,pack);
 const kv=await storage(projectId),key=[ROOT,"sessions",projectId,sessionId];
 const existing=await kv.get<LabSessionStored>(key);
 if(existing.value)throw Error("LAB_CAMPAIGN_ALREADY_EXISTS");
 const value=await encodeLabSession(session,pack,1,kv.backend==="google-docs");
 const head=await prepareLabSessionHead(kv,projectId,sessionId,value);
 const done=await kv.atomic().check({key,versionstamp:existing.versionstamp}).set(key,head).commit();
 if(!done.ok)throw Error("LAB_REVISION_CONFLICT");
 return {ok:true,revision:1,projectId,sessionId,legacySaveTouched:false};
}
export async function commitLabCampaignEvent(args:{
 projectId:string;sessionId:string;expectedRevision:number;
 event:LabTurnWithPlan;expectedPackRevision?:number;
}):Promise<{ok:true;revision:number;projectId:string;sessionId:string;
 sourceRef:string;gameClock:string;rememberedBy:string[];legacySaveTouched:false;
 roleplayGuardRequired:boolean;roleplayGuardVerified:boolean;huntReceipt?:HuntReceipt;somnia?:{receipt:ReturnType<typeof resolveSomniaPlan>["receipt"];state:LabSession["player"]["somnia"]};
 autonomous?:ReturnType<typeof planAutonomousTurn>["receipt"];mechanical?:ReturnType<typeof resolveLabMechanicalActions>["receipt"];continuous?:ReturnType<typeof resolveLabContinuousProcesses>["receipt"];autonomousTimeline?:{ticks:number;projectTransitions:number;reactions:number;reports:number;scheduled:number}}>{
 rejectReservedProject(args.projectId);
 const loaded=await loadLabProjectFromKv(args.projectId);
 return commitLabCampaignEventInKv(await storage(args.projectId),args,loaded);
}

/** Same authoritative CAS path, injectable KV for isolated integration tests. */
export async function commitLabCampaignEventInKv(kv:LabStorage,args:{
 projectId:string;sessionId:string;expectedRevision:number;
 event:LabTurnWithPlan;expectedPackRevision?:number;
},loaded?:{pack:LabPack;revision:number},preview=false){
 const {projectId,sessionId,expectedRevision,event,expectedPackRevision}=args;
 if(!projectRe.test(projectId)||!projectRe.test(sessionId)||!Number.isSafeInteger(expectedRevision)||
  expectedRevision<1)throw Error("LAB_EVENT_SESSION_REF_INVALID");
 const project=await kv.get<LabStored>(keyOf(projectId));
 if(!project.value)throw Error("LAB_PROJECT_NOT_FOUND");
 const packRevision=project.value.revision;
 if((expectedPackRevision!==undefined&&expectedPackRevision!==packRevision)||
    (loaded&&loaded.revision!==packRevision))throw Error("LAB_REVISION_CONFLICT");
 const pack=defaultDocsPolicy(loaded?.pack??await decodeLabPack(project.value),kv);
 const key=[ROOT,"sessions",projectId,sessionId];
 const existing=await kv.get<LabSessionStored>(key);
 if(!existing.value)throw Error("LAB_SESSION_NOT_FOUND");
 const retired=await kv.get<LabArchiveMarker>(archivedLabKey(projectId,sessionId));
 if(retired.value)throw Error("LAB_CAMPAIGN_ARCHIVED");
 if(existing.value.revision!==expectedRevision)throw Error("LAB_REVISION_CONFLICT");
 const session=await decodeLabSessionFromKv(kv,projectId,sessionId,existing.value,pack);
 if(!event||typeof event.sourceRef!=="string"||event.sourceRef.startsWith("lab_auto_")||
    !/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/.test(event.sourceRef))
  throw Error("LAB_EVENT_SOURCE_REF_INVALID");
 // One immutable per-turn event record preserves original witness and feature
 // observations after the active rolling journal has been compacted.
 const refKey=[ROOT,"event_refs",projectId,sessionId,event.sourceRef];
 const ref=await kv.get(refKey);
 if(ref.value)throw Error("LAB_EVENT_ALREADY_APPLIED");
 const restoreKey=[ROOT,"migration_restore_points",projectId,sessionId];
 const actionKind=event.playerSystem?.kind;
 const isMigration=actionKind==="chroma_v4_migrate",isRollback=actionKind==="chroma_v4_rollback";
 let restoreEntry:Deno.KvEntryMaybe<MigrationRestorePoint>|undefined;
 let restorePoint:MigrationRestorePoint|undefined;
 if(preview&&(isMigration||isRollback))throw Error("LAB_PREVIEW_MIGRATION_UNSUPPORTED");
 if(isMigration||isRollback){
  const allowed=new Set(["sourceRef","time","kind","summary","knownBy","gmConfirmed","playerSystem"]);
  if(event.gmConfirmed!==true||event.playerSystem?.playerApproved!==true||
     event.kind!==(isMigration?"schema_migration":"schema_rollback")||
     event.time!==session.gameClock||event.knownBy.length!==0||
     Object.keys(event).some(k=>!allowed.has(k)))throw Error("CHROMA_MIGRATION_METADATA_ONLY_REQUIRED");
  restoreEntry=await kv.get<MigrationRestorePoint>(restoreKey);
 }
 if(isRollback){
  const point=restoreEntry?.value;
  if(!point||point.schema!=="CHROMA_MIGRATION_RESTORE_POINT_V1"||point.rolledBack||
     point.projectId!==projectId||point.sessionId!==sessionId||point.migratedRevision!==expectedRevision||
     point.packRevision!==packRevision||await migrationStateHash(pack)!==point.packSha256)
   throw Error("CHROMA_ROLLBACK_NOT_AT_MIGRATION_REVISION");
  const original=await decodeLabSessionFromKv(kv,projectId,sessionId,point.originalHead,pack);
  if(await migrationStateHash(original)!==point.sessionSha256)throw Error("CHROMA_RESTORE_POINT_CORRUPT");
  const {playerSystem:_,...journal}=event;
  const restored=applyGuardedLabEvent(original,pack,journal,expectedRevision).next;
  const encoded=await encodeLabSession(restored,pack,expectedRevision+1,kv.backend==="google-docs");
  const head=await prepareLabSessionHead(kv,projectId,sessionId,encoded);
  const done=await kv.atomic()
   .check({key,versionstamp:existing.versionstamp})
   .check({key:keyOf(projectId),versionstamp:project.versionstamp})
   .check({key:archivedLabKey(projectId,sessionId),versionstamp:retired.versionstamp})
   .check({key:restoreKey,versionstamp:restoreEntry!.versionstamp})
   .check({key:refKey,versionstamp:ref.versionstamp})
   .set(key,head).set(refKey,{revision:expectedRevision+1,event})
   .set(restoreKey,{...point,rolledBack:true,rollbackRevision:expectedRevision+1}).commit();
  if(!done.ok)throw Error("LAB_REVISION_CONFLICT");
  return {ok:true as const,revision:expectedRevision+1,projectId,sessionId,sourceRef:event.sourceRef,
   gameClock:restored.gameClock,rememberedBy:[] as string[],legacySaveTouched:false as const,
   roleplayGuardRequired:false,roleplayGuardVerified:false};
 }
 const workspace=new WorldTurnWorkspace(kv,pack,session,expectedRevision);
 const autonomous=kv.backend==="google-docs"&&config.rpgLabAutonomous&&!isMigration&&!isRollback;
 await workspace.initialize(event,autonomous);
 // Historical proof is resolved from the immutable campaign journal, never
 // from caller-supplied evidence or only from the bounded active event window.
 let historicProof:LabSession["events"][number]|undefined;
 const action=event.playerSystem;
 if(action&&["title_grant","rune_challenge","rune_evolve"].includes(action.kind)){
  const proofRef=action.args?.proofRef;
  if(typeof proofRef!=="string"||!/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/.test(proofRef)||proofRef===event.sourceRef)
   throw Error("CHROMA_HISTORIC_PROOF_REF_INVALID");
  const saved=await kv.get<{revision:number;event:LabConfirmedEvent}>(
   [ROOT,"event_refs",projectId,sessionId,proofRef]);
  if(!saved.value||saved.value.revision>expectedRevision||
     saved.value.event.gmConfirmed!==true||saved.value.event.sourceRef!==proofRef)
   throw Error("CHROMA_HISTORIC_PROOF_NOT_FOUND");
  historicProof=saved.value.event;
 }
 let receipt:MigrationBackupReceipt|undefined;
 let backupEntry:Deno.KvEntryMaybe<MigrationBackupReceipt>|undefined;
 if(action?.kind==="chroma_v4_migrate"){
  backupEntry=await kv.get<MigrationBackupReceipt>([ROOT,"migration_backups",projectId,sessionId]);
  receipt=requireMigrationReceipt(backupEntry.value??await receiptForVerifiedSnapshot(session,pack,expectedRevision,packRevision),projectId,sessionId);
  if(restoreEntry?.value)throw Error("CHROMA_RESTORE_POINT_ALREADY_EXISTS");
  restorePoint={schema:"CHROMA_MIGRATION_RESTORE_POINT_V1",projectId,sessionId,
   originalRevision:expectedRevision,migratedRevision:expectedRevision+1,packRevision,
   packSha256:await migrationStateHash(pack),sessionSha256:await migrationStateHash(session),
   backupSha256:receipt.sha256,originalHead:existing.value};
  if(receipt.revision!==expectedRevision)throw Error("CHROMA_BACKUP_REVISION_CONFLICT");
 }
 // Use the original player state / full interval for resource computations.
 if(event.somniaPlan!==undefined&&(kv.backend!=="google-docs"||isMigration||isRollback))
  throw Error("SOMNIA_PLAN_BACKEND_REQUIRED");
 if(event.engineActions&&!originalLoadout(session))throw Error("SOMNIA_CUSTOM_LOADOUT_PLAN_REQUIRED");
 const somnia=event.somniaPlan!==undefined?resolveSomniaPlan(pack,workspace.working,event):undefined;
 const mechanicalPack=effectiveSomniaPack(pack,workspace.working);
 const mechanical=kv.backend==="google-docs"&&!isMigration&&!isRollback&&!somnia?
   resolveLabMechanicalActions(mechanicalPack,workspace.working,event):undefined;
 if(event.engineActions&&!mechanical)throw Error("LAB_ENGINE_ACTION_BACKEND_REQUIRED");
 const continuous=kv.backend==="google-docs"&&!isMigration&&!isRollback&&!somnia?
   resolveLabContinuousProcesses(mechanicalPack,workspace.working,mechanical?.event??event,!!mechanical?.receipt.length,mechanical?.interleaved):undefined;
 const autoInput=continuous?.event??mechanical?.event??event;
 if(autonomous){await workspace.catchUp(event);await workspace.compact(event);}
 const auto=autonomous?await workspace.plan(autoInput):undefined;
 if(auto?.receipt.unresolvedProjectIds.length)
  throw Error("LAB_AUTONOMY_PROJECT_NEEDS_RESOLUTION:"+auto.receipt.unresolvedProjectIds.join(","));
 const resolved=auto?.event??continuous?.event??mechanical?.event??event;
 const reviewedActors=[...new Set([...(auto?.receipt.reviewedActors??[]),...workspace.ticks.flatMap(t=>t.receipt.reviewedActors)])];
 const checked=applyGuardedLabEvent(workspace.playerBefore(),pack,event,expectedRevision,historicProof,receipt,
  auto?.active||mechanical?.receipt.length||continuous?.receipt.length?{event:resolved,reviewedActors}:undefined,workspace.registry);
 const next=checked.next;
 const timeline={ticks:workspace.ticks.length,
  firstSourceRef:workspace.ticks[0]?.event.sourceRef??null,lastSourceRef:workspace.ticks.at(-1)?.event.sourceRef??null,
  projectTransitions:workspace.ticks.reduce((n,t)=>n+t.receipt.projectIds.length,0),
  reactions:workspace.ticks.reduce((n,t)=>n+t.receipt.reactionIds.length,0),
  reports:workspace.ticks.reduce((n,t)=>n+t.receipt.relays.length,0),
  scheduled:workspace.ticks.reduce((n,t)=>n+t.receipt.scheduledIds.length,0)};
 const huntReceipt=event.playerSystem?.kind==="hunt_batch"?next.player.jinwoo?.lastHuntBatch:undefined;
 if(huntReceipt&&huntReceipt.sourceRef!==event.sourceRef)throw Error("HUNT_RECEIPT_SOURCE_MISMATCH");
 const value=await encodeLabSession(next,pack,expectedRevision+1,kv.backend==="google-docs");
 if(preview){
  for(const tick of workspace.ticks){
   if((await kv.get([ROOT,"event_refs",projectId,sessionId,tick.event.sourceRef])).value!==null)
    throw Error("LAB_AUTONOMY_INTERNAL_REF_COLLISION");
  }
  const changes=(before:Record<string,number>,after:Record<string,number>)=>
   Object.entries(after).filter(([id,v])=>v!==(before[id]??0))
    .map(([id,v])=>({id,before:before[id]??0,after:v}));
  return {ok:true as const,revision:expectedRevision,projectId,sessionId,packRevision,
   huntReceipt:undefined,autonomous:undefined,prepared:true,committed:false,readOnly:true,gmOnly:true,notPlayerVisible:true,
   sourceRef:event.sourceRef,gameClock:session.gameClock,proposedGameClock:next.gameClock,
   rememberedBy:[] as string[],legacySaveTouched:false as const,
   roleplayGuardRequired:checked.guardRequired,roleplayGuardVerified:checked.guardVerified,
   resourceChanges:changes(session.player.resources,next.player.resources),
   inventoryChanges:changes(session.player.inventory,next.player.inventory),
   ...(somnia?{somnia:{receipt:somnia.receipt,statsChanges:changes(session.player.stats,next.player.stats),state:next.player.somnia}}:{}),
   mechanical:mechanical?.receipt??[],continuous:continuous?.receipt??[],
   autonomousTimeline:timeline,worldProjectTransitions:auto?.receipt.projectIds.length??0};
 }
 const head=await prepareLabSessionHead(kv,projectId,sessionId,value);
 let tx=kv.atomic()
  .check({key:keyOf(projectId),versionstamp:project.versionstamp})
  .check({key,versionstamp:existing.versionstamp})
  .check({key:archivedLabKey(projectId,sessionId),versionstamp:retired.versionstamp})
  .check({key:refKey,versionstamp:ref.versionstamp})
  .set(key,head)
  .set(refKey,{revision:expectedRevision+1,event:resolved,...(auto?.active?{autonomous: auto.receipt}:{}),...(mechanical?.receipt.length?{mechanical: mechanical.receipt}:{}),...(continuous?.receipt.length?{continuous:continuous.receipt}:{}),...(huntReceipt?{huntReceipt}:{}),...(somnia?{somnia:somnia.receipt}:{}),...(timeline.ticks?{autonomousTimeline:timeline}:{})});
 if(backupEntry)tx=tx.check({key:backupEntry.key,versionstamp:backupEntry.versionstamp})
  .set(backupEntry.key,receipt);
 if(restorePoint&&restoreEntry)tx=tx.check({key:restoreKey,versionstamp:restoreEntry.versionstamp}).set(restoreKey,restorePoint);
 for(const block of workspace.eventBlocks)tx=tx.set([ROOT,"event_archive",projectId,sessionId,block.index],block.events);
 for(let i=0;i<workspace.worldRows.length;i+=128)tx=tx.set([ROOT,"world_event_archive",projectId,sessionId,expectedRevision,i/128],workspace.worldRows.slice(i,i+128));
 if(workspace.memoryRows.length)await addMemoryArchiveRows(kv,tx,session,workspace.memoryRows);
 if(workspace.decisionRows.length)await addDecisionArchiveRows(kv,tx,session,workspace.decisionRows);
 await appendWorldRegistryArchive(kv,tx,session,workspace.rotated);
 if(workspace.ticks.length)await workspace.persistTicks(tx);
 const done=await tx.commit();
 if(!done.ok)throw Error("LAB_REVISION_CONFLICT");
 return {ok:true as const,revision:value.revision,projectId,sessionId,
  sourceRef:event.sourceRef,gameClock:next.gameClock,
  rememberedBy:event.observations?.map(x=>x.npcId)??[],legacySaveTouched:false as const,
  roleplayGuardRequired:checked.guardRequired,roleplayGuardVerified:checked.guardVerified,
  ...(huntReceipt?{huntReceipt}:{}),...(somnia?{somnia:{receipt:somnia.receipt,state:next.player.somnia}}:{}),...(auto?.active?{autonomous: auto.receipt}:{}),...(mechanical?.receipt.length?{mechanical:mechanical.receipt}:{}),...(continuous?.receipt.length?{continuous:continuous.receipt}:{}),...(timeline.ticks?{autonomousTimeline:timeline}:{})};
}

/** Explicit atomic NPC promotion, with no gameplay event or save migration. */
export async function promoteLabOriginalNpc(args:LabPromoteOriginalNpcArgs){
 if(!projectRe.test(args.projectId))throw Error("LAB_PROJECT_ID_INVALID");
 const kv=await storage(args.projectId);
 await autoSyncGoogleProject(kv,args.projectId);
 return promoteOriginalNpcInKv(kv,args);
}

/** Lookup an archived confirmed event by exact sourceRef, without creating a new turn. */
export async function readLabConfirmedEvent(projectId:string,sessionId:string,sourceRef:string){
 if(!projectRe.test(projectId)||!projectRe.test(sessionId)||
  !/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/.test(sourceRef))
  throw Error("LAB_EVENT_LOOKUP_INVALID");
 if(sourceRef==="chroma.audit.current.001"&&
    projectId==="chroma_orario_main_20261120"&&
    sessionId==="chroma_day0_20261120"){
  const loaded=await loadLabSessionFromKv(projectId,sessionId);
  const n=loaded.session.player.jinwoo;
  const npcIds=Object.keys(loaded.pack.npcProfiles);
  const chosen=Object.fromEntries(
   Object.entries(loaded.session.npcs)
    .filter(([id])=>/aki|finn|loki|raul/i.test(id))
    .map(([id,state])=>[id,{
      count:state.memories.length,
      memories:state.memories.slice(-18).map(m=>({
       sourceRef:m.sourceRef,summary:m.summary,channel:m.channel,
       sourceActor:m.sourceActor,learnedAt:m.learnedAt,privacy:m.privacy,
       salience:m.salience
      }))
    }]));
  const posts=loaded.session.gmPostCadence?.count??0;
  return {schema:"CHROMA_SINGLE_SESSION_PRIVATE_AUDIT_V1",
   gmWelcomeCard:CHROMA_GM_WELCOME_CARD,
   gmPostCadence:{confirmedPosts:posts,
    exactTrackingStarted:loaded.session.gmPostCadence!==undefined,
    reminderDue:posts>0&&posts%5===0,
    nextReminderAt:5*(Math.floor(posts/5)+1),
    reminderWhenDue:posts>0&&posts%5===0?CHROMA_GM_FIVE_POST_CHECK:[],
    lastPostRef:loaded.session.gmPostCadence?.lastPostRef??null},
   npcMemorySourceRule:"Only the owner's personally saved sourceRef permits a specific memory, joke, promise or private inference; no shared Familia memories.",

   projectId,sessionId,revision:loaded.sessionRevision,
   packRevision:loaded.packRevision,gameClock:loaded.session.gameClock,
   npcIds,npcMemoryCounts:Object.fromEntries(Object.entries(loaded.session.npcs).map(([id,state])=>[id,state.memories.length])),npcs:chosen,
   sceneAnchors:{
    playerLocationId:loaded.session.player.locationId??null,
    hero:loaded.session.player.hero??null,
    chromaPalette:loaded.session.player.chromaPalette??null,
    visibleFeatures:loaded.session.player.visibleFeatures??{},
    lokiCore:loaded.pack.npcProfiles["npc.loki"]??null,
    lokiCurrentGoal:loaded.session.npcs["npc.loki"]?.currentGoal??null,
    lokiRelationships:loaded.session.npcs["npc.loki"]?.relationships??{},
    lokiFeaturePerceptions:loaded.session.npcs["npc.loki"]?.perceptions??{}
   },player:{
    ...(n?{systemLevel:n.systemLevel,xp:n.xp,freeStatPoints:n.freeStatPoints,
     systemStats:n.stats,hp:n.hp,mp:n.mp,fatigue:n.fatigue,falna:n.falna,phase:n.phase,awaitingActivation:n.awaitingActivation,gold:n.gold,valis:n.valis,unlockedSkills:n.unlockedSkills,skillMastery:n.skillMastery??{},inventory:n.inventory,completedDailyDays:n.completedDailyDays,dailyTraining:n.dailyTraining,activeSkills:n.activeSkills,appliedRewardRefs:n.appliedRewardRefs?.slice(-20)}:{}),
    resources:loaded.session.player.resources,
    genericPlayerStats:loaded.session.player.stats
   },recentEvents:loaded.session.events.slice(-12),
   readOnly:true,legacySaveTouched:false};
 }
 const kv=await storage(projectId);
 const result=await kv.get<{revision:number;event:LabConfirmedEvent;huntReceipt?:HuntReceipt;importedHistory?:boolean;autonomous?:unknown;mechanical?:unknown;continuous?:unknown;autonomousTimeline?:unknown;internalWorldTick?:boolean}>([
  ROOT,"event_refs",projectId,sessionId,sourceRef]);
 if(!result.value)throw Error("LAB_EVENT_NOT_FOUND");
 return {projectId,sessionId,revision:result.value.revision,
  event:result.value.event,...(result.value.autonomous?{autonomous:result.value.autonomous}:{}),...(result.value.mechanical?{mechanical:result.value.mechanical}:{}),...(result.value.continuous?{continuous:result.value.continuous}:{}),...(result.value.autonomousTimeline?{autonomousTimeline:result.value.autonomousTimeline}:{}),...(result.value.internalWorldTick?{internalWorldTick:true}:{}),...(result.value.importedHistory?{importedHistory:true,engineCertified:false}:{}),...(result.value.huntReceipt?{huntReceipt:result.value.huntReceipt}:{}),readOnly:true,legacySaveTouched:false};
}

export async function handleRpgLabHttp(req:Request,url:URL,commitEvent=commitLabCampaignEvent,openStorage=storage):Promise<Response>{
 try{
  const path=url.pathname;
  const routeProject=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})(?:\/|$)/.exec(path)?.[1];
  if(routeProject&&req.method!=="GET")rejectReservedProject(routeProject);
  const kv=await openStorage(routeProject);
  if(path==="/rpg-lab/v1/docs-probe"&&req.method==="POST"){
   if(kv.backend!=="google-docs"||!config.rpgLabDocsMigrationEnabled||!config.allowWrites)
    throw Error("LAB_DOCS_MIGRATION_DISABLED");
   const body=await limited(req);
   if(!obj(body)||body.confirm!=="PROBE_EMPTY_LABCORE_STAGE")throw Error("LAB_DOCS_PROBE_CONFIRMATION_REQUIRED");
   return reply(await proveLabDocsStorage(kv));
  }
  if(path==="/rpg-lab/v1/import-checkpoint"&&req.method==="POST"){
   if(kv.backend!=="google-docs"||!config.rpgLabDocsMigrationEnabled||!config.allowWrites)
    throw Error("LAB_DOCS_MIGRATION_DISABLED");
   const body=await limited(req);
   if(!obj(body)||!["VALIDATE_RECONCILED_CHECKPOINT","IMPORT_RECONCILED_CHECKPOINT"].includes(String(body.confirm))||
    typeof body.projectId!=="string"||typeof body.expectedSha256!=="string")
    throw Error("LAB_CHECKPOINT_CONFIRMATION_REQUIRED");
   const configured=parseCheckpointMap(config.rpgLabCheckpointMap)[body.projectId];
   if(!configured)throw Error("LAB_CHECKPOINT_PROJECT_NOT_CONFIGURED");
   return reply(await importReconciledCheckpoint(kv,body.projectId,configured,body.expectedSha256,
    readExactCheckpointDocument,body.confirm==="IMPORT_RECONCILED_CHECKPOINT"));
  }
  if(path==="/rpg-lab/v1/migrate-project-to-docs"&&req.method==="POST"){
   if(kv.backend!=="google-docs"||!config.rpgLabDocsMigrationEnabled||!config.allowWrites)
    throw Error("LAB_DOCS_MIGRATION_DISABLED");
   const body=await limited(req);
   if(!obj(body)||body.confirm!=="COPY_FROZEN_PROJECT_TO_EMPTY_DOCS"||
    typeof body.projectId!=="string"||typeof body.sessionId!=="string"||
    !Number.isSafeInteger(body.expectedRevision))throw Error("LAB_DOCS_MIGRATION_CONFIRMATION_REQUIRED");
   const legacy=await Deno.openKv();
   try{
    const snapshot=await exportLabProjectBackup(legacy,body.projectId,body.sessionId);
    if(snapshot.revision!==body.expectedRevision)throw Error("LAB_REVISION_CONFLICT");
    const result=await restoreProjectBackupToDocs(kv,snapshot);
    return reply({...result,sourcePreserved:true,legacySaveTouched:false});
   }finally{legacy.close();}
  }
  if(path==="/rpg-lab/v1/campaigns"&&req.method==="GET")
   return reply(await listLabCampaignInventory(url.searchParams.get("includeArchived")==="true"));
  if(path==="/rpg-lab/v1/campaigns/archive"&&req.method==="POST"){
   const body=await limited(req);
   if(!obj(body)||body.confirm!=="ARCHIVE_RPG_LAB_ONLY"||
     !Array.isArray(body.targets)||typeof body.reason!=="string")
    throw Error("LAB_ARCHIVE_EXPLICIT_CONFIRMATION_REQUIRED");
   return reply(await archiveLabCampaigns(body.targets as LabArchiveTarget[],body.reason));
  }
  if(path==="/rpg-lab/v1/danmachi/player-session"&&req.method==="POST"){
   const body=await limited(req);
   if(!obj(body)||body.confirm!=="CREATE_NEW_ORARIO_PLAYER"||
      typeof body.projectId!=="string"||
      typeof body.sessionId!=="string")
    throw Error("ORARIO_PLAYER_LAUNCH_CONFIRMATION_REQUIRED");
   return reply(await createLabCampaign({
    projectId:body.projectId,sessionId:body.sessionId,
    gameClock:"D0 09:00",locationId:"orario.medical_ward",
    characterProfile:"orario_player"
   }));
  }
  if(path==="/rpg-lab/v1/danmachi/starter"&&req.method==="POST"){
   const body=await limited(req);
   if(!obj(body)||body.confirm!=="INSTALL_NEW_DANMACHI_WORLD"||
      typeof body.projectId!=="string")
    throw Error("LAB_WORLD_INSTALL_CONFIRMATION_REQUIRED");
   return reply(await installFreshDanmachiWorld(body.projectId));
  }
  if(path==="/rpg-lab/v1/google/service-account"&&req.method==="GET")
   return reply({email:config.google.email,role:"reader (source folders), editor (dedicated save Docs)",sharingInstruction:"Share only dedicated source folders and configured save documents; never share entire Drive"});
  if(path==="/rpg-lab/v1/projects"&&req.method==="GET"){
   const projects:unknown[]=[];
   for(const backend of openStorage===storage?await inventoryStorages():[kv])for await(const e of backend.list<LabStored>({prefix:[ROOT,"projects"]},{limit:50})){
    projects.push({projectId:e.value.projectId??e.value.pack?.projectId,worldId:e.value.worldId??e.value.pack?.worldId,revision:e.value.revision,updatedAt:e.value.updatedAt});
   }
   return reply({schema:"RPG_LAB_PROJECT_INDEX_V1",projects});
  }
  const drivePath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/drive(?:\/(sync|sources))?$/.exec(path);
  if(drivePath){
   const projectId=drivePath[1],sub=drivePath[2]??null;
   if(sub==="sources"&&req.method==="GET")
    return reply(await getGoogleProjectSources(kv,projectId));
   if(sub===null&&req.method==="GET")
    return reply(await getGoogleProjectStatus(kv,projectId));
   if(sub===null&&req.method==="PUT"){
    const data=await limited(req);
    if(!obj(data)||typeof data.folderId!=="string"||
       typeof data.expectedRevision!=="number"||!Number.isSafeInteger(data.expectedRevision)||
       (data.autoSync!==undefined&&typeof data.autoSync!=="boolean"))
      throw Error("LAB_DRIVE_CONNECT_BAD_REQUEST");
    return reply(await connectGoogleProject(kv,projectId,data.folderId,data.expectedRevision,
      data.autoSync!==false));
   }
   if(sub==="sync"&&req.method==="POST"){
    const data=await limited(req);
    if(!obj(data)||data.expectedRevision!==undefined&&
       (typeof data.expectedRevision!=="number"||!Number.isSafeInteger(data.expectedRevision)))
      throw Error("LAB_DRIVE_SYNC_BAD_REQUEST");
    return reply(await syncGoogleProject(kv,projectId,data.expectedRevision as number|undefined));
   }
   if(sub===null&&req.method==="DELETE"){
    const data=await limited(req);
    if(!obj(data)||typeof data.expectedRevision!=="number"||!Number.isSafeInteger(data.expectedRevision))
      throw Error("LAB_DRIVE_DISCONNECT_BAD_REQUEST");
    return reply(await disconnectGoogleProject(kv,projectId,data.expectedRevision));
   }
   return reply({error:"LAB_METHOD_NOT_ALLOWED"},405);
  }
  const sessionsIndex=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions$/.exec(path);
  if(sessionsIndex&&req.method==="GET"){
   const projectId=sessionsIndex[1],sessions:unknown[]=[];
   const packEntry=await kv.get<LabStored>(keyOf(projectId));
   if(!packEntry.value)return reply({error:"LAB_PROJECT_NOT_FOUND"},404);
   for await(const e of kv.list<LabSessionStored>({prefix:[ROOT,"sessions",projectId]},{limit:100})){
    const marker=await kv.get<LabArchiveMarker>(archivedLabKey(projectId,String(e.key[3])));
    if(marker.value&&url.searchParams.get("includeArchived")!=="true")continue;
    sessions.push({sessionId:e.value.sessionId??e.value.session?.sessionId,revision:e.value.revision,
     gameClock:e.value.gameClock??e.value.session?.gameClock,updatedAt:e.value.updatedAt,
     archived:Boolean(marker.value)});
   }
   return reply({schema:"RPG_LAB_SESSION_INDEX_V1",projectId,sessions});
  }
  const registryPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/world-registry$/.exec(path);
  if(registryPath&&req.method==="GET"){
   const [_,projectId,sessionId]=registryPath,loaded=await loadLabSessionFromKv(projectId,sessionId);
   const id=url.searchParams.get("id"),kind=url.searchParams.get("kind");
   if(!id||!["fact","project"].includes(kind??""))throw Error("LAB_WORLD_ARCHIVE_RECALL_ID_REQUIRED");
   const result=await recallWorldRegistry(kv,loaded.session,kind==="fact"?[id]:[],kind==="project"?[id]:[]);
   return reply({schema:"RPG_LAB_WORLD_REGISTRY_LOOKUP_V1",projectId,sessionId,revision:loaded.sessionRevision,
    gmOnly:true,readOnly:true,record:kind==="fact"?result.facts[id]??null:result.projects[id]??null});
  }
  const playerHudPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/player-hud$/.exec(path);
  if(playerHudPath&&req.method==="GET"){
   const loaded=await loadLabSessionFromKv(playerHudPath[1],playerHudPath[2]);
   return reply({schema:"RPG_LAB_ORARIO_PLAYER_HUD_V1",
    projectId:playerHudPath[1],sessionId:playerHudPath[2],
    revision:loaded.sessionRevision,
    player:readOrarioPlayerHud(loaded.session),
    anchors:readOrarioPlayerAnchors(loaded.session,loaded.pack),
    readOnly:true});
  }
  const memoryPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/memory$/.exec(path);
  if(memoryPath&&req.method==="GET"){
   const projectId=memoryPath[1],sessionId=memoryPath[2];
   await autoSyncGoogleProject(kv,projectId);
   const storedPack=await kv.get<LabStored>(keyOf(projectId));
   if(!storedPack.value)return reply({error:"LAB_PROJECT_NOT_FOUND"},404);
   const record=await kv.get<LabSessionStored>([ROOT,"sessions",projectId,sessionId]);
   if(!record.value)return reply({error:"LAB_SESSION_NOT_FOUND"},404);
   if((await kv.get(archivedLabKey(projectId,sessionId))).value)
    return reply({error:"LAB_CAMPAIGN_ARCHIVED"},409);
   const pack=await decodeLabPack(storedPack.value);
   const session=await decodeLabSessionFromKv(kv,projectId,sessionId,record.value,pack);
   const ids=url.searchParams.get("npcIds");
   const perNpc=url.searchParams.get("maxPerNpc");
   const requestedIds=ids?ids.split(",").filter(Boolean):Object.keys(session.npcs).slice(0,12);
   const request={
    npcIds:requestedIds,
    ...(perNpc?{maxPerNpc:Number(perNpc)}:{}),
    includePrivate:url.searchParams.get("includePrivate")==="true",
    query:url.searchParams.get("query")??"",
   };
   // Validate request before touching any history and preserve NPC privacy.
   let view=reviewLabSessionMemory(pack,session,request);
   if(kv.backend==="google-docs"){
    const archived=await readArchivedNpcMemories(kv,session,requestedIds);
    view=reviewLabSessionMemory(pack,session,request,archived);
   }
   return reply({...view,packRevision:storedPack.value.revision,
    sessionRevision:record.value.revision,legacySaveTouched:false});
  }
  const promotionPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/original-npcs\/promote$/.exec(path);
  if(promotionPath&&req.method==="POST"){
   const data=await limited(req);
   if(!obj(data))throw Error("LAB_ORIGINAL_PROMOTION_REQUEST_INVALID");
   return reply(await promoteLabOriginalNpc({
    confirm:data.confirm as LabPromoteOriginalNpcArgs["confirm"],
    projectId:promotionPath[1],sessionId:promotionPath[2],
    expectedPackRevision:data.expectedPackRevision as number,
    expectedSessionRevision:data.expectedSessionRevision as number,
    seed:data.seed as LabPromoteOriginalNpcArgs["seed"],
    profile:data.profile as LabPromoteOriginalNpcArgs["profile"]
   }));
  }
  const eventReadPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/event_refs\/([A-Za-z_][A-Za-z0-9_.:-]{0,79})$/.exec(path);
  if(eventReadPath&&req.method==="GET")
   return reply(await readLabConfirmedEvent(eventReadPath[1],eventReadPath[2],eventReadPath[3]));
  const eventPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})\/events$/.exec(path);
  if(eventPath&&req.method==="POST"){
   const projectId=eventPath[1],sessionId=eventPath[2];
   const data=await limited(req);
   if(!obj(data)||!Number.isSafeInteger(data.expectedRevision))
    throw Error("LAB_REVISION_CONFLICT");
   try{
    return reply(await commitEvent({
     projectId,sessionId,expectedRevision:data.expectedRevision as number,
     expectedPackRevision:data.expectedPackRevision as number|undefined,
     event:data.event as LabConfirmedEvent,
    }));
   }catch(e){
    // Do not weaken CAS or the monotonic game clock. Give a fresh read-only
    // head to an authenticated caller so a different chat can reconcile.
    const error=unexpected(e);
    if(["LAB_REVISION_CONFLICT","LAB_EVENT_CLOCK_REGRESSION",
        "LAB_EVENT_ALREADY_APPLIED"].includes(error)){
     const loaded=await loadLabSessionFromKv(projectId,sessionId);
     return reply({ok:false,error,projectId,sessionId,
      requestedRevision:data.expectedRevision,
      currentRevision:loaded.sessionRevision,
      gameClock:loaded.session.gameClock,
      sourceRef:obj(data.event)&&typeof data.event.sourceRef==="string"?
       data.event.sourceRef:null,
      recovery:"READ_LATEST_SESSION_AND_EVENT_REF_BEFORE_RETRY; NEVER_BACKDATE_OR_DUPLICATE",
      legacySaveTouched:false},409);
    }
    throw e;
   }
  }
  const sessionPath=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})\/sessions\/([A-Za-z0-9_-]{3,64})$/.exec(path);
  if(sessionPath){
   const projectId=sessionPath[1],sessionId=sessionPath[2];
   await autoSyncGoogleProject(kv,projectId);
   const packEntry=await kv.get<LabStored>(keyOf(projectId));
   if(!packEntry.value)return reply({error:"LAB_PROJECT_NOT_FOUND"},404);
   const sessionKey=[ROOT,"sessions",projectId,sessionId];
   const current=await kv.get<LabSessionStored>(sessionKey);
   if((await kv.get(archivedLabKey(projectId,sessionId))).value)
    return reply({error:"LAB_CAMPAIGN_ARCHIVED"},409);
   if(req.method==="GET"){
    if(!current.value)return reply({error:"LAB_SESSION_NOT_FOUND"},404);
    return reply({schema:"RPG_LAB_SESSION_STORED_V1",revision:current.value.revision,updatedAt:current.value.updatedAt,
     session:await decodeLabSessionFromKv(kv,projectId,sessionId,current.value,await decodeLabPack(packEntry.value))});
   }
   if(req.method==="PUT"){
    const data=await limited(req);if(!obj(data))throw Error("LAB_SESSION_BODY_REQUIRED");
    if(!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision!==(current.value?.revision??0))throw Error("LAB_REVISION_CONFLICT");
    if(!current.value)requireDocsForCreation(kv);
    const pack=await decodeLabPack(packEntry.value);
    const session=validateLabSession(data.session as LabSession,pack);
    const previous=current.value?
     await decodeLabSessionFromKv(kv,projectId,sessionId,current.value,pack):null;
    assertLabDirectSessionPutAllowed(previous,session);
    if(session.sessionId!==sessionId)throw Error("LAB_SESSION_ID_MISMATCH");
    const value=await encodeLabSession(session,pack,(current.value?.revision??0)+1,kv.backend==="google-docs");
    const head=await prepareLabSessionHead(kv,projectId,sessionId,value);
    const commit=await kv.atomic().check({key:sessionKey,versionstamp:current.versionstamp}).set(sessionKey,head).commit();
    if(!commit.ok)throw Error("LAB_REVISION_CONFLICT");
    return reply({ok:true,projectId,sessionId,revision:value.revision,saved:true,legacySaveTouched:false});
   }
   return reply({error:"LAB_METHOD_NOT_ALLOWED"},405);
  }
  const match=/^\/rpg-lab\/v1\/projects\/([A-Za-z0-9_-]{3,64})(?:\/(import|evaluate))?$/.exec(path);
  if(!match)return reply({error:"LAB_ROUTE_NOT_FOUND"},404);
  const projectId=match[1],action=match[2]??null,kvKey=keyOf(projectId);
  if(action===null&&req.method==="GET"){
   await autoSyncGoogleProject(kv,projectId);
   const result=await kv.get<LabStored>(kvKey);
   if(!result.value)return reply({error:"LAB_PROJECT_NOT_FOUND"},404);
   return reply({schema:"RPG_LAB_PROJECT_V1",revision:result.value.revision,updatedAt:result.value.updatedAt,pack:await decodeLabPack(result.value)});
  }
  if(action==="evaluate"&&req.method==="POST"){
   await autoSyncGoogleProject(kv,projectId);
   const result=await kv.get<LabStored>(kvKey);
   if(!result.value)return reply({error:"LAB_PROJECT_NOT_FOUND"},404);
   const data=await limited(req);
   if(!obj(data))throw Error("LAB_EVALUATE_BODY_REQUIRED");
   if(data.expectedRevision!==undefined&&data.expectedRevision!==result.value.revision)throw Error("LAB_REVISION_CONFLICT");
   let savedSession:LabSession|undefined;
   const jobs=data.jobs as LabJob[];let sessionRevision:number|null=null;
   const activePack=await decodeLabPack(result.value);
   if(data.sessionId!==undefined){
    if(typeof data.sessionId!=="string"||!projectRe.test(data.sessionId))throw Error("LAB_SESSION_ID_INVALID");
    const sessionData=await kv.get<LabSessionStored>([ROOT,"sessions",projectId,data.sessionId]);
    if(!sessionData.value)throw Error("LAB_SESSION_NOT_FOUND");
    if(data.expectedSessionRevision!==undefined&&data.expectedSessionRevision!==sessionData.value.revision)
     throw Error("LAB_REVISION_CONFLICT");
    savedSession=await decodeLabSessionFromKv(kv,projectId,data.sessionId as string,sessionData.value,activePack);
    sessionRevision=sessionData.value.revision;
   }
   return reply({...evaluateLabPack(savedSession?effectiveSomniaPack(activePack,savedSession):activePack,jobs,raw=>savedSession?withSessionDefaults(raw,savedSession):raw),packRevision:result.value.revision,sessionRevision});
  }
  if(action===null&&req.method==="PUT"||action==="import"&&req.method==="POST"){
   const data=await limited(req);
   if(!obj(data))throw Error("LAB_IMPORT_BODY_REQUIRED");
   const binding=await kv.get(["rpg-lab-v1","google_bindings",projectId]);
   if(binding.value)throw Error("LAB_DRIVE_CONTROLLED_EDIT_IN_GOOGLE");
   const current=await kv.get<LabStored>(kvKey);
   if(!current.value)requireDocsForCreation(kv);
   const expected=data.expectedRevision;
   if(typeof expected!=="number"||!Number.isSafeInteger(expected)||expected<0||expected!==(current.value?.revision??0))throw Error("LAB_REVISION_CONFLICT");
   let pack:LabPack;
   if(action==="import"){
    pack=importLabFile(current.value?await decodeLabPack(current.value):null,projectId,data.file as LabFileImport);
   }else{
    pack=validateLabPack(data.pack as LabPack);
   }
   if(pack.projectId!==projectId)throw Error("LAB_PROJECT_MISMATCH");
   const value=await encodeLabPack(defaultDocsPolicy(pack,kv),(current.value?.revision??0)+1,kv.backend==="google-docs");
   const commit=await kv.atomic().check({key:kvKey,versionstamp:current.versionstamp}).set(kvKey,value).commit();
   if(!commit.ok)throw Error("LAB_REVISION_CONFLICT");
   return reply({ok:true,projectId,revision:value.revision,updatedAt:value.updatedAt,saved:true,legacySaveTouched:false});
  }
  return reply({error:"LAB_METHOD_NOT_ALLOWED"},405);
 }catch(e){
  const msg=unexpected(e);
  const status=["LAB_EVENT_ALREADY_APPLIED","LAB_REVISION_CONFLICT","LAB_CAMPAIGN_ALREADY_EXISTS",
    "LAB_ORIGINAL_PROMOTION_REVISION_CONFLICT","LAB_ORIGINAL_PROMOTION_ALREADY_REGISTERED",
    "LAB_ORIGINAL_PROMOTION_DRIVE_CONTROLLED","LAB_CAMPAIGN_ARCHIVED"].includes(msg)?409:["LAB_KV_DISABLED","LAB_DOCS_PROJECT_NOT_CONFIGURED","LAB_DOCS_WRITES_DISABLED","LAB_DOCS_COMMIT_UNCERTAIN"].includes(msg)?503:msg==="LAB_BODY_TOO_LARGE"?413:msg==="LAB_PROJECT_NOT_FOUND"||msg==="LAB_DRIVE_NOT_BOUND"?404:400;
  return reply({ok:false,error:msg},status);
 }
}
