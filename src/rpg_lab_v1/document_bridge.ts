/** Hydration of the stateless, user-authorized Google Docs workflow. */
import {prepareDocumentTurn,planDocumentTurnWrite,planDocumentViewRepair,lookupDocumentRecord,type DocRef,type DocEvent,type DocPrepareRequest,type DocumentSource} from "./document_journal.ts";
import type {WorldV3BatchRequest} from "../world_sim_v3/runtime_facade.ts";
export type DocumentLoader=(documentId:string)=>Promise<{text:string;revisionId:string|null;tabId?:string}>;
async function digest(s:string){
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
 return "sha256:"+Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
export async function hydrateDocumentTurns(req:WorldV3BatchRequest,load:DocumentLoader){
 if(!req||!Array.isArray(req.jobs)||req.jobs.length<1||req.jobs.length>12)throw Error("LAB_DOCUMENT_BATCH");
 const jobs=[];
 const cache=new Map<string,Promise<{text:string;revisionId:string|null;tabId?:string}>>();
 for(const job of req.jobs){
  const spec=job?.payload?.rpgLabDocumentV2;
  if(spec===undefined){jobs.push(job);continue;}
  if(job.operation!=="world_review"||Object.keys(job.payload).length!==1||!obj(spec)||!Array.isArray(spec.sources)||spec.sources.length<2||spec.sources.length>16)
   throw Error("LAB_DOCUMENT_BRIDGE_ENVELOPE");
  const refs=spec.sources as DocRef[];
  if(refs.some(s=>!s||!/^\d\d$/.test(s.code)||typeof s.documentId!=="string"||!/^[-_A-Za-z0-9]{20,180}$/.test(s.documentId))||
    new Set(refs.map(s=>s.code)).size!==refs.length||new Set(refs.map(s=>s.documentId)).size!==refs.length||
    !refs.some(s=>s.code==="08")||!refs.some(s=>s.code==="09"))throw Error("LAB_DOCUMENT_BRIDGE_REFS");
  const sources:DocumentSource[]=[];
  // Bound Google concurrency and fetch each source only once per batch.
  for(let i=0;i<refs.length;i+=3){
   sources.push(...await Promise.all(refs.slice(i,i+3).map(async s=>{
    if(!cache.has(s.documentId))cache.set(s.documentId,load(s.documentId));
    const d=await cache.get(s.documentId)!;
    if(typeof d.text!=="string"||!d.text.trim())throw Error("LAB_DOCUMENT_SOURCE_EMPTY:"+s.code);
    const revision=d.revisionId??await digest(d.text);
    return {code:s.code,documentId:s.documentId,revision,revisionKind:d.revisionId?"google_revision" as const:"content_digest" as const,text:d.text,...(d.tabId?{tabId:d.tabId}:{})};
   })));
  }
  let result:unknown;
  if(spec.mode==="prepare")result=prepareDocumentTurn(sources,spec.request as DocPrepareRequest);
  else if(spec.mode==="lookup"&&typeof spec.code==="string"&&typeof spec.hash==="string")result=lookupDocumentRecord(sources,spec.code,spec.hash);
  else if(spec.mode==="plan_write"&&typeof spec.expectedRevision==="string"&&typeof spec.expectedPrevious==="string")
   result=planDocumentTurnWrite(sources,spec.expectedRevision,spec.expectedPrevious,spec.event as DocEvent,typeof spec.connectorRevision==="string"?spec.connectorRevision:undefined,obj(spec.connectorRevisions)?spec.connectorRevisions as Record<string,string>:undefined);
  else if(spec.mode==="repair_views"&&typeof spec.expectedRevision==="string"&&typeof spec.expectedPrevious==="string")result=planDocumentViewRepair(sources,spec.expectedRevision,spec.expectedPrevious,obj(spec.connectorRevisions)?spec.connectorRevisions as Record<string,string>:undefined);
  else throw Error("LAB_DOCUMENT_BRIDGE_MODE");
  // No documents or protected passages are silently truncated. The caller can
  // request fewer actors/memories or split scene preparation into two jobs.
  const resolved=JSON.parse(JSON.stringify(result));
  if(JSON.stringify(resolved).length>48000)throw Error("LAB_DOCUMENT_RESULT_LIMIT");
  jobs.push({...job,payload:{rpgLabDocumentResolvedV2:resolved}});
 }
 return {...req,jobs};
}
