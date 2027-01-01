import {validateEpisode,episodeIndex,type Episode} from "./episode.ts";
import {resolveSomniaPlan,type SomniaOperation} from "./somnia_turn.ts";
import {effectiveSomniaPack} from "./somnia_state.ts";
import {configuredProfileReport,PROFILE_REPORT_DELAY} from "./profile_policy.ts";
import type {WorldRegistry} from "./world_registry_archive.ts";
import {elapsedLabMs,labClockMinute} from "./game_clock.ts";
import type {MigrationBackupReceipt} from "./migration_receipt.ts";
/**
 * Confirmed, source-tagged, CAS-ready RPG Lab turn event.
 * Pure function. Never grants preview loot, rewrites canon or touches legacy saves.
 */
import {validateLabSession,type LabSession,type LabMemory,type LabNpcState,
 type LabWorkOrder,type LabPlayerFeature} from "./session.ts";
import type {LabPack} from "./engine.ts";
import {applyLabMythicChanges,type LabMythicChange,type LabMythicReview} from "./mythic_network.ts";
import {applyOrarioPlayerAction,type OrarioPlayerAction} from "./orario_player_event.ts";
import {validateOrarioHeroProfile,type OrarioHeroProfile} from "./orario_player_hero.ts";
import {freshChromaPalette,applyChromaPaletteChanges,
 type ChromaPaletteChange,type ChromaStainChange} from "./chroma_palette.ts";
import {applyNpcSuspicionChanges,type NpcSuspicionChange} from "./danmachi_suspicion.ts";
import {applyLabAmbientRumorChanges,type LabAmbientRumorChange} from "./ambient_rumors.ts";
import {evolveLabNpcAdaptation,type LabNpcAdaptationChange} from "./npc_adaptation.ts";
import {noteNpcFeature,type NpcFeatureObservation} from "./npc_perception.ts";
import {validateLabWorldEvidence,type LabWorldEvidenceInput} from "./world_evidence.ts";
import {applyLabFogChanges,type LabFogFactChange,type LabFogAreaChange} from "./fog_of_war.ts";
import {applyLabStoryChanges,type LabStoryFlagChange,type LabStoryArcChange,type LabTechniqueTraining} from "./story_consequences.ts";
import {applyLabSocialSignal,type LabSocialSignal} from "./social_dynamics_v2.ts";
import {dueLabWorldProjects,allowedLabProjectTransition,validateLabNpcMood,validateLabWorldProject,
 validateLabNpcDecision,type LabNpcMood,type LabNpcDecision,type LabNpcDecisionStance,
 type LabWorldProject} from "./living_world.ts";
import {newLinosState,validateLinosState,LINOS_RANKS,
 resolveLinosCast,regenerateLinosMp,type LinosAbilityRequest,type LinosState,type LinosScores,
 type LinosRank,type LinosSkill} from "./linos.ts";
const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(s:unknown):s is string=>typeof s==="string"&&ID.test(s)&&!["constructor","prototype","__proto__"].includes(s);
const phrase=(s:unknown,max:number):s is string=>typeof s==="string"&&s.length>0&&s.length<=max;
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const bounded=(x:unknown,max:number):x is string[]=>Array.isArray(x)&&x.length<=max&&x.every(good);
export type LabNpcObservation={
 npcId:string;channel:"seen"|"heard"|"experienced"|"report"|"rumor"|"deduction";
 perceivedFact:string;learnedAt:string;sourceActor?:string;relayedSourceRef?:string;locationId?:string;
 confidence:"certain"|"likely"|"uncertain"|"doubted"|"disproved";
 salience:"fleeting"|"ordinary"|"important"|"life_defining";
 privacy:"private"|"small_group"|"public";
};
export type LabLinosTurn=
 {type:"blessing";godConfirmed:true}|
 {type:"cast";request:LinosAbilityRequest}|
 {type:"time";mode:"quiet"|"combat"|"thread_use"}|
 {type:"learn";skill:LinosSkill;godConfirmed:true}|
 {type:"status_update";godConfirmed:true;current?:LinosScores;
   levelUp?:boolean;threadRank?:LinosRank}|
 {type:"audit_reconcile";approved:true;state:LinosState;evidenceRefs:string[]};
export type LabNpcSocialChange={
 npcId:string;
 /** Must cite this NPC's own previously confirmed memory, or new observation in this event. */
 evidenceRefs:string[];
 goal?:string|null;
 relationships?:Record<string,string|null>;
};
export type LabWorkOrderChange={
 orderId:string;expectedVersion:number;record:LabWorkOrder;
 /** Initial registration must cite at least two existing confirmed events. */
 evidenceRefs?:string[];
};
export type LabNpcInteraction={
 initiatorNpcId:string;recipientNpcId:string;action:string;outcome:string;
 salience:"fleeting"|"ordinary"|"important"|"life_defining";
 privacy:"private"|"small_group"|"public";witnessNpcIds?:string[];locationId?:string;
};
export type LabNpcPositionChange={npcId:string;locationId:string};
export type LabRumorRelay={
 speakerNpcId:string;listenerNpcId:string;sourceMemoryRef:string;
 /** A private confidence can be betrayed, but a deliberate breach must be recorded. */
 breachConfidence?:true;
 /** Exact preconfigured remote reporting channel. */
 routeId?:string;
};
export type LabIndependentAction={npcId:string;action:string;outcome:string;
 locationId?:string;privacy:"public"|"hidden"};
export type LabPlayerFeatureChange={
 featureId:string;expectedRevision:number;action:"set"|"remove";playerApproved:true;
 feature?:Pick<LabPlayerFeature,"description"|"significance"|"visibility">;
};
export type LabNpcDecisionChange={
 npcId:string;subjectId:string;stance:LabNpcDecisionStance;reason:string;
 evidenceRefs:string[];privacy:"public"|"private";nextReviewMinute?:number;
};
export type LabNpcMoodChange={
 npcId:string;evidenceRefs:string[];
 mood:null|{label:string;intensity:number;settleAfterMinute?:number;context?:string};
};
export type LabWorldProjectChange={projectId:string;expectedRevision:number;record:LabWorldProject};
export type LabConfirmedEvent={
 sourceRef:string;time:string;summary:string;kind:string;locationId?:string;
 /** Reuse this across machine events of ONE visible GM reply. */
 gmPostRef?:string;
 knownBy:string[];observations?:LabNpcObservation[];episode?:Episode;
 features?:NpcFeatureObservation[];linos?:LabLinosTurn;
 playerSystem?:OrarioPlayerAction;
 heroProfile?:OrarioHeroProfile;
 chromaReaction?:ChromaPaletteChange;
 chromaStainChanges?:ChromaStainChange[];
 npcSuspicionChanges?:NpcSuspicionChange[];
 worldActions?:LabIndependentAction[];
 npcInteractions?:LabNpcInteraction[];
 npcPositions?:LabNpcPositionChange[];
 socialDynamics?:LabSocialSignal[];
 rumorRelays?:LabRumorRelay[];
 ambientRumorChanges?:LabAmbientRumorChange[];
 mythicChanges?:LabMythicChange[];mythicReview?:LabMythicReview;
 npcAdaptations?:LabNpcAdaptationChange[];
 npcSocial?:LabNpcSocialChange[];
 moodChanges?:LabNpcMoodChange[];
 npcDecisionChanges?:LabNpcDecisionChange[];
 worldProjectChanges?:LabWorldProjectChange[];
 worldEvidence?:LabWorldEvidenceInput[];
 workOrderChanges?:LabWorkOrderChange[];
 discovered?:string[];playerLocationId?:string;playerWitnessed?:boolean;
 playerFogChanges?:LabFogFactChange[];playerAreaChanges?:LabFogAreaChange[];
 storyFlagChanges?:LabStoryFlagChange[];storyArcChanges?:LabStoryArcChange[];
 npcTechniqueTraining?:LabTechniqueTraining[];
 playerFeatureChanges?:LabPlayerFeatureChange[];
 somniaPlan?:SomniaOperation[];
 effects?:{resources?:Record<string,number>;inventory?:Record<string,number>};
 gmConfirmed:true;
};
const channels=["seen","heard","experienced","report","rumor","deduction"];
/** A narrative clock may be D1 HH:MM or Day 1 HH:MM. Nonmatching clocks
 * remain opaque, rather than enforcing an invented real-world timestamp. */
export function narrativeMinute(s:string):number|null{return labClockMinute(s);}
/** The new Linos event stream requires comparable clocks to prevent free
 * regeneration from narratively ambiguous time jumps. */
function nextTimeValid(after:string,before:string):boolean{
 const elapsed=elapsedLabMs(before,after);
 return elapsed!==null&&elapsed>=0;
}

export function applyConfirmedLabEvent(session:LabSession,pack:LabPack,event:LabConfirmedEvent,historicProof?:LabSession["events"][number],backupReceipt?:MigrationBackupReceipt,registry?:WorldRegistry,internalWorldStep=false):LabSession{
 validateLabSession(session,pack);
 if(!record(event)||event.gmConfirmed!==true||!good(event.sourceRef)||!good(event.kind)||
    !phrase(event.time,100)||!phrase(event.summary,600)||!bounded(event.knownBy,60))
  throw Error("LAB_EVENT_CONFIRMATION_REQUIRED");
 if(pack.requireEpisodeForPlayerTurns&&event.kind==="player_turn"&&event.episode===undefined)throw Error("LAB_EPISODE_REQUIRED");
 if(event.gmPostRef!==undefined&&!good(event.gmPostRef))
  throw Error("LAB_GM_POST_REF_INVALID");
 if(session.mythicNarrative&&event.kind==="player_turn"&&event.gmPostRef===undefined)
  throw Error("LAB_MYTHIC_GM_POST_REF_REQUIRED");
 // Once this campaign begins exact five-post tracking, no further gameplay
 // event may silently evade it. Legacy saves without the counter remain valid.
 if(session.player.hero?.id==="hero.chroma"&&session.gmPostCadence&&
   event.kind==="player_turn"&&event.gmPostRef===undefined)
  throw Error("CHROMA_GM_POST_REF_REQUIRED");
 if(event.locationId!==undefined&&(!good(event.locationId)||!pack.locations[event.locationId]))
  throw Error("LAB_EVENT_LOCATION_INVALID");
 if(event.playerLocationId!==undefined&&(!good(event.playerLocationId)||!pack.locations[event.playerLocationId]))
  throw Error("LAB_EVENT_PLAYER_LOCATION_INVALID");
 const elapsed=elapsedLabMs(session.gameClock,event.time);
 const previousMinute=narrativeMinute(session.gameClock),nextMinute=narrativeMinute(event.time);
 if(elapsed!==null&&elapsed<0)
  throw Error("LAB_EVENT_CLOCK_REGRESSION");
 // Once persistent world work exists, every future clock advance must be
 // comparable. An opaque date cannot silently bypass the due-review gate.
 if(Object.values(session.worldProjects??{}).some(p=>
    ["accepted","active","blocked"].includes(p.status))){
   if(previousMinute===null||nextMinute===null)
    throw Error("LAB_WORLD_PROJECT_CLOCK_COMPARABILITY_REQUIRED");
   if(!internalWorldStep&&nextMinute-previousMinute>10080&&
      Object.values(session.worldProjects??{}).some(p=>
       p.nextReviewMinute!==undefined&&p.nextReviewMinute<=nextMinute))
    throw Error("LAB_WORLD_PROJECT_CATCHUP_WINDOW_EXCEEDED");
 }
 if(session.events.some(e=>e.sourceRef===event.sourceRef))throw Error("LAB_EVENT_ALREADY_APPLIED");
 if(session.events.length>=256)throw Error("LAB_EVENT_JOURNAL_FULL");
 if(new Set(event.knownBy).size!==event.knownBy.length||event.knownBy.some(k=>!pack.npcProfiles[k]))
  throw Error("LAB_EVENT_WITNESS_INVALID");
 if(event.playerSystem!==undefined){
  if(pack.worldId!=="danmachi.orario"||event.linos!==undefined||
    event.effects!==undefined||event.playerSystem?.args===undefined)
   throw Error("ORARIO_PLAYER_EVENT_CONFLICT");
  if(event.playerSystem.kind==="hunt_batch"&&(event.kind!=="player_turn"||event.playerLocationId!==undefined&&event.playerLocationId!==session.player.locationId||event.locationId!==undefined&&event.locationId!==session.player.locationId))
   throw Error("HUNT_EVENT_LOCATION_OR_KIND_INVALID");
  if(event.playerSystem.kind==="init"&&event.kind!=="character_setup")
   throw Error("ORARIO_PLAYER_INIT_KIND_REQUIRED");
  if(["falna_bless","falna_update"].includes(event.playerSystem.kind)){
   const godId=event.playerSystem.args.godId;
   if(typeof godId!=="string"||!pack.npcProfiles[godId]||
      !event.knownBy.includes(godId))
    throw Error("ORARIO_PLAYER_FALNA_GOD_NOT_PRESENT");
  }
  if(event.playerSystem.kind==="medical_care"){
   const healerId=event.playerSystem.args.healerNpcId;
   if(event.kind!=="medical_care"||
     event.playerLocationId!=="orario.medical_ward"||
     typeof healerId!=="string"||!pack.npcProfiles[healerId]||
     !event.knownBy.includes(healerId)||
     !(event.observations??[]).some(o=>o.npcId===healerId&&
       o.channel==="experienced"))
    throw Error("ORARIO_PLAYER_MEDICAL_HEALER_NOT_CONFIRMED");
  }
 }
 if(event.linos!==undefined){
  if(pack.worldId!=="danmachi.orario"||!nextTimeValid(event.time,session.gameClock))
   throw Error("LAB_LINOS_TIME_INVALID");
 }
 const observations=event.observations??[];
 if(!Array.isArray(observations)||observations.length>32)throw Error("LAB_EVENT_OBSERVATIONS_INVALID");
 if(event.episode!==undefined)validateEpisode(event.episode,event.knownBy,observations.filter(o=>["seen","heard","experienced"].includes(o.channel)).map(o=>o.npcId));
 if(new Set(observations.map(x=>x.npcId)).size!==observations.length)
  throw Error("LAB_EVENT_DUPLICATE_NPC_OBSERVATION");
 const next=structuredClone(session);
 const visibleFog=applyLabFogChanges(session,pack,event);
 if(visibleFog!==undefined)next.playerFog=visibleFog;
 const nextStory=applyLabStoryChanges(session,pack,event);
 if(nextStory!==undefined)next.storyState=nextStory;
 // Main-character appearance is persistent state, not a transient narrator
 // reminder. Registering it changes no NPC's personal knowledge.
 if(event.heroProfile!==undefined){
  if(event.kind!=="character_setup"||session.player.hero!==undefined||
     event.playerSystem?.kind!=="init"||
     event.playerSystem.playerApproved!==true)
   throw Error("ORARIO_HERO_PROFILE_EVENT_INVALID");
  next.player.hero=validateOrarioHeroProfile(event.heroProfile);
  if(event.heroProfile.id==="hero.chroma")
   next.player.chromaPalette=freshChromaPalette();
 }
 if(event.chromaReaction!==undefined||event.chromaStainChanges!==undefined){
  if(!session.player.chromaPalette||
     !["player_turn","continuity_repair"].includes(event.kind))
   throw Error("CHROMA_PIGMENT_EVENT_INVALID");
  next.player.chromaPalette=applyChromaPaletteChanges(
   session.player.chromaPalette,event.chromaReaction,
   event.chromaStainChanges,event.sourceRef,event.time);
 }
 const changes=event.playerFeatureChanges??[];
 if(!Array.isArray(changes)||changes.length>24||
  new Set(changes.map(x=>x.featureId)).size!==changes.length)
  throw Error("LAB_PLAYER_FEATURE_BATCH_INVALID");
 if(changes.length&&!["character_setup","continuity_repair","player_turn"].includes(event.kind))
  throw Error("LAB_PLAYER_FEATURE_EDIT_KIND_INVALID");
 for(const change of changes){
  if(!record(change)||!good(change.featureId)||change.playerApproved!==true||
      !Number.isSafeInteger(change.expectedRevision)||change.expectedRevision<0||
      !["set","remove"].includes(change.action))
   throw Error("LAB_PLAYER_FEATURE_CHANGE_INVALID");
  const current=next.player.visibleFeatures?.[change.featureId];
  if((current?.revision??0)!==change.expectedRevision)
   throw Error("LAB_PLAYER_FEATURE_REVISION_CONFLICT");
  const updated={...(next.player.visibleFeatures??{})};
  if(change.action==="remove"){
   if(!current||change.feature!==undefined)throw Error("LAB_PLAYER_FEATURE_REMOVE_INVALID");
   delete updated[change.featureId];
  }else{
   if(!record(change.feature)||!phrase(change.feature.description,280)||
     !["routine","notable","transformative"].includes(change.feature.significance)||
     !["obvious","conditional"].includes(change.feature.visibility))
    throw Error("LAB_PLAYER_FEATURE_SET_INVALID");
   updated[change.featureId]={...change.feature,
    revision:change.expectedRevision+1,lastUpdatedRef:event.sourceRef};
  }
  next.player.visibleFeatures=updated;
 }
 if(event.linos!==undefined){
  const action=event.linos;
  if(!record(action)||!["blessing","cast","time","learn","status_update","audit_reconcile"].includes(action.type))
   throw Error("LAB_LINOS_EVENT_INVALID");
  let state=next.player.linos??newLinosState();
  validateLinosState(state);
  if(action.type==="audit_reconcile"){
   // Recovery is deliberately single-use: ONLY an untouched newLinosState()
   // can be reconciled using at least three already confirmed event references.
   // No cast, blessing or XP is retroactively replayed.
   if(event.kind!=="continuity_repair"||action.approved!==true||
      JSON.stringify(state)!==JSON.stringify(newLinosState())||
      !Array.isArray(action.evidenceRefs)||action.evidenceRefs.length<3||
      action.evidenceRefs.length>12||
      !action.evidenceRefs.every((ref:unknown)=>good(ref)&&session.events.some(ev=>ev.sourceRef===ref))||
      new Set(action.evidenceRefs).size!==action.evidenceRefs.length)
    throw Error("LAB_LINOS_AUDIT_RECONCILE_INVALID");
   const proposed=validateLinosState(action.state);
   if(!proposed.blessed||proposed.level!==1||
      proposed.unlockedSkills.length!==0||
      Object.values(proposed.past).some(x=>x!==0))
    throw Error("LAB_LINOS_AUDIT_RECONCILE_UNSUPPORTED");
   state=structuredClone(proposed);
  }else if(action.type==="blessing"){
   if(action.godConfirmed!==true||state.blessed||event.kind!=="blessing")
    throw Error("LAB_LINOS_BLESSING_INVALID");
   state={...state,blessed:true,level:1};
  }else if(action.type==="cast"){
   state=resolveLinosCast(state,action.request);
  }else if(action.type==="time"){
   const earlier=narrativeMinute(session.gameClock),later=narrativeMinute(event.time);
   if(earlier===null||later===null||later<earlier)
    throw Error("LAB_LINOS_TIME_UNVERIFIED");
   state=regenerateLinosMp(state,later-earlier,action.mode).state;
  }else if(action.type==="learn"){
   if(action.godConfirmed!==true||!state.blessed||event.kind!=="falna_update"||!event.summary||state.unlockedSkills.includes(action.skill))
    throw Error("LAB_LINOS_LEARNING_INVALID");
   if(!["optical_new","optical_hide","magic_drive","living_network",
    "cutting_loop","web_regeneration","healing_cocoon","draining_bindings",
    "microspikes","sensory_network","recolor"].includes(action.skill))
     throw Error("LAB_LINOS_SKILL_INVALID");
   state={...state,unlockedSkills:[...state.unlockedSkills,action.skill]};
  }else if(action.type==="status_update"){
   if(action.godConfirmed!==true||!state.blessed||event.kind!=="falna_update")
    throw Error("LAB_LINOS_STATUS_UPDATE_INVALID");
   if(action.levelUp){
    if(!Object.values(state.current).some(x=>x>=500)||state.level>=10||action.current!==undefined)
     throw Error("LAB_LINOS_LEVELUP_INVALID");
    const past={...state.past};
    for(const stat of ["str","end","dex","agi","mag"] as const)past[stat]+=state.current[stat];
    state={...state,level:state.level+1,past,current:{str:0,end:0,dex:0,agi:0,mag:0}};
   }else if(action.current){
    for(const stat of ["str","end","dex","agi","mag"] as const){
     if(!Number.isInteger(action.current[stat])||action.current[stat]<state.current[stat]||
       action.current[stat]>1999)throw Error("LAB_LINOS_STATUS_SCORE_INVALID");
    }
    state={...state,current:{...action.current}};
   }
   if(action.threadRank!==undefined){
    const old=state.threadRank?LINOS_RANKS.indexOf(state.threadRank):-1;
    const index=LINOS_RANKS.indexOf(action.threadRank);
    if(index<0||index>old+1||index<=old)throw Error("LAB_LINOS_RANK_PROGRESS_INVALID");
    state={...state,threadRank:action.threadRank};
   }
  }
  next.player.linos=validateLinosState(state);
 }
 if(event.discovered!==undefined){
  if(!bounded(event.discovered,120)||event.discovered.some(k=>!pack.locations[k]))
   throw Error("LAB_EVENT_DISCOVERY_INVALID");
  next.discovered=[...new Set([...next.discovered,...event.discovered])];
  if(next.discovered.length>500)throw Error("LAB_EVENT_DISCOVERY_LIMIT");
 }
 if(event.playerLocationId!==undefined){
  if(!next.discovered.includes(event.playerLocationId))throw Error("LAB_EVENT_LOCATION_NOT_DISCOVERED");
  next.player.locationId=event.playerLocationId;
 }
 const features=event.features??[];
 if(!Array.isArray(features)||features.length>24)throw Error("LAB_FEATURE_BATCH_INVALID");
 if(new Set(features.map(x=>x.npcId+"|"+x.featureId)).size!==features.length)
  throw Error("LAB_FEATURE_DUPLICATE_OBSERVATION");
 for(const feature of features){
  if(!record(feature)||!good(feature.npcId)||!pack.npcProfiles[feature.npcId]||
    !good(feature.featureId))throw Error("LAB_FEATURE_OBSERVATION_INVALID");
  const npc=next.npcs[feature.npcId]??{knownFacts:[],memories:[]};
  const old=npc.perceptions?.[feature.featureId];
  if(!old&&Object.keys(npc.perceptions??{}).length>=32)throw Error("LAB_FEATURE_COUNT_LIMIT");
  // Provenance must predate this turn, or the source must have actually
  // observed the same feature earlier in this confirmed event.
  const hasSourceObserved=(actor:string,featureId:string,ref:string)=>{
   if(ref===event.sourceRef&&event.knownBy.includes(actor))
    return features.some(x=>x.npcId===actor&&x.featureId===featureId&&x.channel==="seen");
   const mem=session.npcs[actor]?.perceptions?.[featureId];
   return !!mem&&mem.notices>0&&
    (mem.firstSeenRef===ref||mem.lastSeenRef===ref);
  };
  const known=noteNpcFeature(old,feature,event.sourceRef,event.knownBy,{hasSourceObserved});
  npc.perceptions={...(npc.perceptions??{}),[feature.featureId]:known};
  next.npcs[feature.npcId]=npc;
 }
 for(const observation of observations){
  if(!record(observation)||!good(observation.npcId)||!pack.npcProfiles[observation.npcId]||
     !channels.includes(observation.channel)||!phrase(observation.perceivedFact,600)||
     !phrase(observation.learnedAt,100)||
     !["certain","likely","uncertain","doubted","disproved"].includes(observation.confidence)||
     !["fleeting","ordinary","important","life_defining"].includes(observation.salience)||
     !["private","small_group","public"].includes(observation.privacy))
   throw Error("LAB_EVENT_OBSERVATION_INVALID");
  if(observation.locationId!==undefined&&!pack.locations[observation.locationId])throw Error("LAB_EVENT_OBSERVATION_LOCATION_UNKNOWN");
  const direct=["seen","heard","experienced"].includes(observation.channel);
  if(direct&&!event.knownBy.includes(observation.npcId))
   throw Error("LAB_EVENT_NO_DIRECT_WITNESS_EVIDENCE");
  if(!direct&&(!good(observation.sourceActor)||observation.sourceActor===observation.npcId))
   throw Error("LAB_EVENT_REPORT_SOURCE_REQUIRED");
  if(observation.relayedSourceRef!==undefined){
   if(direct||!good(observation.relayedSourceRef)||!pack.npcProfiles[observation.sourceActor??""])
    throw Error("LAB_EVENT_RELAY_INVALID");
   const src=observation.sourceActor!;
   const witnessNow=event.sourceRef===observation.relayedSourceRef&&event.knownBy.includes(src);
   const remembered=!!session.npcs[src]?.memories.some(m=>m.sourceRef===observation.relayedSourceRef);
   if(!witnessNow&&!remembered)throw Error("LAB_EVENT_RELAY_SOURCE_UNVERIFIED");
  }
  const state:LabNpcState=next.npcs[observation.npcId]??{knownFacts:[],memories:[]};
  if(state.memories.length>=512)throw Error("LAB_EVENT_NPC_MEMORY_FULL");
  const sourceMemory=observation.relayedSourceRef?session.npcs[observation.sourceActor??""]?.memories.find(m=>m.sourceRef===observation.relayedSourceRef):undefined;
  const memory:LabMemory={
   sourceRef:event.sourceRef,summary:observation.perceivedFact,
   perceivedFact:observation.perceivedFact,learnedAt:observation.learnedAt,
   eventTime:event.time,knownBy:[observation.npcId],
   channel:observation.channel,confidence:observation.confidence,
   salience:observation.salience,privacy:observation.privacy,
   ...(direct&&event.episode?{episodeIndex:episodeIndex(event.episode,observation.npcId)}:{}),
   ...(observation.sourceActor?{sourceActor:observation.sourceActor}:{}),
   ...(observation.relayedSourceRef?{relayedSourceRef:observation.relayedSourceRef}:{}),
   ...(observation.relayedSourceRef?{originSourceRef:sourceMemory?.originSourceRef??sourceMemory?.relayedSourceRef??observation.relayedSourceRef}:{}),
   ...(observation.locationId??event.locationId?{locationId:observation.locationId??event.locationId}:{}),
  };
  state.memories.push(memory);
  if(!state.knownFacts.includes(event.sourceRef))state.knownFacts.push(event.sourceRef);
  if(state.knownFacts.length>512)throw Error("LAB_EVENT_NPC_KNOWLEDGE_FULL");
  next.npcs[observation.npcId]=state;
 }
 // Confirmed NPC-to-NPC contact is an independent world event, not flavor
 // revolving around the player. Each participant remembers the interaction,
 // but no claim made during it is silently converted into objective truth.
 const interactions=event.npcInteractions??[];
 if(!Array.isArray(interactions)||interactions.length>12)
  throw Error("LAB_NPC_INTERACTIONS_INVALID");
 for(const interaction of interactions){
  if(!record(interaction)||!good(interaction.initiatorNpcId)||
      !good(interaction.recipientNpcId)||
      interaction.initiatorNpcId===interaction.recipientNpcId||
      !pack.npcProfiles[interaction.initiatorNpcId]||
      !pack.npcProfiles[interaction.recipientNpcId]||
      !phrase(interaction.action,160)||!phrase(interaction.outcome,300)||
      !["private","small_group","public"].includes(interaction.privacy)||
      !["fleeting","ordinary","important","life_defining"].includes(interaction.salience)||
      (interaction.witnessNpcIds!==undefined&&
       (!bounded(interaction.witnessNpcIds,12)||
        interaction.witnessNpcIds.some(x=>!pack.npcProfiles[x]||
          !event.knownBy.includes(x)))))
   throw Error("LAB_NPC_INTERACTION_INVALID");
  if(interaction.locationId!==undefined&&!pack.locations[interaction.locationId])throw Error("LAB_NPC_INTERACTION_LOCATION_UNKNOWN");
  const remoteRoute=event.rumorRelays?.some(r=>r.routeId&&r.speakerNpcId===interaction.initiatorNpcId&&r.listenerNpcId===interaction.recipientNpcId);
  const contactLocation=interaction.locationId??(remoteRoute?undefined:event.locationId);
  const listeners=new Set([interaction.initiatorNpcId,interaction.recipientNpcId,
    ...(interaction.witnessNpcIds??[])]);
  for(const npcId of listeners){
   const state:LabNpcState=next.npcs[npcId]??{knownFacts:[],memories:[]};
   if(state.memories.length>=512||state.knownFacts.length>=512)
    throw Error("LAB_NPC_INTERACTION_MEMORY_FULL");
   const participant=npcId===interaction.initiatorNpcId||
    npcId===interaction.recipientNpcId;
   const text=interaction.action+"; "+interaction.outcome;
   const memory:LabMemory={
    sourceRef:event.sourceRef,summary:text,perceivedFact:text,
    learnedAt:event.time,eventTime:event.time,knownBy:[npcId],
    channel:participant?"experienced":"heard",confidence:"certain",
    salience:interaction.salience,privacy:interaction.privacy,
    sourceActor:interaction.initiatorNpcId,
    ...(contactLocation?{locationId:contactLocation}:{})
   };
   if(!state.memories.some(m=>m.sourceRef===event.sourceRef))state.memories.push(memory);
   if(!state.knownFacts.includes(event.sourceRef))
    state.knownFacts.push(event.sourceRef);
   next.npcs[npcId]=state;
  }
  next.worldEvents??=[];
  if(next.worldEvents.length>=256)throw Error("LAB_WORLD_JOURNAL_FULL");
  next.worldEvents.push({sourceRef:event.sourceRef,time:event.time,
   npcId:interaction.initiatorNpcId,targetNpcId:interaction.recipientNpcId,
   action:interaction.action,outcome:interaction.outcome,
   privacy:interaction.privacy==="public"?"public":"hidden",
   ...(contactLocation?{locationId:contactLocation}:{})});
 }
 // Directed feelings are only changed by a participant with grounded
 // remembered evidence; they do not mutate a canon's immutable personality.
 const signals=event.socialDynamics??[];
 if(!Array.isArray(signals)||signals.length>24||
   new Set(signals.map(x=>x.npcId+"|"+x.towardNpcId)).size!==signals.length)
  throw Error("LAB_SOCIAL_DYNAMICS_BATCH_INVALID");
 for(const signal of signals){
  if(!record(signal)||!good(signal.npcId)||!good(signal.towardNpcId)||
    !pack.npcProfiles[signal.npcId]||!pack.npcProfiles[signal.towardNpcId]||
    signal.npcId===signal.towardNpcId||nextMinute===null)
   throw Error("LAB_SOCIAL_DYNAMICS_INVALID");
  const state:LabNpcState=next.npcs[signal.npcId]??{knownFacts:[],memories:[]};
  if(!Array.isArray(signal.evidenceRefs)||!signal.evidenceRefs.length||
    !signal.evidenceRefs.every(ref=>state.memories.some(m=>m.sourceRef===ref)))
   throw Error("LAB_SOCIAL_DYNAMICS_UNVERIFIED");
  if(!state.socialDynamics?.[signal.towardNpcId]&&
     Object.keys(state.socialDynamics??{}).length>=80)
   throw Error("LAB_SOCIAL_DYNAMICS_LIMIT");
  state.socialDynamics={...(state.socialDynamics??{}),
   [signal.towardNpcId]:applyLabSocialSignal(
    state.socialDynamics?.[signal.towardNpcId],signal,event.sourceRef,nextMinute)};
  next.npcs[signal.npcId]=state;
 }
 // Positions must be supported by a confirmed physical action or by a
 // direct witness of arrival. A claimed location is not teleportation.
 const positions=event.npcPositions??[];
 if(!Array.isArray(positions)||positions.length>24||
    new Set(positions.map(x=>x.npcId)).size!==positions.length)
  throw Error("LAB_NPC_POSITIONS_BATCH_INVALID");
 for(const position of positions){
  if(!record(position)||!good(position.npcId)||!pack.npcProfiles[position.npcId]||
    !good(position.locationId)||!pack.locations[position.locationId])
   throw Error("LAB_NPC_POSITION_INVALID");
  const actualMove=event.worldActions?.some(a=>
   a.npcId===position.npcId&&a.locationId===position.locationId);
  const witness=event.locationId===position.locationId&&
   event.knownBy.includes(position.npcId)&&
   observations.some(o=>o.npcId===position.npcId&&
    ["seen","heard","experienced"].includes(o.channel));
  if(!actualMove&&!witness)throw Error("LAB_NPC_POSITION_NOT_EVIDENCED");
  const state:LabNpcState=next.npcs[position.npcId]??{knownFacts:[],memories:[]};
  state.locationId=position.locationId;
  state.locationSourceRef=event.sourceRef;
  next.npcs[position.npcId]=state;
 }
 // Rumor propagation requires a real exchange. A reported origin never
 // becomes a test, and a privately sourced secret requires an explicit breach.
 const relays=event.rumorRelays??[];
 if(!Array.isArray(relays)||relays.length>12||
    new Set(relays.map(x=>x.speakerNpcId+"|"+x.listenerNpcId+"|"+
     x.sourceMemoryRef)).size!==relays.length)
   throw Error("LAB_RUMOR_BATCH_INVALID");
 for(const relay of relays){
  if(!record(relay)||!good(relay.speakerNpcId)||!good(relay.listenerNpcId)||
   relay.speakerNpcId===relay.listenerNpcId||
   !pack.npcProfiles[relay.speakerNpcId]||!pack.npcProfiles[relay.listenerNpcId]||
   !good(relay.sourceMemoryRef))
   throw Error("LAB_RUMOR_RELAY_INVALID");
  const source=session.npcs[relay.speakerNpcId]?.memories.find(m=>
   m.sourceRef===relay.sourceMemoryRef);
  if(!source)throw Error("LAB_RUMOR_SOURCE_NOT_KNOWN");
  if(source.privacy==="private"&&relay.breachConfidence!==true)
   throw Error("LAB_RUMOR_PRIVATE_SOURCE_NO_DISCLOSURE");
  const paired=interactions.some(x=>
   (x.initiatorNpcId===relay.speakerNpcId&&x.recipientNpcId===relay.listenerNpcId)||
   (x.recipientNpcId===relay.speakerNpcId&&x.initiatorNpcId===relay.listenerNpcId));
  const relayed=observations.some(x=>x.npcId===relay.listenerNpcId&&
   ["report","rumor"].includes(x.channel)&&x.sourceActor===relay.speakerNpcId&&
   x.relayedSourceRef===relay.sourceMemoryRef);
  if(!paired||!relayed)throw Error("LAB_RUMOR_ENCOUNTER_MISSING");
  const from=session.npcs[relay.speakerNpcId]?.locationId;
  const to=session.npcs[relay.listenerNpcId]?.locationId;
  if(relay.routeId!==undefined){
   const rule=pack.autonomyRules?.reports?.find(r=>r.id===relay.routeId&&r.speakerId===relay.speakerNpcId&&r.listenerId===relay.listenerNpcId)??
    (configuredProfileReport(pack,relay.speakerNpcId,relay.listenerNpcId,relay.routeId)?{delayMinutes:PROFILE_REPORT_DELAY,terms:[]}:undefined);
   if(!rule||source.privacy!=="public"||["disproved","doubted"].includes(source.confidence??"")||
      (elapsedLabMs(source.learnedAt,event.time)??-1)<rule.delayMinutes*60000||
      (rule.terms.length>0&&!rule.terms.some(t=>(source.perceivedFact??source.summary).toLowerCase().includes(t.toLowerCase())))||
      !observations.some(o=>o.npcId===relay.listenerNpcId&&o.sourceActor===relay.speakerNpcId&&
        o.relayedSourceRef===relay.sourceMemoryRef&&o.channel==="report"&&o.confidence==="uncertain"&&
        o.perceivedFact===(source.perceivedFact??source.summary).slice(0,600)))
    throw Error("LAB_RUMOR_REPORT_ROUTE_INVALID");
  }
  if(from&&to&&from!==to&&relay.routeId===undefined&&
    !positions.some(x=>x.npcId===relay.speakerNpcId||x.npcId===relay.listenerNpcId))
   throw Error("LAB_RUMOR_REMOTE_CONTACT_NOT_ESTABLISHED");
 }
 // World-level evidence is scoped: two 2mm tested strands do not prove
 // a claimed 10mm capacity, nor does a breastplate test prove damage to gods.
 const evidence=event.worldEvidence??[];
 if(!Array.isArray(evidence)||evidence.length>24||
   new Set(evidence.map(x=>x.factId)).size!==evidence.length)
  throw Error("LAB_WORLD_EVIDENCE_BATCH_INVALID");
 for(const input of evidence){
  if(!record(input)||!good(input.factId)||
     (next.worldEvidence?.[input.factId]||registry?.facts[input.factId]))
   throw Error("LAB_WORLD_EVIDENCE_DUPLICATE_OR_BAD_ID");
  const fact=validateLabWorldEvidence({...input,sourceRef:event.sourceRef});
  if(fact.observedBy.some(npcId=>!event.knownBy.includes(npcId)||
    !observations.some(o=>o.npcId===npcId&&
     ["seen","heard","experienced"].includes(o.channel))))
   throw Error("LAB_WORLD_EVIDENCE_OBSERVER_NOT_ESTABLISHED");
  if(fact.locationId!==undefined&&!pack.locations[fact.locationId])
   throw Error("LAB_WORLD_EVIDENCE_LOCATION_UNKNOWN");
  if(fact.supersedesFactId!==undefined&&
     (!(session.worldEvidence?.[fact.supersedesFactId]||registry?.facts[fact.supersedesFactId])||
      fact.supersedesFactId===fact.factId))
   throw Error("LAB_WORLD_EVIDENCE_SUPERSEDED_SOURCE_UNKNOWN");
  next.worldEvidence={...(next.worldEvidence??{}),
   [fact.factId]:fact};
 }
 // Interpretations and current objectives are updated only from the NPC's own
 // confirmed memories. This does not alter immutable canonical personality.
 const social=event.npcSocial??[];
 if(!Array.isArray(social)||social.length>24||
   new Set(social.map(x=>x.npcId)).size!==social.length)
  throw Error("LAB_NPC_SOCIAL_BATCH_INVALID");
 for(const change of social){
  if(!record(change)||!good(change.npcId)||!pack.npcProfiles[change.npcId]||
    !bounded(change.evidenceRefs,12)||change.evidenceRefs.length<1||
    new Set(change.evidenceRefs).size!==change.evidenceRefs.length||
    (change.goal===undefined&&change.relationships===undefined)||
    (change.goal!==undefined&&change.goal!==null&&!phrase(change.goal,300))||
    (change.relationships!==undefined&&
     (!record(change.relationships)||Object.keys(change.relationships).length>12)))
   throw Error("LAB_NPC_SOCIAL_INVALID");
  const state:LabNpcState=next.npcs[change.npcId]??{knownFacts:[],memories:[]};
  if(!change.evidenceRefs.every(ref=>state.memories.some(m=>m.sourceRef===ref)))
   throw Error("LAB_NPC_SOCIAL_UNVERIFIED_MEMORY");
  if(change.goal!==undefined){
   if(change.goal===null)delete state.currentGoal;
   else state.currentGoal=change.goal;
  }
  if(change.relationships!==undefined){
   const relations={...(state.relationships??{})};
   for(const [target,value] of Object.entries(change.relationships)){
    if(!good(target)||(value!==null&&!phrase(value,250)))
     throw Error("LAB_NPC_SOCIAL_RELATION_INVALID");
    if(value===null)delete relations[target];
    else relations[target]=value;
   }
   state.relationships=relations;
  }
  next.npcs[change.npcId]=state;
 }
 // A contract is an obligation, not a second transfer of money or MP.
 // Future updates are CAS-versioned and do not rewrite contractual amounts
 // without the client's direct, explicitly recorded participation.
 const workOrderChanges=event.workOrderChanges??[];
 if(!Array.isArray(workOrderChanges)||workOrderChanges.length>8||
    new Set(workOrderChanges.map(x=>x.orderId)).size!==workOrderChanges.length)
  throw Error("LAB_WORKORDER_CHANGES_INVALID");
 for(const change of workOrderChanges){
  if(!record(change)||!good(change.orderId)||
    !Number.isSafeInteger(change.expectedVersion)||change.expectedVersion<0||
    !record(change.record)||!pack.npcProfiles[change.record.clientNpcId])
   throw Error("LAB_WORKORDER_CHANGE_INVALID");
  const orders=next.player.workOrders??{};
  const old=orders[change.orderId];
  if((old?.version??0)!==change.expectedVersion||
    change.record.version!==change.expectedVersion+1||
    change.record.lastUpdatedRef!==event.sourceRef)
   throw Error("LAB_WORKORDER_VERSION_CONFLICT");
  if(!old){
   if(event.kind!=="continuity_repair"&&event.kind!=="order_contract"&&event.kind!=="player_turn")
    throw Error("LAB_WORKORDER_REGISTER_KIND");
   // Contract evidence survives narrative archiving: the client's own
   // confirmed memories remain in the session after events roll to KV archives.
   const clientMemories=session.npcs[change.record.clientNpcId]?.memories??[];
   if(!bounded(change.evidenceRefs,16)||change.evidenceRefs.length<2||
      new Set(change.evidenceRefs).size!==change.evidenceRefs.length||
      !Array.isArray(change.record.evidenceRefs)||
      !change.record.evidenceRefs.every(ref=>change.evidenceRefs!.includes(ref))||
      !change.evidenceRefs.every(ref=>
       session.events.some(oldEvent=>oldEvent.sourceRef===ref)||
       clientMemories.some(mem=>mem.sourceRef===ref)))
    throw Error("LAB_WORKORDER_SOURCE_UNVERIFIED");
  }else{
   if(JSON.stringify(old.evidenceRefs)!==JSON.stringify(change.record.evidenceRefs))
    throw Error("LAB_WORKORDER_ORIGINAL_EVIDENCE_CHANGED");
   const terms=["clientNpcId","signedAt","totalValis","depositValis",
    "balanceValis","warrantyDays","freeAlterations"] as const;
   const termsChanged=terms.some(k=>old[k]!==change.record[k])||
    old.dueFrom!==change.record.dueFrom||old.dueTo!==change.record.dueTo;
   if(termsChanged&&(!event.knownBy.includes(old.clientNpcId)||
     !observations.some(o=>o.npcId===old.clientNpcId)))
    throw Error("LAB_WORKORDER_RENEGOTIATION_NOT_CONFIRMED");
   const allowed:Record<string,string[]>={
    contracted:["contracted","preparing","cancelled"],
    preparing:["preparing","weaving","ready","cancelled"],
    weaving:["weaving","ready","cancelled"],
    ready:["ready","weaving","delivered","cancelled"],
    delivered:["delivered"],cancelled:["cancelled"]};
   if(!allowed[old.status]?.includes(change.record.status))
    throw Error("LAB_WORKORDER_STATUS_REGRESSION");
  }
  next.player.workOrders={...orders,[change.orderId]:structuredClone(change.record)};
 }
 // Emotional inertia: anger, curiosity and embarrassment never reset merely
 // because the scene ends, the player apologizes or a narrator changes tone.
 const moods=event.moodChanges??[];
 if(!Array.isArray(moods)||moods.length>24||
    new Set(moods.map(x=>x.npcId)).size!==moods.length)
  throw Error("LAB_NPC_MOOD_BATCH_INVALID");
 for(const change of moods){
  if(!record(change)||!good(change.npcId)||!pack.npcProfiles[change.npcId]||
   !bounded(change.evidenceRefs,12)||change.evidenceRefs.length<1||
   new Set(change.evidenceRefs).size!==change.evidenceRefs.length||
   (change.mood!==null&&!record(change.mood)))
   throw Error("LAB_NPC_MOOD_CHANGE_INVALID");
  const state:LabNpcState=next.npcs[change.npcId]??{knownFacts:[],memories:[]};
  if(!change.evidenceRefs.every(ref=>state.memories.some(m=>m.sourceRef===ref)))
   throw Error("LAB_NPC_MOOD_UNVERIFIED_MEMORY");
  if(change.mood===null){
   delete state.mood;
  }else{
   if(nextMinute===null)throw Error("LAB_NPC_MOOD_CLOCK_REQUIRED");
   const m:LabNpcMood={...change.mood,causeRef:event.sourceRef,sinceMinute:nextMinute};
   state.mood=validateLabNpcMood(m);
  }
  next.npcs[change.npcId]=state;
 }
 // Decisions survive interruptions, apologies and narration resets. They may be
 // revised only by another source-linked decision from the same NPC.
 const decisions=event.npcDecisionChanges??[];
 if(!Array.isArray(decisions)||decisions.length>24||
  new Set(decisions.map(d=>d.npcId+"|"+d.subjectId)).size!==decisions.length)
  throw Error("LAB_NPC_DECISION_BATCH_INVALID");
 for(const change of decisions){
  if(!record(change)||!good(change.npcId)||!pack.npcProfiles[change.npcId]||
      !good(change.subjectId)||!phrase(change.reason,320)||
      !bounded(change.evidenceRefs,12)||change.evidenceRefs.length<1||
      !["public","private"].includes(change.privacy)||nextMinute===null)
   throw Error("LAB_NPC_DECISION_CHANGE_INVALID");
  const state:LabNpcState=next.npcs[change.npcId]??{knownFacts:[],memories:[]};
  const ownAction=event.worldActions?.some(a=>a.npcId===change.npcId)===true;
  if(!change.evidenceRefs.every(ref=>state.memories.some(m=>m.sourceRef===ref)||
     (ref===event.sourceRef&&ownAction)))
   throw Error("LAB_NPC_DECISION_UNVERIFIED_EVIDENCE");
  const old=state.decisions?.[change.subjectId];
  if(!old&&Object.keys(state.decisions??{}).length>=32)
   throw Error("LAB_NPC_DECISION_LIMIT");
  const decision:LabNpcDecision={
   subjectId:change.subjectId,stance:change.stance,reason:change.reason,
   sourceRef:event.sourceRef,madeAtMinute:nextMinute,
   revision:(old?.revision??0)+1,privacy:change.privacy,
   ...(change.nextReviewMinute!==undefined?{nextReviewMinute:change.nextReviewMinute}:{})
  };
  state.decisions={...(state.decisions??{}),
   [change.subjectId]:validateLabNpcDecision(decision)};
  next.npcs[change.npcId]=state;
 }
 // Stateful NPC/faction work. Nothing advances in the background simply because
 // the narrator says "we will test it"; advancing world time requires review
 // of every overdue accepted task, or an explicit grounded closure.
 const projectChanges=event.worldProjectChanges??[];
 if(!Array.isArray(projectChanges)||projectChanges.length>24||
    new Set(projectChanges.map(x=>x.projectId)).size!==projectChanges.length)
   throw Error("LAB_WORLD_PROJECT_CHANGE_BATCH_INVALID");
 for(const change of projectChanges){
  if(!record(change)||!good(change.projectId)||
     !Number.isSafeInteger(change.expectedRevision)||change.expectedRevision<0||
     !record(change.record)||nextMinute===null)
    throw Error("LAB_WORLD_PROJECT_CHANGE_INVALID");
  if(registry?.projects[change.projectId]&&!session.worldProjects?.[change.projectId])throw Error("LAB_WORLD_PROJECT_ARCHIVED_TERMINAL");
  const prev=session.worldProjects?.[change.projectId];
  if((prev?.revision??0)!==change.expectedRevision||
     change.record.revision!==change.expectedRevision+1||
     change.record.latestEvidenceRef!==event.sourceRef||
     change.record.lastReviewMinute!==nextMinute)
    throw Error("LAB_WORLD_PROJECT_REVISION_CONFLICT");
  const candidate=validateLabWorldProject(change.projectId,change.record,pack);
  if(candidate.startedMinute>nextMinute)
    throw Error("LAB_WORLD_PROJECT_FUTURE_START");
  if(prev){
   if(candidate.ownerNpcId!==prev.ownerNpcId||candidate.originRef!==prev.originRef||
      candidate.startedMinute!==prev.startedMinute||
      !allowedLabProjectTransition(prev.status,candidate.status)||
      prev.status==="completed"||prev.status==="rejected"||prev.status==="cancelled")
    throw Error("LAB_WORLD_PROJECT_TRANSITION_INVALID");
  }else{
   if(candidate.startedMinute!==nextMinute||candidate.originRef!==event.sourceRef)
    throw Error("LAB_WORLD_PROJECT_ORIGIN_INVALID");
   const witnessedAcceptance=event.knownBy.includes(candidate.ownerNpcId)&&
    observations.some(o=>o.npcId===candidate.ownerNpcId&&
     ["seen","heard","experienced"].includes(o.channel));
   const independentAcceptance=event.worldActions?.some(a=>
    a.npcId===candidate.ownerNpcId);
   if(!witnessedAcceptance&&!independentAcceptance)
    throw Error("LAB_WORLD_PROJECT_OWNER_UNAWARE");
  }
  // Direct participation or an established responsibility is required. A player
  // cannot assign arbitrary private work to a total stranger through narration.
  if(!prev&&!["proposed","accepted"].includes(candidate.status))
   throw Error("LAB_WORLD_PROJECT_INITIAL_STATUS");
  if(prev&&!event.worldActions?.some(a=>a.npcId===candidate.ownerNpcId)&&
      !observations.some(o=>o.npcId===candidate.ownerNpcId)&&
      !event.npcInteractions?.some(a=>a.initiatorNpcId===candidate.ownerNpcId||
       a.recipientNpcId===candidate.ownerNpcId))
   throw Error("LAB_WORLD_PROJECT_NO_OWNER_ACTION");
  next.worldProjects={...(next.worldProjects??{}),
    [change.projectId]:structuredClone(candidate)};
 }
 if(nextMinute!==null&&previousMinute!==null&&nextMinute>previousMinute){
  const due=dueLabWorldProjects(session.worldProjects,nextMinute);
  const reviewed=new Set(projectChanges.map(p=>p.projectId));
  if(!internalWorldStep&&due.some(p=>!reviewed.has(p.projectId)))
    throw Error("LAB_WORLD_PROJECT_REVIEW_REQUIRED:"+due.filter(p=>!reviewed.has(p.projectId))
     .map(p=>p.projectId).join(","));
 }
 if(event.somniaPlan!==undefined){
  const result=resolveSomniaPlan(pack,session,event);
  // Preserve changes to non-mechanical player fields from this semantic event.
  next.player={...next.player,resources:result.player.resources,stats:result.player.stats,inventory:result.player.inventory,somnia:result.player.somnia};
 }else if(event.kind==="player_turn"&&(Object.keys(session.player.somnia?.rifts??{}).length||session.player.somnia?.barrier))
  throw Error("SOMNIA_ACTIVE_PROCESS_PLAN_REQUIRED");
 if(event.effects!==undefined){
  const defs=effectiveSomniaPack(pack,session).resources;
  if(!record(event.effects))throw Error("LAB_EVENT_EFFECT_INVALID");
  for(const category of ["resources","inventory"] as const){
   const changes=event.effects[category];
   if(changes===undefined)continue;
   if(!record(changes)||Object.keys(changes).length>80)throw Error("LAB_EVENT_EFFECT_INVALID");
   const target=next.player[category] as Record<string,number>;
   for(const [key,delta] of Object.entries(changes)){
    if(!good(key)||typeof delta!=="number"||!Number.isFinite(delta)||Math.abs(delta)>1e9)
     throw Error("LAB_EVENT_EFFECT_INVALID");
    if(category==="inventory"&&!Number.isInteger(delta))throw Error("LAB_EVENT_EFFECT_INTEGER");
    const value=(target[key]??0)+delta;
    if(!Number.isFinite(value)||value<0||value>1e12||(category==="inventory"&&!Number.isInteger(value)))
     throw Error("LAB_EVENT_EFFECT_OUT_OF_BOUNDS");
    if(category==="resources"&&(!defs[key]||value<defs[key].min||value>defs[key].max))
     throw Error("LAB_EVENT_RESOURCE_OUT_OF_BOUNDS");
    target[key]=value;
   }
  }
 }
 const worldActions=event.worldActions??[];
 if(!Array.isArray(worldActions)||worldActions.length>12)throw Error("LAB_WORLD_ACTIONS_INVALID");
 if(worldActions.length){
  next.worldEvents??=[];
  if(next.worldEvents.length+worldActions.length>256)throw Error("LAB_WORLD_JOURNAL_FULL");
  for(const act of worldActions){
   if(!record(act)||!good(act.npcId)||!pack.npcProfiles[act.npcId]||
    !phrase(act.action,150)||!phrase(act.outcome,400)||
    !["public","hidden"].includes(act.privacy)||
    (act.locationId!==undefined&&(!good(act.locationId)||!pack.locations[act.locationId])))
    throw Error("LAB_WORLD_ACTION_INVALID");
   next.worldEvents.push({sourceRef:event.sourceRef,time:event.time,npcId:act.npcId,
    action:act.action,outcome:act.outcome,privacy:act.privacy,
    ...(act.locationId?{locationId:act.locationId}:{})});
  }
 }
 const adapt=event.npcAdaptations??[];
 if(!Array.isArray(adapt)||adapt.length>12||
  new Set(adapt.map(a=>a.npcId+"|"+a.axisId)).size!==adapt.length)
  throw Error("LAB_ADAPTATION_BATCH_INVALID");
 for(const change of adapt){
  if(!record(change)||!good(change.npcId)||!pack.npcProfiles[change.npcId]||
     nextMinute===null||!event.knownBy.includes(change.npcId))
   throw Error("LAB_ADAPTATION_ACTOR_UNKNOWN");
  const prior=session.npcs[change.npcId]??{knownFacts:[],memories:[]};
  const observed=next.npcs[change.npcId]??{knownFacts:[],memories:[]};
  const result=evolveLabNpcAdaptation(
   pack.npcProfiles[change.npcId],prior,observed,change,event.sourceRef,nextMinute);
  observed.adaptations={...(observed.adaptations??{}),[change.axisId]:result};
  next.npcs[change.npcId]=observed;
 }
 const localRumors=applyLabAmbientRumorChanges(session,pack,event);
 if(localRumors!==undefined)next.ambientRumors=localRumors;
 const suspicion=applyNpcSuspicionChanges(session,pack,event);
 if(suspicion!==null)
  for(const [npcId,state] of Object.entries(suspicion))
   if(state.suspicion!==undefined){
    const actor=next.npcs[npcId]??{knownFacts:[],memories:[]};
    actor.suspicion=state.suspicion;next.npcs[npcId]=actor;
   }
 if(event.playerSystem!==undefined){
  next.player.jinwoo=applyOrarioPlayerAction(session,event.playerSystem,
    event.sourceRef,event.time,historicProof,backupReceipt);
 }
 if(event.gmPostRef!==undefined){
  const cadence=next.gmPostCadence??{count:0,lastPostRef:"",recentPostRefs:[]};
  if(cadence.recentPostRefs.includes(event.gmPostRef)&&
     cadence.lastPostRef!==event.gmPostRef)
   throw Error("LAB_GM_POST_REF_REUSE_INVALID");
  if(event.gmPostRef!==cadence.lastPostRef)
   next.gmPostCadence={count:cadence.count+1,lastPostRef:event.gmPostRef,
    recentPostRefs:[...cadence.recentPostRefs.slice(-63),event.gmPostRef]};
 }
 next.events.push({sourceRef:event.sourceRef,kind:event.kind,summary:event.summary,
  ...(event.gmPostRef?{gmPostRef:event.gmPostRef}:{}),
  time:event.time,knownBy:[...event.knownBy],
  ...(event.locationId?{locationId:event.locationId}:{})});
 next.gameClock=event.time;
 applyLabMythicChanges(session,next,pack,event);
 validateLabSession(next,pack);
 return next;
}
