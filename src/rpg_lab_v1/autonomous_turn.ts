import {configuredProfileReport,profileReportId,profileAssessment,profileProjectRule,profileRoutine,PROFILE_POLICY_VERSION,PROFILE_REPORT_DELAY} from "./profile_policy.ts";
import type {WorldRegistry} from "./world_registry_archive.ts";
import {memoryOrigin} from "./npc_memory_archive.ts";
import {elapsedLabMs} from "./game_clock.ts";
/** Deterministic offscreen work integrated into the SAME confirmed turn.
 * Configured rules authorize actual offscreen behavior. Unsupported outcomes
 * remain unresolved rather than being invented by the narrator or scheduler.
 */
import type {LabPack} from "./engine.ts";
import type {LabSession,LabMemory} from "./session.ts";
import {narrativeMinute,type LabConfirmedEvent} from "./events.ts";
import {dueLabWorldProjects,allowedLabProjectTransition,isOpenProject,type LabNpcDecisionStance,type LabProjectStatus} from "./living_world.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
const text=(x:unknown,n:number):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
const positive=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>0&&Number(x)<=10080;
export type LabAutonomyRules={
 profilePolicy?:"profile_v1";
 publicRumors?:{delayMinutes:number;maxPerTurn:number};
 reactions?:{id:string;actorId:string;terms:string[];minimum:"notable"|"transformative";
  stance:LabNpcDecisionStance;action:string;outcome:string;delayMinutes:number;
  /** Distinct attributed source events, not number of retellings or fact rows.
   * Each notable origin is 1 point, transformative is 3. */
  cumulative?:{minOrigins:number;minScore:number;project?:{id:string;title:string;stage:string;reviewMinutes:number}}}[];
 reports?:{id:string;speakerId:string;listenerId:string;terms:string[];delayMinutes:number}[];
 projects?:{projectId:string;fromStage:string;toStage:string;status:LabProjectStatus;
  action:string;outcome:string;nextReviewMinutes?:number;blockerReason?:string}[];
 scheduled?:{id:string;actorId:string;minute:number;action:string;outcome:string;
  locationId?:string;privacy:"public"|"hidden"}[];
};
const stances=["accept","refuse","counteroffer","defer","challenge","withdraw","ignore","approach","confront","cooperate","avoid"];
export function validateAutonomyRules(r:LabAutonomyRules,pack:LabPack){
 if(!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).some(k=>!["publicRumors","reactions","projects","scheduled","reports","profilePolicy"].includes(k)))
  throw Error("LAB_AUTONOMY_RULES_INVALID");
 if(r.profilePolicy!==undefined&&r.profilePolicy!==PROFILE_POLICY_VERSION)throw Error("LAB_PROFILE_POLICY_INVALID");
 if(r.publicRumors&&(!positive(r.publicRumors.delayMinutes)||
  !Number.isInteger(r.publicRumors.maxPerTurn)||r.publicRumors.maxPerTurn<1||r.publicRumors.maxPerTurn>4))
  throw Error("LAB_AUTONOMY_RUMOR_RULE_INVALID");
 for(const [key,rows] of [["reactions",r.reactions],["projects",r.projects],["scheduled",r.scheduled],["reports",r.reports]] as const)
  if(rows!==undefined&&(!Array.isArray(rows)||rows.length>128))throw Error("LAB_AUTONOMY_RULE_LIMIT:"+key);
 const ids=new Set<string>();
 for(const x of r.reactions??[]){
  if(!good(x.id)||ids.has(x.id)||!pack.npcProfiles[x.actorId]||!Array.isArray(x.terms)||
    !x.terms.length||x.terms.length>12||!x.terms.every(t=>text(t,80))||
    !["notable","transformative"].includes(x.minimum)||!stances.includes(x.stance)||
    !text(x.action,150)||!text(x.outcome,400)||
    !Number.isInteger(x.delayMinutes)||x.delayMinutes<0||x.delayMinutes>10080||
    (x.cumulative!==undefined&&(!x.cumulative||typeof x.cumulative!=="object"||
     !Number.isInteger(x.cumulative.minOrigins)||x.cumulative.minOrigins<1||x.cumulative.minOrigins>12||
     !Number.isInteger(x.cumulative.minScore)||x.cumulative.minScore<1||x.cumulative.minScore>36||
     x.id.length>60||
     (x.cumulative.project!==undefined&&(!good(x.cumulative.project.id)||!text(x.cumulative.project.title,180)||
      !text(x.cumulative.project.stage,240)||!positive(x.cumulative.project.reviewMinutes))))))
   throw Error("LAB_AUTONOMY_REACTION_RULE_INVALID");
  ids.add(x.id);
 }
 const projectIds=new Set<string>();
 for(const x of r.reactions??[]){
  const p=x.cumulative?.project;
  if(p){
   if(projectIds.has(p.id)||!r.projects?.some(rule=>rule.projectId===p.id&&rule.fromStage===p.stage))
    throw Error("LAB_AUTONOMY_REACTION_PROJECT_UNCONFIGURED");
   projectIds.add(p.id);
  }
 }
 for(const x of r.reports??[]){
  if(!good(x.id)||ids.has(x.id)||x.speakerId===x.listenerId||
   !pack.npcProfiles[x.speakerId]||!pack.npcProfiles[x.listenerId]||!Array.isArray(x.terms)||
   !x.terms.length||x.terms.length>12||!x.terms.every(t=>text(t,80))||!positive(x.delayMinutes))
   throw Error("LAB_AUTONOMY_REPORT_RULE_INVALID");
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
export function planAutonomousTurn(pack:LabPack,session:LabSession,event:LabTurnWithPlan,knownOrigins:ReadonlySet<string>=new Set(),registry?:WorldRegistry,includeRoutine=true,allowRelays=true){
 const rules=pack.autonomyRules;
 const profile=rules?.profilePolicy===PROFILE_POLICY_VERSION;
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
  const rule=rules.projects?.find(x=>x.projectId===due.projectId&&x.fromStage===prior.stage)??
   (profile?profileProjectRule(due.projectId,prior.stage,prior.status):undefined);
  // No unsupported work is manufactured: a profile-managed campaign can
  // record a genuine blocker and schedule review rather than stop its clock.
  const fallback=profile&&!rule&&!pack.requireAutonomyResolution?{projectId:due.projectId,fromStage:prior.stage,toStage:prior.stage,
   status:"blocked" as const,action:"Review blocked work",outcome:"No authorized procedure or independent proof of completion; work remains blocked.",
   nextReviewMinutes:1440,blockerReason:"No configured procedure or independently verified result."}:undefined;
  const work=rule??fallback;
  if(!work||!allowedLabProjectTransition(prior.status,work.status)||world.length>=12||changes.length>=24){
   receipt.unresolvedProjectIds.push(due.projectId);continue;
  }
  const record={...prior,stage:work.toStage,status:work.status,revision:prior.revision+1,
   lastReviewMinute:to,latestEvidenceRef:event.sourceRef};
  delete record.nextReviewMinute;delete record.blockerReason;
  if(isOpenProject(record))record.nextReviewMinute=to+("nextReviewMinutes" in work?work.nextReviewMinutes!:1440);
  if("blockerReason" in work&&work.blockerReason)record.blockerReason=work.blockerReason;
  changes.push({projectId:due.projectId,expectedRevision:prior.revision,record});
  world.push({npcId:prior.ownerNpcId,action:work.action,outcome:work.outcome,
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
 const facts=[...Object.values(registry?.facts??{}),...Object.values(session.worldEvidence??{}),...(event.worldEvidence??[]).map(f=>({...f,sourceRef:event.sourceRef}))];
 const obsolete=new Set(facts.flatMap(f=>f.supersedesFactId?[f.supersedesFactId]:[]));
 for(const rule of rules.reactions??[]){
  const state=session.npcs[rule.actorId];
  const signals=new Map<string,{factId:string;memory:Pick<LabMemory,"sourceRef"|"learnedAt"|"confidence">;score:number}>();
  for(const fact of facts){
   if(obsolete.has(fact.factId))continue;
   if(fact.significance==="routine"||(rule.minimum==="transformative"&&fact.significance!=="transformative"))continue;
   if(!rule.terms.some(t=>(fact.statement+" "+fact.scope).toLowerCase().includes(t.toLowerCase())))continue;
   const witness=fact.sourceRef===event.sourceRef&&fact.observedBy.includes(rule.actorId)&&event.knownBy.includes(rule.actorId)?
    (event.observations??[]).find(o=>o.npcId===rule.actorId&&["seen","heard","experienced"].includes(o.channel)):undefined;
   const memory=[...(state?.memories??[]),...(registry?.memories?.[rule.actorId]??[])].find(m=>memoryOrigin(m)===fact.sourceRef&&m.knownBy.includes(rule.actorId)&&rule.terms.some(t=>(m.perceivedFact??m.summary).toLowerCase().includes(t.toLowerCase())))??
    (witness?{sourceRef:event.sourceRef,learnedAt:witness.learnedAt,confidence:witness.confidence,perceivedFact:witness.perceivedFact,summary:witness.perceivedFact}:undefined);
   if(!memory||memory.confidence==="disproved"||memory.confidence==="doubted"||
     !rule.terms.some(t=>(memory.perceivedFact??memory.summary).toLowerCase().includes(t.toLowerCase())))continue;
   const learned=elapsedLabMs(memory.learnedAt,event.time);
   if(learned===null||learned<rule.delayMinutes*60000)continue;
   if(rule.cumulative){
    // Ledger significance does not imply the NPC knows it. Only established
    // observations count toward escalation; relays remain attributed reports.
    if(fact.level!=="established"||!["observed","measured"].includes(fact.kind))continue;
    const origin=fact.sourceRef,score=fact.significance==="transformative"?3:1;
    const prior=signals.get(origin);
    if(!prior||prior.score<score)signals.set(origin,{factId:fact.factId,memory,score});
    continue;
   }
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
  if(rule.cumulative){
   const c=rule.cumulative,subjectId="reaction."+rule.id+".cumulative";
   const strongest=[...signals.entries()].sort((a,b)=>b[1].score-a[1].score||a[0].localeCompare(b[0])).slice(0,12);
   const score=strongest.reduce((n,[,v])=>n+v.score,0);
   if(strongest.length<c.minOrigins||score<c.minScore||
     state?.decisions?.[subjectId]||state?.autonomyHistory?.includes(subjectId)||
     decisions.some(x=>x.npcId===rule.actorId&&x.subjectId===subjectId))continue;
   if(world.length>=12||decisions.length>=24||!decisionRoom(rule.actorId)||
      (c.project&&(changes.length>=24||session.worldProjects?.[c.project.id]||registry?.projects[c.project.id]||changes.some(x=>x.projectId===c.project!.id)))){receipt.deferred++;continue;}
   world.push({npcId:rule.actorId,action:rule.action,outcome:rule.outcome,privacy:"hidden"});
   decisions.push({npcId:rule.actorId,subjectId,stance:rule.stance,
    reason:"Cumulative response to distinct personally known evidence.",
    evidenceRefs:[...new Set(strongest.map(([,v])=>v.memory.sourceRef))],privacy:"private"});
   if(c.project)changes.push({projectId:c.project.id,expectedRevision:0,record:{
    ownerNpcId:rule.actorId,originRef:event.sourceRef,title:c.project.title,stage:c.project.stage,status:"accepted",privacy:"hidden",
    startedMinute:to,lastReviewMinute:to,nextReviewMinute:to+c.project.reviewMinutes,revision:1,latestEvidenceRef:event.sourceRef}});
   receipt.reactionIds.push(rule.id+".cumulative");
  }
 }
 if(profile){
  // A personally known goal-related anomaly can produce a new assessment.
  // Stable per-actor decision records prevent reusing previously assessed sources.
  for(const npcId of Object.keys(pack.npcProfiles).sort()){
   if(world.length>=12||decisions.length>=24||changes.length>=24)break;
   if(Object.values(session.worldProjects??{}).some(p=>p.ownerNpcId===npcId&&p.stage.startsWith("policy.")&&isOpenProject(p)))continue;
   const state=session.npcs[npcId];
   const plan=profileAssessment(pack,session,npcId,facts,[...(state?.memories??[]),...(registry?.memories?.[npcId]??[])],to);
   if(!plan||session.worldProjects?.[plan.id]||registry?.projects[plan.id]||changes.some(c=>c.projectId===plan.id)||
    decisions.some(c=>c.npcId===npcId&&c.subjectId==="policy.assess")||
    (!state?.decisions?.["policy.assess"]&&!decisionRoom(npcId)))continue;
   world.push({npcId,action:plan.action,outcome:plan.outcome,privacy:"hidden"});
   decisions.push({npcId,subjectId:"policy.assess",stance:plan.stance,reason:"Profile policy: goal-relevant independent sources.",evidenceRefs:plan.evidenceRefs,privacy:"private"});
   changes.push({projectId:plan.id,expectedRevision:0,record:{ownerNpcId:npcId,originRef:event.sourceRef,title:plan.title,
    stage:"policy.opened",status:"accepted",privacy:"hidden",startedMinute:to,lastReviewMinute:to,nextReviewMinute:to+plan.reviewMinutes,revision:1,latestEvidenceRef:event.sourceRef}});
   receipt.reactionIds.push(plan.id);
  }
  if(includeRoutine)for(const npcId of Object.keys(pack.npcProfiles).sort()){
   if(world.length>=12||decisions.length>=24){receipt.deferred++;break;}
   const prior=session.npcs[npcId]?.decisions?.["policy.routine"];
   if(decisions.some(c=>c.npcId===npcId&&c.subjectId==="policy.routine")||(!prior&&!decisionRoom(npcId)))continue;
   const routine=profileRoutine(pack,session,npcId,to);
   if(!routine)continue;
   world.push({npcId,action:"Review ongoing objective",outcome:("Scheduled priority review ("+routine.count+" interval(s)): "+routine.goal).slice(0,400),privacy:"hidden"});
   decisions.push({npcId,subjectId:"policy.routine",stance:"accept",reason:"Profile policy: recurring review of established objective.",evidenceRefs:[event.sourceRef],privacy:"private"});
   receipt.scheduledIds.push("policy.routine."+npcId);
  }
 }
 // Public news: one hop, same confirmed location, elapsed delay, no
 // private leaks; use actual relay and observation validators.
 // Explicit channels (mail, dispatch, institutional reporting) can reach
 // distant actors after their own latency. They do not grant world knowledge.
 const configured=rules.reports??[];
 const implicit=profile?Object.keys(session.npcs).sort().filter(id=>session.npcs[id].memories.some(m=>m.privacy==="public"&&["important","life_defining"].includes(m.salience??"")&&
   (elapsedLabMs(m.learnedAt,event.time)??-1)>=PROFILE_REPORT_DELAY*60000)).flatMap(speakerId=>Object.keys(session.npcs).sort().flatMap(listenerId=>{
  const id=profileReportId(speakerId,listenerId);
  return configuredProfileReport(pack,speakerId,listenerId,id)?[{id,speakerId,listenerId,terms:[] as string[],delayMinutes:PROFILE_REPORT_DELAY}]:[];
 })):[];
 if(allowRelays&&elapsed>0)for(const route of [...configured,...implicit]){
  if(receipt.relays.length>=4||observations.length>=32||interactions.length>=12||relays.length>=12)break;
  const speaker=session.npcs[route.speakerId],listener=session.npcs[route.listenerId];
  if(!speaker||!listener||observations.some(x=>x.npcId===route.listenerId)||
   event.npcPositions?.some(x=>x.npcId===route.speakerId||x.npcId===route.listenerId))continue;
  const source=speaker.memories.find(m=>m.privacy==="public"&&["important","life_defining"].includes(m.salience??"")&&
   !["disproved","doubted"].includes(m.confidence??"")&&
   (!route.terms.length||route.terms.some(t=>(m.perceivedFact??m.summary).toLowerCase().includes(t.toLowerCase())))&&
   (elapsedLabMs(m.learnedAt,event.time)??-1)>=route.delayMinutes*60000&&
   !knownOrigins.has(route.listenerId+"|"+memoryOrigin(m))&&
   !listener.memories.some(o=>memoryOrigin(o)===memoryOrigin(m)));
  if(!source)continue;
  const relay={speakerNpcId:route.speakerId,listenerNpcId:route.listenerId,sourceMemoryRef:source.sourceRef,routeId:route.id};
  relays.push(relay);receipt.relays.push(relay);
  interactions.push({initiatorNpcId:route.speakerId,recipientNpcId:route.listenerId,action:"Delivered authorized report",
   outcome:"The recipient received the attributed report; its claims remain unverified.",salience:"important",privacy:"small_group"});
  observations.push({npcId:route.listenerId,channel:"report",perceivedFact:(source.perceivedFact??source.summary).slice(0,600),
   learnedAt:event.time,sourceActor:route.speakerId,relayedSourceRef:source.sourceRef,confidence:"uncertain",
   salience:"important",privacy:"public",...(listener.locationId?{locationId:listener.locationId}:{})});
 }
 if(allowRelays&&(rules.publicRumors||profile)&&elapsed>0){
  const cfg=rules.publicRumors??{delayMinutes:15,maxPerTurn:4};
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
 receipt.reviewedActors=[...new Set([...(profile?Object.keys(pack.npcProfiles):[]),...(rules.scheduled??[]).map(r=>r.actorId),
  ...(rules.reactions??[]).map(r=>r.actorId),...(rules.reports??[]).flatMap(r=>[r.speakerId,r.listenerId]),...receipt.projectIds.map(id=>session.worldProjects![id].ownerNpcId)])].sort();
 return {event:combined,receipt,active:true};
}
