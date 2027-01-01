/** Lossless bounded working memory, private per NPC. The authoritative archive
 * retains verbatim reports, provenance and privacy; no generated summaries. */
import type {LabSession,LabMemory} from "./session.ts";
import type {LabStorage,LabAtomic} from "./lab_storage.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
import type {LabPack} from "./engine.ts";
import type {LabNpcDecision} from "./living_world.ts";
const ROOT="rpg-lab-v1", ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
const key=(s:LabSession,npcId:string,ref:string)=>[ROOT,"npc_memory_archive",s.projectId,s.sessionId,npcId,ref];
const originKey=(s:LabSession,npcId:string,ref:string)=>[ROOT,"npc_memory_origin",s.projectId,s.sessionId,npcId,ref];
export const memoryOrigin=(m:LabMemory)=>m.originSourceRef??m.relayedSourceRef??m.sourceRef;
type Row={npcId:string;memory:LabMemory};
type DecisionRow={npcId:string;decision:LabNpcDecision};
export type RecallPair={npcId:string;sourceRef:string};
export function eventMemoryRefs(event:LabTurnWithPlan):RecallPair[]{
 const out=new Map<string,RecallPair>();
 const add=(npcId:unknown,ref:unknown)=>{
  if(good(npcId)&&good(ref)&&ref!==event.sourceRef)out.set(npcId+"|"+ref,{npcId,sourceRef:ref});
 };
 // Cue lists are bound to an owner, never searched in a different NPC.
 const walk=(x:unknown,depth:number)=>{
  if(depth>8||!x||typeof x!=="object")return;
  if(Array.isArray(x)){for(const v of x)walk(v,depth+1);return;}
  const o=x as Record<string,unknown>,actor=o.npcId??o.actorId??o.clientNpcId;
  for(const field of ["evidenceRefs","factRefs","sourceRefs","memoryRefs"]){
   if(Array.isArray(o[field]))for(const ref of o[field] as unknown[])add(actor,ref);
  }
  add(actor,o.sourceRef);
  add(o.sourceActor,o.relayedSourceRef);add(o.speakerNpcId,o.sourceMemoryRef);
  for(const val of Object.values(o))if(typeof val==="object")walk(val,depth+1);
 };
 walk(event,0);
 for(const change of event.workOrderChanges??[])for(const ref of change.evidenceRefs??[])add(change.record.clientNpcId,ref);
 if(out.size>128)throw Error("LAB_MEMORY_RECALL_BATCH_LIMIT");
 return [...out.values()];
}
export function planNpcMemoryWindow(session:LabSession,explicit:RecallPair[]=[]){
 const rows:Row[]=[],decisions:DecisionRow[]=[],working=structuredClone(session);
 const evidenceRefs=new Set(Object.values(session.worldEvidence??{}).map(f=>f.sourceRef));
 for(const [npcId,npc] of Object.entries(working.npcs)){
  const existing=Object.values(npc.decisions??{});
  if(existing.length>=20){
   const generated=existing.filter(d=>d.nextReviewMinute===undefined&&
    ((d.subjectId.startsWith("schedule.")&&d.reason==="Scheduled action resolved by world rule.")||
     (d.subjectId.startsWith("reaction.")&&(d.reason==="Source-linked response to personally known evidence."||d.reason==="Cumulative response to distinct personally known evidence."))))
    .sort((a,b)=>a.madeAtMinute-b.madeAtMinute||a.subjectId.localeCompare(b.subjectId));
   const history=new Set(npc.autonomyHistory??[]);
   for(const d of generated.slice(0,existing.length-12)){
    if(history.size>=4096&&!history.has(d.subjectId))break;
    history.add(d.subjectId);decisions.push({npcId,decision:d});delete npc.decisions![d.subjectId];
   }
   if(history.size)npc.autonomyHistory=[...history];
  }
  if(npc.memories.length<384&&npc.knownFacts.length<384)continue;
  const pinned=new Set(explicit.filter(r=>r.npcId===npcId).map(r=>r.sourceRef));
  for(const a of Object.values(npc.adaptations??{}))for(const ref of a.evidenceRefs)pinned.add(ref);
  for(const o of Object.values(session.player.workOrders??{}))if(o.clientNpcId===npcId&&o.status!=="delivered"&&o.status!=="cancelled")for(const ref of o.evidenceRefs)pinned.add(ref);
  for(const m of npc.memories)if(evidenceRefs.has(memoryOrigin(m))||evidenceRefs.has(m.sourceRef))pinned.add(m.sourceRef);
  // Keep the most significant and recent recollections in the active window.
  const rank=(m:LabMemory)=>m.episodeIndex?.importance??(m.salience==="life_defining"?10:m.salience==="important"?7:m.salience==="ordinary"?4:1);
  const ranked=npc.memories.map((m,i)=>({m,i})).filter(({m})=>!pinned.has(m.sourceRef))
   .sort((a,b)=>rank(b.m)-rank(a.m)||b.i-a.i);
  const desired=Math.max(0,288-npc.memories.filter(m=>pinned.has(m.sourceRef)).length);
  const retained=new Set([...pinned,...ranked.slice(0,desired).map(x=>x.m.sourceRef)]);
  const removed=npc.memories.filter(m=>!retained.has(m.sourceRef));
  if(!removed.length)continue;
  const removedRefs=new Set(removed.map(m=>m.sourceRef));
  rows.push(...removed.map(memory=>({npcId,memory})));
  npc.memories=npc.memories.filter(m=>retained.has(m.sourceRef));
  npc.knownFacts=npc.knownFacts.filter(ref=>!removedRefs.has(ref));
 }
 return {working,rows,decisions};
}
export async function recallOwnedMemoryRefs(kv:LabStorage,session:LabSession,pack:LabPack,pairs:RecallPair[]){
 if(!Array.isArray(pairs)||pairs.length>128||pairs.some(p=>!p||!good(p.npcId)||!good(p.sourceRef)))throw Error("LAB_MEMORY_RECALL_BATCH_INVALID");
 for(const {npcId,sourceRef} of pairs){
  const npc=session.npcs[npcId];
  if(!npc||!pack.npcProfiles[npcId]||npc.memories.some(m=>m.sourceRef===sourceRef))continue;
  const archived=await kv.get<LabMemory>(key(session,npcId,sourceRef));
  if(!archived.value)continue; // existing reducer still enforces proof.
  if(archived.value.sourceRef!==sourceRef||!archived.value.knownBy.includes(npcId))
   throw Error("LAB_NPC_ARCHIVE_OWNER_MISMATCH");
  if(npc.memories.length>=500||npc.knownFacts.length>=500)throw Error("LAB_NPC_RECALL_WINDOW_FULL");
  npc.memories.push(archived.value);
  if(!npc.knownFacts.includes(sourceRef))npc.knownFacts.push(sourceRef);
 }
 return session;
}
export async function addMemoryArchiveRows(kv:LabStorage,tx:LabAtomic,session:LabSession,rows:Row[]){
 const origins=new Set<string>();
 for(const {npcId,memory} of rows){
  if(!memory.knownBy.includes(npcId))throw Error("LAB_NPC_ARCHIVE_OWNER_MISMATCH");
  const k=key(session,npcId,memory.sourceRef),old=await kv.get<LabMemory>(k);
  if(old.value){
   if(JSON.stringify(old.value)!==JSON.stringify(memory))throw Error("LAB_NPC_ARCHIVE_MEMORY_CONFLICT");
  }else tx.check(old).set(k,memory);
  const origin=memoryOrigin(memory),id=npcId+"|"+origin;
  if(origins.has(id))continue;origins.add(id);
  const o=originKey(session,npcId,origin),prior=await kv.get(o);
  if(prior.versionstamp===null)tx.check(prior).set(o,true);
 }
}
export async function addDecisionArchiveRows(kv:LabStorage,tx:LabAtomic,session:LabSession,rows:DecisionRow[]){
 for(const {npcId,decision} of rows){
  const k=[ROOT,"npc_decision_archive",session.projectId,session.sessionId,npcId,decision.subjectId];
  const old=await kv.get<LabNpcDecision>(k);
  if(old.value){
   if(JSON.stringify(old.value)!==JSON.stringify(decision))throw Error("LAB_NPC_ARCHIVE_DECISION_CONFLICT");
  }else tx.check(old).set(k,decision);
 }
}
export async function knownArchivedOrigin(kv:LabStorage,session:LabSession,npcId:string,origin:string){
 return (await kv.get<boolean>(originKey(session,npcId,origin))).value===true;
}
export async function readArchivedNpcMemories(kv:LabStorage,session:LabSession,npcIds:string[]){
 const result:Record<string,LabMemory[]>={};
 for(const npcId of npcIds){
  result[npcId]=[];
  for await(const row of kv.list<LabMemory>({prefix:[ROOT,"npc_memory_archive",session.projectId,session.sessionId,npcId]})){
   if(row.value.sourceRef!==row.key[5]||!row.value.knownBy.includes(npcId))throw Error("LAB_NPC_ARCHIVE_OWNER_MISMATCH");
   result[npcId].push(row.value);
  }
 }
 return result;
}
