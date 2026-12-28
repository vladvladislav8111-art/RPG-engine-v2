/** Lossless immutable world registry rotation. Active projects are NEVER
 * evicted. Terminal projects and older evidence keep their exact IDs and
 * provenance in the same Docs CAS as the session head. */
import type {LabSession,LabMemory} from "./session.ts";
import type {LabWorldEvidence} from "./world_evidence.ts";
import type {LabWorldProject} from "./living_world.ts";
import type {LabStorage,LabAtomic} from "./lab_storage.ts";
const ROOT="rpg-lab-v1";
const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
export type WorldRegistry={facts:Record<string,LabWorldEvidence>;projects:Record<string,LabWorldProject>;memories?:Record<string,LabMemory[]>};
export const emptyWorldRegistry=():WorldRegistry=>({facts:Object.create(null),projects:Object.create(null)});
const key=(s:LabSession,kind:"world_fact_archive"|"world_project_archive",id:string)=>[ROOT,kind,s.projectId,s.sessionId,id];
const terminal=(p:LabWorldProject)=>["completed","cancelled","rejected"].includes(p.status);
export function planWorldRegistryWindow(session:LabSession){
 const working=structuredClone(session),rotated=emptyWorldRegistry();
 const facts=Object.entries(working.worldEvidence??{});
 if(facts.length>=192)for(const [id,f] of facts.slice(0,facts.length-128)){
  rotated.facts[id]=f;delete working.worldEvidence![id];
 }
 const projects=Object.entries(working.worldProjects??{});
 if(projects.length>=96){
  const closed=projects.filter(([,p])=>terminal(p));
  // Stable chronological order; accepted/proposed/blocked work remains live.
  closed.sort((a,b)=>a[1].lastReviewMinute-b[1].lastReviewMinute||a[0].localeCompare(b[0]));
  for(const [id,p] of closed.slice(0,Math.max(0,projects.length-64))){
   rotated.projects[id]=p;delete working.worldProjects![id];
  }
 }
 const f=Object.keys(rotated.facts).length,p=Object.keys(rotated.projects).length;
 if(f||p)working.worldRegistryArchive={facts:(session.worldRegistryArchive?.facts??0)+f,
  projects:(session.worldRegistryArchive?.projects??0)+p};
 return {working,rotated};
}
export function mergeWorldRegistry(a:WorldRegistry,b:WorldRegistry):WorldRegistry{
 return {facts:Object.assign(Object.create(null),a.facts,b.facts),projects:Object.assign(Object.create(null),a.projects,b.projects),
  ...(a.memories?{memories:a.memories}:{})};
}
export async function readWorldRegistry(kv:LabStorage,s:LabSession):Promise<WorldRegistry>{
 const out=emptyWorldRegistry();
 if(s.worldRegistryArchive?.facts)for await(const row of kv.list<LabWorldEvidence>({prefix:[ROOT,"world_fact_archive",s.projectId,s.sessionId]})){
  if(row.key[4]!==row.value.factId)throw Error("LAB_WORLD_ARCHIVE_FACT_ID");
  out.facts[row.value.factId]=row.value;
 }
 if(s.worldRegistryArchive?.projects)for await(const row of kv.list<LabWorldProject>({prefix:[ROOT,"world_project_archive",s.projectId,s.sessionId]})){
  if(!good(row.key[4])||!terminal(row.value))throw Error("LAB_WORLD_ARCHIVE_PROJECT_ID");
  out.projects[String(row.key[4])]=row.value;
 }
 if(Object.keys(out.facts).length!==(s.worldRegistryArchive?.facts??0)||
    Object.keys(out.projects).length!==(s.worldRegistryArchive?.projects??0))
  throw Error("LAB_WORLD_ARCHIVE_COUNT_MISMATCH");
 return out;
}
export async function appendWorldRegistryArchive(kv:LabStorage,tx:LabAtomic,s:LabSession,rows:WorldRegistry){
 for(const [kind,entries] of [["world_fact_archive",rows.facts],["world_project_archive",rows.projects]] as const){
  for(const [id,value] of Object.entries(entries)){
   const k=key(s,kind,id),prior=await kv.get(k);
   if(prior.value!==null)throw Error("LAB_WORLD_ARCHIVE_DUPLICATE_ID");
   tx.check(prior).set(k,value);
  }
 }
}
/** Exact historical lookup for a GM-private claim. Archived data is NOT
 * merged back into the authoritative compact head. */
export async function recallWorldRegistry(kv:LabStorage,s:LabSession,factIds:string[],projectIds:string[]){
 if(factIds.length+projectIds.length>128||[...factIds,...projectIds].some(x=>!good(x)))throw Error("LAB_WORLD_ARCHIVE_RECALL_LIMIT");
 const found=emptyWorldRegistry();
 for(const id of new Set(factIds)){
  const row=s.worldEvidence?.[id]??(await kv.get<LabWorldEvidence>(key(s,"world_fact_archive",id))).value;
  if(row){if(row.factId!==id)throw Error("LAB_WORLD_ARCHIVE_FACT_ID");found.facts[id]=row;}
 }
 for(const id of new Set(projectIds)){
  const row=s.worldProjects?.[id]??(await kv.get<LabWorldProject>(key(s,"world_project_archive",id))).value;
  if(row)found.projects[id]=row;
 }
 return found;
}
