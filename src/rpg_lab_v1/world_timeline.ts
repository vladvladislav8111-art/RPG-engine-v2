/** A chronological, in-memory world transaction. The player supplies one
 * confirmed end-of-interval event. Internal ticks are server-generated and
 * published in the SAME session CAS with their exact source references. */
import type {LabStorage} from "./lab_storage.ts";
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
import {applyConfirmedLabEvent,narrativeMinute} from "./events.ts";
import {parseLabClock,labClockAt} from "./game_clock.ts";
import {planLabEventArchive} from "./event_archive.ts";
import {planNpcMemoryWindow,eventMemoryRefs,recallOwnedMemoryRefs,knownArchivedOrigin,memoryOrigin,readArchivedNpcMemories} from "./npc_memory_archive.ts";
import {emptyWorldRegistry,mergeWorldRegistry,planWorldRegistryWindow,readWorldRegistry,type WorldRegistry} from "./world_registry_archive.ts";
import {planAutonomousTurn} from "./autonomous_turn.ts";
import {PROFILE_POLICY_VERSION,PROFILE_REPORT_DELAY} from "./profile_policy.ts";
import {dueLabWorldProjects} from "./living_world.ts";
type Receipt=ReturnType<typeof planAutonomousTurn>["receipt"];
type MemoryPlan=ReturnType<typeof planNpcMemoryWindow>;
type EventBlock=NonNullable<ReturnType<typeof planLabEventArchive>["archive"]>;
type WorldRows=NonNullable<LabSession["worldEvents"]>;
type Tick={event:LabTurnWithPlan;receipt:Receipt};
const ROOT="rpg-lab-v1",MAX_STEPS=512;
export class WorldTurnWorkspace{
 working:LabSession;
 registry:WorldRegistry=emptyWorldRegistry();
 rotated:WorldRegistry=emptyWorldRegistry();
 memoryRows:MemoryPlan["rows"]=[];
 decisionRows:MemoryPlan["decisions"]=[];
 worldRows:WorldRows=[];
 eventBlocks:EventBlock[]=[];
 ticks:Tick[]=[];
 knownOrigins=new Set<string>();
 constructor(private db:LabStorage,private pack:LabPack,private initial:LabSession,private revision:number){
  this.working=structuredClone(initial);
 }
 async initialize(event:LabTurnWithPlan,autonomous:boolean){
  if(this.db.backend==="google-docs"){
   this.registry=await readWorldRegistry(this.db,this.working);
   const p=this.pack.autonomyRules;
   // Register the world roster without inventing whereabouts or knowledge.
   // An unseen faction member can receive an attributed remote report.
   if(autonomous&&p?.profilePolicy===PROFILE_POLICY_VERSION)
    for(const id of Object.keys(this.pack.npcProfiles))this.working.npcs[id]??={knownFacts:[],memories:[]};
   if(autonomous&&(Object.keys(this.registry.facts).length>0)){
    const actors=[...new Set([...(p?.reactions??[]).map(r=>r.actorId),
     ...(p?.profilePolicy?Object.keys(this.working.npcs):[])])];
    if(actors.length)this.registry.memories=await readArchivedNpcMemories(this.db,this.working,actors);
   }
   if(autonomous&&p?.profilePolicy===PROFILE_POLICY_VERSION&&this.working.profilePolicyEpochMinute===undefined)
    this.working.profilePolicyEpochMinute=narrativeMinute(this.initial.gameClock)??undefined;
  }
  await this.compact(event);
 }
 async compact(event?:LabTurnWithPlan){
  if(this.db.backend==="google-docs"){
   const reg=planWorldRegistryWindow(this.working);
   this.working=reg.working;this.registry=mergeWorldRegistry(this.registry,reg.rotated);
   this.rotated=mergeWorldRegistry(this.rotated,reg.rotated);
   const w=this.working.worldEvents??[];
   if(w.length>=220){this.worldRows.push(...w.slice(0,128));this.working.worldEvents=w.slice(128);}
   const plan=planNpcMemoryWindow(this.working,event?eventMemoryRefs(event):[]);
   this.working=plan.working;
   for(const r of plan.rows){
    this.knownOrigins.add(r.npcId+"|"+memoryOrigin(r.memory));
    if(!this.memoryRows.some(old=>old.npcId===r.npcId&&old.memory.sourceRef===r.memory.sourceRef))this.memoryRows.push(r);
    const mem=(this.registry.memories??={})[r.npcId]??=[];
    if(!mem.some(m=>m.sourceRef===r.memory.sourceRef))mem.push(r.memory);
    this.registry.memories![r.npcId]=mem;
   }
   for(const d of plan.decisions)if(!this.decisionRows.some(old=>old.npcId===d.npcId&&old.decision.subjectId===d.decision.subjectId))this.decisionRows.push(d);
   if(event)await recallOwnedMemoryRefs(this.db,this.working,this.pack,eventMemoryRefs(event));
  }
  const plan=planLabEventArchive(this.working);this.working=plan.working;
  if(plan.archive)this.eventBlocks.push(plan.archive);
 }
 async plan(event:LabTurnWithPlan,includeRoutine=true){
  let auto=planAutonomousTurn(this.pack,this.working,event,this.knownOrigins,this.registry,includeRoutine);
  for(let i=0;auto.receipt.relays.length;i++){
   let duplicate=false;
   for(const r of auto.receipt.relays){
    const mem=this.working.npcs[r.speakerNpcId].memories.find(m=>m.sourceRef===r.sourceMemoryRef)!;
    const origin=memoryOrigin(mem);
    if(await knownArchivedOrigin(this.db,this.working,r.listenerNpcId,origin)){
     this.knownOrigins.add(r.listenerNpcId+"|"+origin);duplicate=true;
    }
   }
   if(!duplicate)break;
   if(i>=15){auto=planAutonomousTurn(this.pack,this.working,event,this.knownOrigins,this.registry,includeRoutine,false);auto.receipt.deferred++;break;}
   auto=planAutonomousTurn(this.pack,this.working,event,this.knownOrigins,this.registry,includeRoutine);
  }
  // An autonomous decision may cite a dormant recollection. Recover only the
  // exact owner's refs, never silently make the whole archive shared knowledge.
  const refs=eventMemoryRefs(auto.event);
  for(const r of refs){
   const npc=this.working.npcs[r.npcId],m=this.registry.memories?.[r.npcId]?.find(m=>m.sourceRef===r.sourceRef);
   if(npc&&m&&!npc.memories.some(o=>o.sourceRef===m.sourceRef)){
    if(npc.memories.length>=500||npc.knownFacts.length>=500)throw Error("LAB_MEMORY_RECALL_WINDOW_FULL");
    npc.memories.push(m);if(!npc.knownFacts.includes(m.sourceRef))npc.knownFacts.push(m.sourceRef);
   }
  }
  await recallOwnedMemoryRefs(this.db,this.working,this.pack,refs);
  return auto;
 }
 /** Candidate boundaries are actual deadlines or information maturation
  * times, not one tick per minute. This is safe even for multi-day jumps. */
 private boundaries(cursor:number,end:number):number[]{
  const s=this.working,r=this.pack.autonomyRules;
  if(!r)return [];
  const out=new Set<number>(),add=(ms:number)=>{if(ms>cursor&&ms<=end)out.add(ms);};
  for(const p of Object.values(s.worldProjects??{}))if(p.nextReviewMinute!==undefined)add(p.nextReviewMinute*60000);
  for(const rule of r.scheduled??[])add(rule.minute*60000);
  const delays=new Set<number>([...(r.reactions??[]).map(x=>x.delayMinutes),...(r.reports??[]).map(x=>x.delayMinutes),
   ...(r.publicRumors?[r.publicRumors.delayMinutes]:[]),...(r.profilePolicy?[1,PROFILE_REPORT_DELAY]:[])]);
  for(const npc of Object.values(s.npcs))for(const m of npc.memories){
   const clock=parseLabClock(m.learnedAt);if(!clock)continue;
   for(const delay of delays)add(clock.ms+delay*60000);
  }
  return [...out].sort((a,b)=>a-b);
 }
 async catchUp(event:LabTurnWithPlan){
  const from=parseLabClock(this.initial.gameClock),end=parseLabClock(event.time);
  if(!from||!end||end.ms-from.ms<=60000||!this.pack.autonomyRules||event.worldProjectChanges?.length)return;
  // Validate compatibility before any subevents; the regular player reducer
  // checks exact clock regression and all player resource/time semantics.
  if(from.domain!==end.domain||from.year!==end.year)throw Error("LAB_CLOCK_CALENDAR_BOUNDARY_UNCONFIGURED");
  let cursor=from.ms,tryImmediate=true;
  for(let i=0;i<MAX_STEPS;i++){
   const boundary=this.boundaries(cursor,end.ms)[0];
   // Overdue work and a full batch can run at the next exact millisecond;
   // the final time is also visited to drain all due work/recurring policies.
   const at=tryImmediate?Math.min(end.ms,cursor+1):boundary??end.ms;
   const sourceRef="lab_auto_"+this.revision+"_"+(this.ticks.length+1);
   const tick:LabTurnWithPlan={sourceRef,time:labClockAt(event.time,at),kind:"world_tick",
    summary:"Autonomous world update.",gmConfirmed:true,knownBy:[]};
   const auto=await this.plan(tick,at===end.ms);
   const didWork=!!(auto.event.worldActions?.length||auto.event.npcInteractions?.length||auto.event.worldProjectChanges?.length||auto.event.npcDecisionChanges?.length);
   if(didWork){
    this.working=applyConfirmedLabEvent(this.working,this.pack,auto.event,undefined,undefined,this.registry,true);
    this.ticks.push({event:auto.event,receipt:auto.receipt});
    await this.compact();
   }
   tryImmediate=didWork;
   cursor=at;
   if(at===end.ms&&!didWork){
    const overdue=dueLabWorldProjects(this.working.worldProjects,narrativeMinute(event.time)!);
    if(overdue.length)throw Error("LAB_AUTONOMY_PROJECT_NEEDS_RESOLUTION:"+overdue.map(x=>x.projectId).join(","));
    return;
   }
   if(at===end.ms&&didWork)continue; // same timestamp, next bounded batch
  }
  throw Error("LAB_AUTONOMY_TIME_JUMP_BUDGET_EXCEEDED");
 }
 /** Player actions still see the full original interval. World substeps
  * don't consume it or regenerate/spend player resources a second time. */
 playerBefore():LabSession{return {...this.working,gameClock:this.initial.gameClock};}
 async persistTicks(tx:import("./lab_storage.ts").LabAtomic){
  for(const tick of this.ticks){
   const key=[ROOT,"event_refs",this.initial.projectId,this.initial.sessionId,tick.event.sourceRef];
   const old=await this.db.get(key);
   if(old.value!==null)throw Error("LAB_AUTONOMY_INTERNAL_REF_COLLISION");
   tx.check(old).set(key,{revision:this.revision+1,event:tick.event,autonomous:tick.receipt,internalWorldTick:true});
  }
 }
}
