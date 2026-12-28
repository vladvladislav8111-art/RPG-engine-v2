/** Import an explicitly reconciled external campaign checkpoint into an empty
 * Docs project. Original sources remain read-only. Narrative summaries are
 * NOT engine-certified gameplay proofs. No inferred state, no gameplay turn. */
import {validateLabPack,type LabPack} from "./engine.ts";
import {validateLabSession,type LabSession} from "./session.ts";
import {encodeLabPack,decodeLabPack,type LabStored} from "./storage_codec.ts";
import {encodeLabSession,decodeLabSession,type LabSessionStored} from "./session_storage.ts";
import {parseLabClock,elapsedLabMs} from "./game_clock.ts";
import {migrationStateHash} from "./verified_chroma_backup.ts";
import {withLabDocsScope} from "./google_docs_storage.ts";
import type {LabStorage} from "./lab_storage.ts";

const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/, DOC=/^[A-Za-z0-9_-]{10,180}$/, SHA=/^[a-f0-9]{64}$/;
const BASIC=/^[A-Za-z0-9_-]{3,64}$/;
const ROOT="rpg-lab-v1";
export const CHECKPOINT_SECTIONS=["rules","player","inventory","finance","npcMemory","calendar","world","history"] as const;
type Section=typeof CHECKPOINT_SECTIONS[number];
type Source={documentId:string;sha256:string;sections:Section[]};
export type CheckpointBundle={
 schema:"LAB_RECONCILED_CHECKPOINT_V1";projectId:string;sessionId:string;checkpointRef:string;
 sources:Source[];unresolved:[];pack:LabPack;session:LabSession;
 /** Old source IDs are tombstones, not new rewards or fabricated engine proofs.
  * Include even source IDs no longer present in the rolling journal. */
 historicalSourceRefs:string[];
};
export type CheckpointReader=(documentId:string)=>Promise<string>;
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const safeId=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
export async function checkpointTextHash(text:string){
 return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,"0")).join("");
}
export function parseCheckpointMap(raw:string):Record<string,string>{
 const v=JSON.parse(raw||"{}");
 if(!obj(v)||Object.keys(v).length>50||Object.entries(v).some(([p,id])=>!BASIC.test(p)||!safeId(p)||typeof id!=="string"||!DOC.test(id))||
  new Set(Object.values(v)).size!==Object.keys(v).length)throw Error("LAB_CHECKPOINT_MAP_INVALID");
 return Object.assign(Object.create(null),v);
}
function decodeBundle(text:string,projectId:string):CheckpointBundle{
 if(text.length>1_800_000)throw Error("LAB_CHECKPOINT_SIZE");
 const b=JSON.parse(text) as CheckpointBundle;
 if(!obj(b)||b.schema!=="LAB_RECONCILED_CHECKPOINT_V1"||!BASIC.test(projectId)||b.projectId!==projectId||
  !BASIC.test(b.sessionId)||!safeId(b.checkpointRef)||!Array.isArray(b.unresolved)||b.unresolved.length||
  !Array.isArray(b.sources)||!b.sources.length||b.sources.length>32||
  !Array.isArray(b.historicalSourceRefs)||b.historicalSourceRefs.length>50000||
  b.historicalSourceRefs.some(ref=>!safeId(ref))||
  new Set(b.historicalSourceRefs).size!==b.historicalSourceRefs.length)
  throw Error("LAB_CHECKPOINT_INCOMPLETE");
 const ids=new Set<string>(),covered=new Set<Section>();
 for(const source of b.sources){
  if(!obj(source)||typeof source.documentId!=="string"||!DOC.test(source.documentId)||
   typeof source.sha256!=="string"||!SHA.test(source.sha256)||ids.has(source.documentId)||
   !Array.isArray(source.sections)||!source.sections.length||
   source.sections.some(s=>!CHECKPOINT_SECTIONS.includes(s)))throw Error("LAB_CHECKPOINT_SOURCE_INVALID");
  ids.add(source.documentId);source.sections.forEach(s=>covered.add(s));
 }
 if(CHECKPOINT_SECTIONS.some(s=>!covered.has(s)))throw Error("LAB_CHECKPOINT_SECTIONS_UNVERIFIED");
 validateLabPack(b.pack);validateLabSession(b.session,b.pack);
 if(b.pack.projectId!==projectId||b.session.sessionId!==b.sessionId||b.session.roleplayGuard!=="strict"||
  !parseLabClock(b.session.gameClock)||!b.session.player.locationId||
  b.session.archivedEventCount!==undefined&&b.session.archivedEventCount!==0)
  throw Error("LAB_CHECKPOINT_SESSION_INVALID");
 // The importer must explicitly transcribe resource and NPC state; a missing
 // required resource is not equivalent to an engine-invented zero.
 if(Object.keys(b.pack.resources).some(id=>!Object.hasOwn(b.session.player.resources,id)))
  throw Error("LAB_CHECKPOINT_RESOURCE_MISSING");
 const old=new Set(b.historicalSourceRefs);
 for(const row of b.session.events){
  const age=elapsedLabMs(row.time,b.session.gameClock);
  if(!old.has(row.sourceRef)||age===null||age<0)throw Error("LAB_CHECKPOINT_HISTORY_INVALID");
 }
 if(!old.has(b.checkpointRef))throw Error("LAB_CHECKPOINT_HISTORY_INVALID");
 return b;
}
export async function importReconciledCheckpoint(target:LabStorage,projectId:string,bundleId:string,
 expectedSha256:string,read:CheckpointReader,commit=false){
 return withLabDocsScope(async()=>{
  if(target.backend!=="google-docs"||!target.assertEmptyProject||!DOC.test(bundleId)||!SHA.test(expectedSha256))
   throw Error("LAB_CHECKPOINT_TARGET_INVALID");
  const raw=await read(bundleId);
  if(await checkpointTextHash(raw)!==expectedSha256)throw Error("LAB_CHECKPOINT_BUNDLE_CHANGED");
  const bundle=decodeBundle(raw,projectId);
  if(bundle.sources.some(s=>s.documentId===bundleId))throw Error("LAB_CHECKPOINT_SOURCE_INVALID");
  // Read all sources. Never trust a user-supplied receipt without checking it.
  for(const s of bundle.sources)
   if(await checkpointTextHash(await read(s.documentId))!==s.sha256)throw Error("LAB_CHECKPOINT_SOURCE_CHANGED");
  await target.assertEmptyProject(projectId);
  const packKey=[ROOT,"projects",projectId],sessionKey=[ROOT,"sessions",projectId,bundle.sessionId];
  const receiptKey=[ROOT,"checkpoint_imports",projectId,bundle.sessionId];
  const pack=await encodeLabPack(bundle.pack,1,true),session=await encodeLabSession(bundle.session,bundle.pack,1,true);
  // An import revision is not the previous journal's turn number. Preserve
  // checkpointRef and original clock separately, no simulated or counted turn.
  const receipt={schema:"LAB_CHECKPOINT_IMPORT_RECEIPT_V1",projectId,sessionId:bundle.sessionId,
   checkpointRef:bundle.checkpointRef,gameClock:bundle.session.gameClock,bundleSha256:expectedSha256,
   packSha256:await migrationStateHash(bundle.pack),sessionSha256:await migrationStateHash(bundle.session),
   sources:bundle.sources,historicalRefCount:bundle.historicalSourceRefs.length,sourcePreserved:true,revision:1};
  if(!commit)return {...receipt,imported:false,dryRun:true};
  const tx=target.atomic().check({key:packKey,versionstamp:null},{key:sessionKey,versionstamp:null},{key:receiptKey,versionstamp:null})
   .set(packKey,pack).set(sessionKey,session).set(receiptKey,receipt);
  const events=new Map(bundle.session.events.map(ev=>[ev.sourceRef,ev]));
  for(const ref of bundle.historicalSourceRefs){
   const key=[ROOT,"event_refs",projectId,bundle.sessionId,ref],ev=events.get(ref);
   tx.check({key,versionstamp:null}).set(key,{revision:1,importedHistory:true,event:{
    sourceRef:ref,...(ev??{}),gmConfirmed:false}});
  }
  if(!(await tx.commit()).ok)throw Error("LAB_REVISION_CONFLICT");
  const p=await target.get<LabStored>(packKey),s=await target.get<LabSessionStored>(sessionKey),r=await target.get(receiptKey);
  if(!p.value||!s.value||await migrationStateHash(await decodeLabPack(p.value))!==receipt.packSha256||
    await migrationStateHash(await decodeLabSession(s.value,bundle.pack))!==receipt.sessionSha256||
    await migrationStateHash(r.value)!==await migrationStateHash(receipt))throw Error("LAB_CHECKPOINT_READBACK_FAILED");
  // Historical refs are covered by the Docs snapshot checksum and atomic CAS.
  return {...receipt,imported:true,dryRun:false,verified:true};
 });
}

/** Managed migration resume: verify the exact imported package and source
 * receipts instead of overwriting an existing campaign after a restart. */
export async function verifyReconciledCheckpoint(target:LabStorage,projectId:string,bundleId:string,
 expectedSha256:string,read:CheckpointReader){
 return withLabDocsScope(async()=>{
  const text=await read(bundleId);
  if(await checkpointTextHash(text)!==expectedSha256)throw Error("LAB_CHECKPOINT_BUNDLE_CHANGED");
  const b=decodeBundle(text,projectId);
  if(b.sources.some(s=>s.documentId===bundleId))throw Error("LAB_CHECKPOINT_SOURCE_INVALID");
  for(const s of b.sources)if(await checkpointTextHash(await read(s.documentId))!==s.sha256)throw Error("LAB_CHECKPOINT_SOURCE_CHANGED");
  const p=await target.get<LabStored>([ROOT,"projects",projectId]);
  const s=await target.get<LabSessionStored>([ROOT,"sessions",projectId,b.sessionId]);
  const receipt=await target.get<{bundleSha256:string;packSha256:string;sessionSha256:string}>([ROOT,"checkpoint_imports",projectId,b.sessionId]);
  if(!p.value||!s.value||!receipt.value||receipt.value.bundleSha256!==expectedSha256||
    p.value.revision!==1||s.value.revision!==1||
    await migrationStateHash(await decodeLabPack(p.value))!==await migrationStateHash(b.pack)||
    await migrationStateHash(await decodeLabSession(s.value,b.pack))!==await migrationStateHash(b.session))
   throw Error("LAB_CHECKPOINT_READBACK_FAILED");
  for(const ref of b.historicalSourceRefs){
   const old=await target.get<{importedHistory?:boolean;event?:{gmConfirmed?:boolean;sourceRef?:string}}>([ROOT,"event_refs",projectId,b.sessionId,ref]);
   if(old.value?.importedHistory!==true||old.value.event?.gmConfirmed!==false||old.value.event?.sourceRef!==ref)
    throw Error("LAB_CHECKPOINT_HISTORY_READBACK_FAILED");
  }
  return {projectId,sessionId:b.sessionId,checkpointRef:b.checkpointRef,gameClock:b.session.gameClock,verified:true};
 });
}
