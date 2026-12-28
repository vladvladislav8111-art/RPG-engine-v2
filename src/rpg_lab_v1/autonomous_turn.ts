import {memoryOrigin} from "./npc_memory_archive.ts";
import {elapsedLabMs} from "./game_clock.ts";
/** Deterministic offscreen work integrated into the SAME confirmed turn.
 * Configured rules authorize actual offscreen behavior. Unsupported outcomes
 * remain unresolved rather than being invented by the narrator or scheduler.
 */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import {narrativeMinute,type LabConfirmedEvent} from "./events.ts";
import {dueLabWorldProjects,allowedLabProjectTransition,isOpenProject,type LabNpcDecisionStance,type LabProjectStatus} from "./living_world.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
const text=(x:unknown,n:number):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
const positive=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>0&&Number(x)<=10080;
export type LabAutonomyRules={
 publicRumors?:{delayMinutes:number;maxPerTurn:number};
 reactions?:{id:string;actorId:string;terms:string[];minimum:"notable"|"transformative";
  stance:LabNpcDecisionStance;action:string;outcome:string;delayMinutes:number}[];
 projects?:{projectId:string;fromStage:string;toStage:string;status:LabProjectStatus;
  action:string;outcome:string;nextReviewMinutes?:number;blockerReason?:string}[];
 scheduled?:{id:string;actorId:string;minute:number;action:string;outcome:string;
  locationId?:string;privacy:"public"|"hidden"}[];
};
const stances=["accept","refuse","counteroffer","defer","challenge","withdraw","ignore","approach","confront","cooperate","avoid"];
export function validateAutonomyRules(r:LabAutonomyRules,pack:LabPack){
 if(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).some(k=>!["publicRumors","reactions","projects","scheduled"].includes(k)))
  throw Error("LAB_AUTONOMY_RULES_INVALID");
 if(r.publicRumors&&(!positive(r.publicRumors.delayMinutes)||
  !Number.isInteger(r.publicRumors.maxPerTurn)||r.publicRumors.maxPerTurn<1||r.publicRumors.maxPerTurn>4))
  throw Error("LAB_AUTONOMY_RUMOR_RULE_INVALID");
 for(const [key,rows] of [["reactions",r.reactions],["projects",r.projects],["scheduled",r.scheduled]] as const)
  if(rows!==undefined&&(!Array.isArray(rows)||rows.length>128))throw Error("LAB_AUTONOMY_RULE_LIMIT:"+key);
 const ids=new Set<string>();
 for(const x of r.reactions??[]){
  if(!good(x.id)||ids.has(x.id)||!pack.npcProfiles[x.actorId]||!Array.isArray(x.terms)||
    !x.terms.length||x.terms.length>12||!x.terms.every(t=>text(t,80))||
    !["notable","transformative"].includes(x.minimum)||!stances.includes(x.stance)||
    !text(x.action,150)||!text(x.outcome,400)||
    !Number.isInteger(x.delayMinutes)||x.delayMinutes<0||x.delayMinutes>10080)
   throw Error("LAB_AUTONOMY_REACTION_RULE_INVALID");
  ids.add(x.id);
 }
 for(const x of r.scheduled??[]){
  if(!good(x.id)||ids.has(x.id)||!pack.npcProfiles[x.actorId]||!Number.isSafeInteger(x.minute)||x.minute<0||x.minute>1e9||
    !text(x.action,150)||!text(x.outcome,400)||!["public","hidden"].includes(x.privacy)||
    (x.locationId!==undefined&&!pack.locations[x.locationId]))throw Error("LAB_AUTONOMY_SCHEDULE_RULE_INVALID");
  ids.add(x.id);
 }
 for(const x of r.projects??[]){
  const id=x.projectId+"|"+x.fromStage;
  if(!good(x.projectId)||ids.has(id)||!text(x.fromStage,240)||!text(x.toStage,240)||
   !text(x.action,150)||!text(x.outcome,400)||
   !["active","blocked","completed","cancelled","rejected"].includes(x.status)||
   (["active","blocked"].includes(x.status)?!positive(x.nextReviewMinutes):x.nextReviewMinutes!==undefined)||
   (x.status==="blocked"?!text(x.blockerReason,300):x.blockerReason!==undefined))
   throw Error("LAB_AUTONOMY_PROJECT_RULE_INVALID");
  ids.add(id);
 }
 return r;
}
type AutoReceipt={projectIds:string[];reactionIds:string[];scheduledIds:string[];
 relays:{speakerNpcId:string;listenerNpcId:string;sourceMemoryRef:string}[];
 unresolvedProjectIds:string[];deferred:number;reviewedActors:string[]};
export function planAutonomousTurn(pack:LabPack,session:LabSession,event:LabTurnWithPlan,knownOrigins:ReadonlySet<string>=new Set()){
 const rules=pack.autonomyRules;
 const empty:AutoReceipt={projectIds:[],reactionIds:[],scheduledIds:[],relays:[],unresolvedProjectIds:[],deferred:0,reviewedActors:[]};
 if(!rules)return {event,receipt:empty,active:false};
 validateAutonomyRules(rules,pack);
 const from=narrativeMinute(session.gameClock),to=narrativeMinute(event.time),elapsed=elapsedLabMs(session.gameClock,event.time);
 if(from===null||to===null||elapsed===null||elapsed<0)throw Error("LAB_AUTONOMY_CLOCK_INVALID");
 const combined=structuredClone(event);
 const receipt=empty;
 const world=combined.worldActions??=[];
 const changes=combined.worldProjectChanges??=[];
 const decisions=combined.npcDecisionChanges??=[];
 const observations=combined.observations??=[];
 const decisionRoom=(npcId:string)=>new Set([...Object.keys(session.npcs[npcId]?.decisions??{}),
  ...decisions.filter(d=>d.npcId===npcId).map(d=>d.subjectId)]).size<32;
 const interactions=combined.npcInteractions??=[];
 const relays=combined.rumorRelays??=[];
 // A configured stage is an authorized state transition, not a fictional
 // successful experiment inferred merely from elapsed time.
 for(const due of dueLabWorldProjects(session.worldProjects,to)){
  if(changes.some(x=>x.projectId===due.projectId))continue;
  const prior=session.worldProjects![due.projectId];
  const rule=rules.projects?.find(x=>x.projectId===due.projectId&&x.fromStage===prior.stage);
  if(!rule||!allowedLabProjectTransition(prior.status,rule.status)||world.length>=12||changes.length>=24){
   receipt.unresolvedProjectIds.push(due.projectId);continue;
  }
  const record={...prior,stage:rule.toStage,status:rule.status,revision:prior.revision+1,
   lastReviewMinute:to,latestEvidenceRef:event.sourceRef};
  delete record.nextReviewMinute;delete record.blockerReason;
  if(isOpenProject(record))record.nextReviewMinute=to+rule.nextReviewMinutes!;
  if(rule.blockerReason)record.blockerReason=rule.blockerReason;
  changes.push({projectId:due.projectId,expectedRevision:prior.revision,record});
  world.push({npcId:prior.ownerNpcId,action:rule.action,outcome:rule.outcome,
   privacy:prior.privacy,...(prior.locationId?{locationId:prior.locationId}:{})});
  receipt.projectIds.push(due.projectId);
 }
 // Scheduled actions are one-shot and persisted in a source-addressed
 // decision receipt. A missed budget remains eligible next turn.
 for(const rule of rules.scheduled??[]){
  const subjectId="schedule."+rule.id;
  if(rule.minute>to||session.npcs[rule.actorId]?.decisions?.[subjectId]||session.npcs[rule.actorId]?.autonomyHistory?.includes(subjectId)||
    decisions.some(x=>x.npcId===rule.actorId&&x.subjectId===subjectId))continue;
  if((rule.locationId&&session.npcs[rule.actorId]?.locationId!==rule.locationId)||subjectId.length>80||world.length>=12||decisions.length>=24||!decisionRoom(rule.actorId)){receipt.deferred++;continue;}
  world.push({npcId:rule.actorId,action:rule.action,outcome:rule.outcome,privacy:rule.privacy,
   ...(rule.locationId?{locationId:rule.locationId}:{})});
  decisions.push({npcId:rule.actorId,subjectId,stance:"accept",reason:"Scheduled action resolved by world rule.",
   evidenceRefs:[event.sourceRef],privacy:rule.privacy==="hidden"?"private":"public"});
  receipt.scheduledIds.push(rule.id);
 }
 // Factions act on personally known, non-superseded evidence. A direct
 // witnessed observation in this turn can trigger a zero-delay rule now.
 // The ordinary reducer still validates both the observation and evidence.
 const facts=[...Object.values(session.worldEvidence??{}),...(event.worldEvidence??[]).map(f=>({...f,sourceRef:event.sourceRef}))];
 const obsolete=new Set(facts.flatMap(f=>f.supersedesFactId?[f.supersedesFactId]:[]));
 for(const rule of rules.reactions??[]){
  const state=session.npcs[rule.actorId];
  for(const fact of facts){
   if(obsolete.has(fact.factId))continue;
   if(fact.significance==="routine"||(rule.minimum==="transformative"&&fact.significance!=="transformative"))continue;
   if(!rule.terms.some(t=>(fact.statement+" "+fact.scope).toLowerCase().includes(t.toLowerCase())))continue;
   const witness=fact.sourceRef===event.sourceRef&&fact.observedBy.includes(rule.actorId)&&event.knownBy.includes(rule.actorId)?
    (event.observations??[]).find(o=>o.npcId===rule.actorId&&["seen","heard","experienced"].includes(o.channel)):undefined;
   const memory=state?.memories.find(m=>m.sourceRef===fact.sourceRef||m.relayedSourceRef===fact.sourceRef||m.originSourceRef===fact.sourceRef)??
    (witness?{sourceRef:event.sourceRef,learnedAt:witness.learnedAt,confidence:witness.confidence,perceivedFact:witness.perceivedFact,summary:witness.perceivedFact}:undefined);
   if(!memory||memory.confidence==="disproved"||memory.confidence==="doubted"||
     !rule.terms.some(t=>(memory.perceivedFact??memory.summary).toLowerCase().includes(t.toLowerCase())))continue;
   const learned=elapsedLabMs(memory.learnedAt,event.time);
   if(learned===null||learned<rule.delayMinutes*60000)continue;
   const subjectId=("reaction."+rule.id+"."+fact.factId).slice(0,80);
   // Refuse ambiguous truncation rather than alias two different discoveries.
   if(subjectId!=="reaction."+rule.id+"."+fact.factId){receipt.deferred++;continue;}
   if(state?.decisions?.[subjectId]||state?.autonomyHistory?.includes(subjectId)||decisions.some(x=>x.npcId===rule.actorId&&x.subjectId===subjectId))continue;
   if(world.length>=12||decisions.length>=24||!decisionRoom(rule.actorId)){receipt.deferred++;continue;}
   world.push({npcId:rule.actorId,action:rule.action,outcome:rule.outcome,privacy:"hidden"});
   decisions.push({npcId:rule.actorId,subjectId,stance:rule.stance,
    reason:"Source-linked response to personally known evidence.",evidenceRefs:[memory.sourceRef],privacy:"private"});
   receipt.reactionIds.push(rule.id+"."+fact.factId);break;
  }
 }
 // Public news: one hop, same confirmed location, elapsed delay, no
 // private leaks; use actual relay and observation validators.
 if(rules.publicRumors&&elapsed>0){
  const cfg=rules.publicRumors;
  for(const [speakerId,speaker] of Object.entries(session.npcs)){
   if(receipt.relays.length>=cfg.maxPerTurn)break;
   if(!speaker.locationId||event.npcPositions?.some(x=>x.npcId===speakerId))continue;
   for(const [listenerId,listener] of Object.entries(session.npcs)){
    if(receipt.relays.length>=cfg.maxPerTurn)break;
    if(speakerId===listenerId||listener.locationId!==speaker.locationId||event.npcPositions?.some(x=>x.npcId===listenerId)||
      observations.some(x=>x.npcId===listenerId)||receipt.relays.some(x=>x.listenerNpcId===listenerId)||
      interactions.length>=12||observations.length>=32||relays.length>=12)continue;
    const source=speaker.memories.find(m=>m.privacy==="public"&&["important","life_defining"].includes(m.salience??"")&&
     m.confidence!=="disproved"&&m.confidence!=="doubted"&&
     (elapsedLabMs(m.learnedAt,event.time)??-1)>=cfg.delayMinutes*60000&&
     !knownOrigins.has(listenerId+"|"+memoryOrigin(m))&&
     !listener.memories.some(o=>o.sourceRef===m.sourceRef||o.relayedSourceRef===m.sourceRef||(m.originSourceRef!==undefined&&o.originSourceRef===m.originSourceRef)||
       (o.perceivedFact??o.summary)===(m.perceivedFact??m.summary)));
    if(!source)continue;
    const relay={speakerNpcId:speakerId,listenerNpcId:listenerId,sourceMemoryRef:source.sourceRef};
    relays.push(relay);receipt.relays.push(relay);
    interactions.push({initiatorNpcId:speakerId,recipientNpcId:listenerId,
     action:"Shared public information",outcome:"The recipient heard an attributed report, not a firsthand observation.",
     salience:"important",privacy:"small_group",locationId:speaker.locationId});
    observations.push({npcId:listenerId,channel:"report",perceivedFact:(source.perceivedFact??source.summary).slice(0,600),
     learnedAt:event.time,sourceActor:speakerId,relayedSourceRef:source.sourceRef,
     confidence:"uncertain",salience:"important",privacy:"public",locationId:speaker.locationId});
   }
  }
 }
 if(world.length)combined.worldActions=world;
 if(changes.length)combined.worldProjectChanges=changes;
 if(decisions.length)combined.npcDecisionChanges=decisions;
 if(interactions.length)combined.npcInteractions=interactions;
 if(observations.length)combined.observations=observations;
 if(relays.length)combined.rumorRelays=relays;
 // Every actor is evaluated against configured schedules/rules, irrespective
 // of the protagonist's current scene. Undefined rules never imply an act.
 receipt.reviewedActors=[...new Set([...(rules.scheduled??[]).map(r=>r.actorId),
  ...(rules.reactions??[]).map(r=>r.actorId),...receipt.projectIds.map(id=>session.worldProjects![id].ownerNpcId)])].sort();
 return {event:combined,receipt,active:true};
}
