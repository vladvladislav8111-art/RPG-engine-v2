/** Google Drive owner-controlled manifest. The pinned document ID is never
 * published: only its SHA-256 fingerprint is. No caller-supplied URLs/secrets. */
import {config} from "../config.ts";
import {getGoogleAccessToken} from "../auth.ts";
import {checkpointTextHash} from "./checkpoint_import.ts";
import {parseLabDocsMap,parseLabDocsArchiveMap} from "./google_docs_storage.ts";
import {readExactCheckpointDocument} from "./google_drive.ts";

export const CONTROL_NAME="RPG Lab — Runtime Control Manifest V1";
export const CONTROL_ID_SHA256="dbf8b679f6ed28d03e895789dca7a228d2651f074ae4b4a9e1942a6ae2df5fab";
export const STAGE_ID_SHA256="9993b5c33eba86812bf6f5e51938fa8461d0eebdd0ba412b30a2f5fe0b56c496";
const ID=/^[A-Za-z0-9_-]{3,64}$/, DOC=/^[A-Za-z0-9_-]{10,180}$/, SHA=/^[a-f0-9]{64}$/;
export type FrozenProject={projectId:string;packRevision:number;sessions:{sessionId:string;revision:number}[]};
export type CheckpointJob={projectId:string;bundleId:string;expectedSha256:string};
export type ControlManifest={schema:"RPG_LAB_RUNTIME_CONTROL_V1";generation:number;phase:"prepare"|"freeze"|"active";
 stage:{head:string;archives:string[]};projects:Record<string,string>;archives:Record<string,string[]>;
 kvProjects:FrozenProject[];retiredKvProjects?:FrozenProject[];playtest?:boolean;checkpoints:CheckpointJob[];requiredNarrativeProjects:string[];
 freezeNotBefore:string|null;newProjects?:Record<string,string>;newArchives?:Record<string,string[]>;docsForNewCampaigns?:boolean;stage6Playtest?:boolean};
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["__proto__","prototype","constructor"].includes(x);
const rev=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=1;
const unique=(xs:string[])=>new Set(xs).size===xs.length;
export async function parseControlManifest(raw:string,stageHash=STAGE_ID_SHA256):Promise<ControlManifest>{
 if(raw.length>120_000)throw Error("LAB_CONTROL_SIZE");
 const m=JSON.parse(raw) as ControlManifest;
 if(!obj(m)||m.schema!=="RPG_LAB_RUNTIME_CONTROL_V1"||!rev(m.generation)||
  !["prepare","freeze","active"].includes(m.phase)||!obj(m.stage)||typeof m.stage.head!=="string"||
  await checkpointTextHash(m.stage.head)!==stageHash||!Array.isArray(m.stage.archives)||
  !obj(m.projects)||Object.hasOwn(m.projects,"labcore-stage")||!obj(m.archives)||Object.hasOwn(m.archives,"labcore-stage")||
  !Array.isArray(m.kvProjects)||!Array.isArray(m.checkpoints)||!Array.isArray(m.requiredNarrativeProjects)||
  (m.playtest!==undefined&&typeof m.playtest!=="boolean")||
  (m.retiredKvProjects!==undefined&&!Array.isArray(m.retiredKvProjects))||
  m.kvProjects.length+(m.retiredKvProjects?.length??0)>49||m.checkpoints.length>49||m.requiredNarrativeProjects.length>49)
  throw Error("LAB_CONTROL_INVALID");
 const fresh=m.newProjects??{},freshArchives=m.newArchives??{};
 if(!obj(fresh)||!obj(freshArchives)||(m.docsForNewCampaigns!==undefined&&typeof m.docsForNewCampaigns!=="boolean")||
  (m.stage6Playtest!==undefined&&typeof m.stage6Playtest!=="boolean")||
  (m.stage6Playtest&&(!m.docsForNewCampaigns||!Object.hasOwn(fresh,"labcore-playtest-20261229")))||
  (!m.docsForNewCampaigns&&Object.keys(fresh).length>0)||
  Object.keys(fresh).some(p=>p==="labcore-stage"||Object.hasOwn(m.projects,p))||
  (m.phase!=="prepare"&&Object.keys(fresh).length))throw Error("LAB_CONTROL_NEW_PROJECTS_INVALID");
 const mapping=parseLabDocsMap(JSON.stringify({...m.projects,...fresh,"labcore-stage":m.stage.head}));
 parseLabDocsArchiveMap(JSON.stringify({...m.archives,...freshArchives,"labcore-stage":m.stage.archives}),mapping);
 if(Object.keys(freshArchives).some(p=>!Object.hasOwn(fresh,p))||
  Object.keys(m.archives).some(p=>!Object.hasOwn(m.projects,p)))throw Error("LAB_CONTROL_NEW_ARCHIVE_INVALID");
 for(const k of [...m.kvProjects,...(m.retiredKvProjects??[])]){
  if(!obj(k)||!good(k.projectId)||!rev(k.packRevision)||
     !Array.isArray(k.sessions)||k.sessions.length>100||k.sessions.some(s=>!obj(s)||!good(s.sessionId)||!rev(s.revision))||
     !unique(k.sessions.map(s=>s.sessionId)))throw Error("LAB_CONTROL_KV_PLAN_INVALID");
 }
 for(const j of m.checkpoints)
  if(!obj(j)||!good(j.projectId)||!Object.hasOwn(m.projects,j.projectId)||typeof j.bundleId!=="string"||!DOC.test(j.bundleId)||
   typeof j.expectedSha256!=="string"||!SHA.test(j.expectedSha256))
   throw Error("LAB_CONTROL_CHECKPOINT_PLAN_INVALID");
 if(m.kvProjects.some(k=>!Object.hasOwn(m.projects,k.projectId))||
    (m.retiredKvProjects??[]).some(k=>Object.hasOwn(m.projects,k.projectId)))
  throw Error("LAB_CONTROL_KV_PLAN_INVALID");
 const planned=[...m.kvProjects.map(k=>k.projectId),...m.checkpoints.map(j=>j.projectId)];
 if(!unique([...planned,...(m.retiredKvProjects??[]).map(k=>k.projectId)])||!unique(m.requiredNarrativeProjects)||m.requiredNarrativeProjects.some(p=>!good(p)||p==="labcore-stage"))
  throw Error("LAB_CONTROL_PLAN_DUPLICATE");
 if(m.phase!=="prepare"){
  if(!planned.length||typeof m.freezeNotBefore!=="string"||!Number.isFinite(Date.parse(m.freezeNotBefore))||
    Object.keys(m.projects).some(p=>!planned.includes(p))||
    m.requiredNarrativeProjects.some(p=>!m.checkpoints.some(j=>j.projectId===p)))
   throw Error("LAB_CONTROL_PLAN_INCOMPLETE");
 }
 return m;
}
export async function activationFingerprint(m:ControlManifest){
 const stable=(x:unknown):unknown=>Array.isArray(x)?x.map(stable):obj(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
 return checkpointTextHash(JSON.stringify(stable({
  stage:m.stage,projects:m.projects,archives:m.archives,kvProjects:m.kvProjects,checkpoints:m.checkpoints,
  requiredNarrativeProjects:m.requiredNarrativeProjects,freezeNotBefore:m.freezeNotBefore,retiredKvProjects:m.retiredKvProjects??[],playtest:m.playtest??false
 })));
}

type DriveFile={id:string;name?:string;mimeType?:string;trashed?:boolean;owners?:{permissionId?:string;emailAddress?:string}[];capabilities?:{canEdit?:boolean};permissions?:{type?:string;role?:string;emailAddress?:string}[]};
const fields="id,name,mimeType,trashed,owners(permissionId,emailAddress),capabilities(canEdit),permissions(type,role,emailAddress)";
async function driveJson<T>(path:string):Promise<T>{
 const response=await fetch("https://www.googleapis.com/drive/v3/"+path,{headers:{Authorization:"Bearer "+await getGoogleAccessToken()}});
 if(!response.ok)throw Error("LAB_CONTROL_DRIVE_HTTP_"+response.status);
 return await response.json() as T;
}
let pinnedId:string|undefined,anchorOwner:{permissionId?:string;emailAddress?:string}|undefined;
async function getAnchorOwner(){
 if(anchorOwner)return anchorOwner;
 if(!DOC.test(config.files.TEMP_RUNTIME))throw Error("LAB_CONTROL_TRUST_ANCHOR_MISSING");
 const anchor=await driveJson<DriveFile>("files/"+encodeURIComponent(config.files.TEMP_RUNTIME)+"?fields=owners(permissionId,emailAddress)&supportsAllDrives=true");
 if(anchor.owners?.length!==1||!anchor.owners[0].permissionId&&!anchor.owners[0].emailAddress)
  throw Error("LAB_CONTROL_TRUST_ANCHOR_OWNER_UNKNOWN");
 return anchorOwner=anchor.owners[0];
}
/** The exact pinned ID is discovered from the service account's own Drive.
 * A same-named foreign document is not a trusted configuration. */
export async function loadManagedManifest():Promise<ControlManifest>{
 const owner=await getAnchorOwner();
 if(!pinnedId){
  let page:string|undefined;const found:string[]=[];
  for(let i=0;i<5;i++){
   const q=new URLSearchParams({q:"trashed = false and mimeType = 'application/vnd.google-apps.document' and name = '"+CONTROL_NAME+"'",fields:"nextPageToken,incompleteSearch,files(id)",pageSize:"100",...(page?{pageToken:page}:{})});
   const result=await driveJson<{nextPageToken?:string;incompleteSearch?:boolean;files?:{id:string}[]}>("files?"+q);
   if(result.incompleteSearch)throw Error("LAB_CONTROL_INCOMPLETE_DISCOVERY");
   for(const f of result.files??[])if(DOC.test(f.id)&&await checkpointTextHash(f.id)===CONTROL_ID_SHA256)found.push(f.id);
   page=result.nextPageToken;if(!page)break;
  }
  if(page||found.length!==1)throw Error("LAB_CONTROL_PINNED_DOCUMENT_NOT_FOUND");
  pinnedId=found[0];
 }
 const file=await driveJson<DriveFile>("files/"+encodeURIComponent(pinnedId)+"?"+new URLSearchParams({fields,supportsAllDrives:"true"}));
 const actual=file.owners?.[0];
 const sameOwner=owner.permissionId&&actual?.permissionId?owner.permissionId===actual.permissionId:
  !!owner.emailAddress&&owner.emailAddress===actual?.emailAddress;
 if(file.id!==pinnedId||file.trashed||file.name!==CONTROL_NAME||file.mimeType!=="application/vnd.google-apps.document"||
    file.owners?.length!==1||!sameOwner||file.capabilities?.canEdit!==false||
    file.permissions?.some(p=>p.type==="anyone"||p.type==="domain"||p.role==="writer"||p.role==="organizer"))
  throw Error("LAB_CONTROL_DOCUMENT_NOT_TRUSTED");
 return parseControlManifest(await readExactCheckpointDocument(pinnedId));
}
export function managedProduction(timeline:string,deploy:string){return timeline==="production"&&(deploy==="true"||deploy==="1");}
