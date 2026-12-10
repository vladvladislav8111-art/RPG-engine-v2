/** RETE MYTHORUM: GM-only, source-bound narrative ledger. No worker, no
 * automatic beliefs, canon changes, rewards or player-visible knowledge. */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import type {LabConfirmedEvent} from "./events.ts";

export const MYTHIC_INTERVALS=[5,10,20,25,50] as const;
export type MythicInterval=typeof MYTHIC_INTERVALS[number];
export type MythicKind="hypothesis"|"thread"|"artifact"|"conflict"|"rumor";
export type MythicStatus="seed"|"active"|"conditional"|"paused"|"disputed"|"closed"|"refuted";
export type MythicInput={
 kind:MythicKind; ownerNpcId:string; statement:string; status:MythicStatus;
 evidenceRefs:string[]; links?:string[]; participants?:string[];
 motive?:string; alternatives?:string; counterEvidence?:string;
 confidence?:"low"|"medium"|"high"; prediction?:string;
 nextStep?:string; nextReviewMinute?:number; actualLoss?:string;
 perceivedLoss?:string; artifactVersion?:string; hidden?:boolean;
};
export type MythicRecord=MythicInput&{
 id:string;revision:number;lastRef:string;updatedAt:string;rootRefs:string[];evidenceRoots:Record<string,string>;
 history:{revision:number;statement:string;status:MythicStatus;lastRef:string}[];
};
export type LabMythicState={
 records:Record<string,MythicRecord>;
 reviews:Partial<Record<MythicInterval,{throughPost:number;sourceRef:string;summary:string}>>;
};
export type LabMythicChange={id:string;expectedRevision:number;record:MythicInput};
export type LabMythicReview={intervals:MythicInterval[];summary:string};
const kinds=["hypothesis","thread","artifact","conflict","rumor"];
const statuses=["seed","active","conditional","paused","disputed","closed","refuted"];
const good=(v:unknown):v is string=>typeof v==="string"&&
 /^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/.test(v)&&
 !["constructor","prototype","__proto__"].includes(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const txt=(v:unknown,max=600):v is string=>typeof v==="string"&&v.trim().length>0&&v.length<=max;
const ids=(v:unknown,max=16):v is string[]=>Array.isArray(v)&&v.length<=max&&v.every(good)&&new Set(v).size===v.length;
const int=(v:unknown,min=0,max=100000000):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const own=(v:object,k:string)=>Object.prototype.hasOwnProperty.call(v,k);
const npc=(pack:LabPack,id:string)=>good(id)&&own(pack.npcProfiles,id);
const inputKeys=["kind","ownerNpcId","statement","status","evidenceRefs","links","participants","motive","alternatives","counterEvidence","confidence","prediction","nextStep","nextReviewMinute","actualLoss","perceivedLoss","artifactVersion","hidden"];
function validateInput(x:MythicInput,pack:LabPack){
 if(!obj(x)||!kinds.includes(x.kind)||!npc(pack,x.ownerNpcId)||!txt(x.statement)||
 !statuses.includes(x.status)||!ids(x.evidenceRefs)||!x.evidenceRefs.length||
 (x.links!==undefined&&!ids(x.links))||
 (x.participants!==undefined&&(!ids(x.participants)||x.participants.some(id=>!npc(pack,id))))||
 (x.confidence!==undefined&&!["low","medium","high"].includes(x.confidence))||
 (x.nextReviewMinute!==undefined&&!int(x.nextReviewMinute,0,1e9))||
 (x.hidden!==undefined&&typeof x.hidden!=="boolean"))
 throw Error("LAB_MYTHIC_RECORD_INVALID");
 for(const k of ["motive","alternatives","counterEvidence","prediction","nextStep","actualLoss","perceivedLoss","artifactVersion"] as const)
  if(x[k]!==undefined&&!txt(x[k]))throw Error("LAB_MYTHIC_TEXT_INVALID:"+k);
 if(x.kind==="conflict"&&(!x.motive||!x.perceivedLoss))
  throw Error("LAB_MYTHIC_CONFLICT_MOTIVE_REQUIRED");
 if(x.kind==="hypothesis"&&(!x.alternatives||!x.confidence))
  throw Error("LAB_MYTHIC_HYPOTHESIS_ALTERNATIVE_REQUIRED");
}
export function validateLabMythicState(state:LabMythicState,pack:LabPack,postCount:number){
 if(!obj(state)||!obj(state.records)||Object.keys(state.records).length>192||
 !obj(state.reviews)||Object.keys(state.reviews).length>5)throw Error("LAB_MYTHIC_STATE_INVALID");
 for(const [id,r] of Object.entries(state.records)){
  validateInput(r,pack);
  if(!good(id)||r.id!==id||!int(r.revision,1)||!good(r.lastRef)||!txt(r.updatedAt,100)||
   !ids(r.rootRefs)||!r.rootRefs.length||!obj(r.evidenceRoots)||
   Object.keys(r.evidenceRoots).length!==r.evidenceRefs.length||
   r.evidenceRefs.some(ref=>!own(r.evidenceRoots,ref)||!good(r.evidenceRoots[ref]))||
   r.rootRefs.length!==new Set(Object.values(r.evidenceRoots)).size||
   Object.values(r.evidenceRoots).some(ref=>!r.rootRefs.includes(ref))||
   !Array.isArray(r.history)||r.history.length>12||
   (r.links??[]).some(link=>link===id||!own(state.records,link)))
   throw Error("LAB_MYTHIC_RECORD_STATE_INVALID");
  for(const h of r.history)
   if(!obj(h)||!int(h.revision,1,r.revision-1)||!txt(h.statement)||!statuses.includes(h.status)||!good(h.lastRef))
    throw Error("LAB_MYTHIC_HISTORY_INVALID");
 }
 for(const [key,r] of Object.entries(state.reviews)){
  const interval=Number(key) as MythicInterval;
  if(!MYTHIC_INTERVALS.includes(interval)||String(interval)!==key||!obj(r)||
   !int(r.throughPost,interval,postCount)||r.throughPost%interval!==0||
   !good(r.sourceRef)||!txt(r.summary))
   throw Error("LAB_MYTHIC_REVIEW_INVALID");
 }
 return state;
}
export function mythicSchedule(session:LabSession){
 const count=session.gmPostCadence?.count??0;
 return {tracking:session.gmPostCadence!==undefined,confirmedPosts:count,
  checks:MYTHIC_INTERVALS.map(interval=>{
   const throughPost=Math.floor(count/interval)*interval;
   const lastReviewed=session.mythicNarrative?.reviews[interval]?.throughPost??0;
   return {interval,throughPost,lastReviewed,due:throughPost>lastReviewed,
    nextAt:throughPost+interval};
  })};
}
// Only personal saved knowledge; a rumor's root is not automatically known.
function known(session:LabSession,owner:string,ref:string){
 return (session.npcs[owner]?.memories??[]).some(m=>m.sourceRef===ref)||
  session.events.some(e=>e.sourceRef===ref&&e.knownBy.includes(owner))||
  (session.worldEvents??[]).some(e=>e.sourceRef===ref&&e.npcId===owner);
}
function root(session:LabSession,ref:string){
 const seen=new Set<string>();let current=ref;
 while(!seen.has(current)){
  seen.add(current);
  const rumor=Object.values(session.ambientRumors??{}).find(r=>r.lastRef===current);
  const relay=Object.values(session.npcs).flatMap(n=>n.memories)
    .find(m=>m.sourceRef===current&&m.relayedSourceRef);
  const parent=rumor?.originRef??relay?.relayedSourceRef;
  if(!parent||parent===current)return current;
  current=parent;
 }
 return [...seen].sort()[0];
}
/** Called on the candidate snapshot, inside the existing atomic event CAS. */
export function applyLabMythicChanges(before:LabSession,next:LabSession,pack:LabPack,event:LabConfirmedEvent){
 const changes=event.mythicChanges??[],review=event.mythicReview;
 if(!Array.isArray(changes)||changes.length>24||
  changes.some(c=>!obj(c)||!good(c.id))||new Set(changes.map(c=>c.id)).size!==changes.length)
  throw Error("LAB_MYTHIC_BATCH_INVALID");
 if(!changes.length&&review===undefined)return;
 const state:LabMythicState=structuredClone(before.mythicNarrative??{records:{},reviews:{}});
 for(const c of changes){
  const x=c.record;
  validateInput(x,pack);
  if(Object.keys(x).some(k=>!inputKeys.includes(k)))throw Error("LAB_MYTHIC_INPUT_FIELD_UNKNOWN");
  const prior=state.records[c.id];
  if(!int(c.expectedRevision)||(prior?.revision??0)!==c.expectedRevision)
   throw Error("LAB_MYTHIC_REVISION_CONFLICT");
  if(prior&&(prior.ownerNpcId!==x.ownerNpcId||prior.kind!==x.kind))
   throw Error("LAB_MYTHIC_IDENTITY_IMMUTABLE");
  if(x.evidenceRefs.some(ref=>!known(next,x.ownerNpcId,ref)&&
    !prior?.evidenceRefs.includes(ref)))throw Error("LAB_MYTHIC_PERSONAL_EVIDENCE_REQUIRED");
  const evidenceRoots=Object.fromEntries(x.evidenceRefs.map(ref=>[
   ref,prior?.evidenceRoots[ref]??root(next,ref)]));
  const roots=[...new Set(Object.values(evidenceRoots))];
  state.records[c.id]={...structuredClone(x),id:c.id,revision:c.expectedRevision+1,
   lastRef:event.sourceRef,updatedAt:event.time,rootRefs:roots,evidenceRoots,
   history:prior?[...prior.history,{revision:prior.revision,statement:prior.statement,status:prior.status,lastRef:prior.lastRef}].slice(-12):[]};
 }
 for(const c of changes){
  const r=state.records[c.id];
  for(const link of r.links??[]){
   const target=state.records[link];
   if(!target||link===r.id)throw Error("LAB_MYTHIC_LINK_UNKNOWN");
   // A GM can map intersections between threads; a personal hypothesis or
   // rumor cannot cite another owner's private record without actual relay.
   if((r.kind==="hypothesis"||r.kind==="rumor")&&target.ownerNpcId!==r.ownerNpcId&&
    !known(next,r.ownerNpcId,target.lastRef))
    throw Error("LAB_MYTHIC_LINK_NOT_KNOWN");
  }
 }
 if(review!==undefined){
  if(!obj(review)||!Array.isArray(review.intervals)||!review.intervals.length||
   review.intervals.length>5||new Set(review.intervals).size!==review.intervals.length||
   !txt(review.summary))throw Error("LAB_MYTHIC_REVIEW_INVALID");
  const count=next.gmPostCadence?.count??0;
  for(const interval of review.intervals){
   if(!MYTHIC_INTERVALS.includes(interval))throw Error("LAB_MYTHIC_REVIEW_INTERVAL");
   const throughPost=Math.floor(count/interval)*interval;
   if(!throughPost||throughPost<=(state.reviews[interval]?.throughPost??0))
    throw Error("LAB_MYTHIC_REVIEW_NOT_DUE");
   state.reviews[interval]={throughPost,sourceRef:event.sourceRef,summary:review.summary};
  }
 }
 next.mythicNarrative=validateLabMythicState(state,pack,next.gmPostCadence?.count??0);
}
export function previewLabMythicNetwork(pack:LabPack,session:LabSession,npcIds:string[],toMinute:number){
 const cadence=mythicSchedule(session);
 const selected=new Set(npcIds);
 const records=Object.values(session.mythicNarrative?.records??{});
 const due=records.filter(r=>r.nextReviewMinute!==undefined&&r.nextReviewMinute<=toMinute&&
  !["closed","refuted"].includes(r.status));
 return {schema:"RPG_LAB_MYTHIC_NETWORK_V1",gmOnly:true,readOnly:true,committed:false,
  cadence,recordCount:records.length,
  networkIndex:records.map(r=>({id:r.id,ownerNpcId:r.ownerNpcId,kind:r.kind,
   status:r.status,links:r.links??[],lastRef:r.lastRef,revision:r.revision})),
  records:records.filter(r=>selected.has(r.ownerNpcId)||
   (r.participants??[]).some(id=>selected.has(id))),
  dueThreads:due.map(r=>({id:r.id,ownerNpcId:r.ownerNpcId,nextReviewMinute:r.nextReviewMinute})),
  // Pointers to individually known memories for GM inference, not new beliefs.
  evidenceByActor:npcIds.map(npcId=>({npcId,goals:pack.npcProfiles[npcId]?.goals??[],
   memoryRefs:(session.npcs[npcId]?.memories??[]).map(m=>m.sourceRef)})),
  instructions:["Review independent lines every 10 posts, personal hypotheses every 25, full cross-history synthesis every 50.",
   "Use saved witness channels, canon knowledge and actual elapsed game time. No unseen transmission, no automatic approval or hatred.",
   "Compare rival explanations, predictions and disconfirming evidence; repeated reports of one root do not prove a claim.",
   "Record only GM-resolved outcomes through mythicChanges/mythicReview on a confirmed event; no automatic world or player mutation.",
   "Conflicts may include hidden hostility, loss, wrongful blame and lasting consequences. Canon is a trajectory, not a forced outcome.",
   "Songs and ambiguous gestures are evidence of performance, not proof of content, age, identity or motive."]};
}
