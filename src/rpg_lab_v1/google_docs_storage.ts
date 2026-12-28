/** A private, pre-provisioned document per project is the transaction boundary.
 * No KV writes, no arbitrary document URLs, no read-modify-write without CAS.
 * All state rows (pack, sessions, journal, proofs) are committed as ONE Docs
 * batchUpdate. Cross-project transactions fail closed rather than half-write.
 */
import {AsyncLocalStorage} from "node:async_hooks";
import {gzipSync,gunzipSync} from "node:zlib";
import {Buffer} from "node:buffer";
import type {LabAtomic,LabStorage} from "./lab_storage.ts";

const ROOT="rpg-lab-v1", MAGIC="RPG_LAB_DOCS_V1";
const ID=/^[A-Za-z0-9_-]{3,64}$/;
const DOC_ID=/^[A-Za-z0-9_-]{10,180}$/;
const MAX_DOC=850_000, MAX_PLAIN=16_000_000;
type Key=(string|number)[];
type Wire=null|boolean|string|number|{t:"undefined"}|{t:"bytes";v:string}|
 {t:"array";v:Wire[]}|{t:"object";v:[string,Wire][]};
type Row={key:Key;stamp:string;value:Wire};
type ArchivePointer={slot:number;digest:string;bloom:string;count:number;kinds:string[]};
type Image={schema:typeof MAGIC;projectId:string;generation:number;lastTx:string;rows:Row[];archives?:ArchivePointer[]};
const ARCHIVE_MAGIC="RPG_LAB_ARCHIVE_V1", ARCHIVE_KINDS=new Set(["event_refs","event_archive","world_event_archive","npc_memory_archive","npc_memory_origin","npc_decision_archive","world_fact_archive","world_project_archive"]);
const ARCHIVE_BATCH=256, ARCHIVE_TRIGGER=512, BLOOM_BYTES=1024;
const archival=(key:readonly unknown[])=>ARCHIVE_KINDS.has(String(key[1]));
const clean=(s:string)=>s.endsWith("\n")?s.slice(0,-1):s;
export function emptyLabArchiveDocument(projectId:string,slot:number){
 if(!ID.test(projectId)||!Number.isInteger(slot)||slot<0||slot>=128)throw Error("LAB_DOCS_ARCHIVE_SLOT_INVALID");
 return ARCHIVE_MAGIC+" "+projectId+" "+slot+"\nEMPTY";
}
function bloomPositions(key:readonly unknown[]){
 // Four independent positions derived from SHA-256, with no false negatives.
 return crypto.subtle.digest("SHA-256",new TextEncoder().encode(textKey(key))).then(b=>{
  const d=new DataView(b);return Array.from({length:4},(_,i)=>d.getUint32(i*4)%(BLOOM_BYTES*8));
 });
}
async function bloomFor(rows:Row[]){
 const bits=new Uint8Array(BLOOM_BYTES);
 for(const row of rows)for(const bit of await bloomPositions(row.key))bits[bit>>3]|=1<<(bit&7);
 return Buffer.from(bits).toString("base64");
}
async function mayContain(pointer:ArchivePointer,key:readonly unknown[]){
 if(!pointer.kinds.includes(String(key[1])))return false;
 const bits=Buffer.from(pointer.bloom,"base64");
 return (await bloomPositions(key)).every(bit=>(bits[bit>>3]&(1<<(bit&7)))!==0);
}
function validatePointers(pointers:ArchivePointer[]|undefined){
 if(pointers===undefined)return;
 if(!Array.isArray(pointers)||pointers.length>128)throw Error("LAB_DOCS_ARCHIVE_INDEX_INVALID");
 const seen=new Set<number>();
 for(const p of pointers){
  if(!p||!Number.isInteger(p.slot)||p.slot<0||p.slot>=128||seen.has(p.slot)||
   !/^[a-f0-9]{64}$/.test(p.digest)||typeof p.bloom!=="string"||
   Buffer.from(p.bloom,"base64").length!==BLOOM_BYTES||!Number.isInteger(p.count)||p.count<1||p.count>ARCHIVE_BATCH||
   !Array.isArray(p.kinds)||!p.kinds.length||p.kinds.some(k=>!ARCHIVE_KINDS.has(k)))throw Error("LAB_DOCS_ARCHIVE_INDEX_INVALID");
  seen.add(p.slot);
 }
}
type Loaded={image:Image;revision:string;endIndex:number;tabId?:string};
export type DocsRead={text:string;revision:string;endIndex:number;tabId?:string};
export interface DocsTransport {
 read(documentId:string):Promise<DocsRead>;
 replace(documentId:string,base:DocsRead,text:string):Promise<void>;
}
export class DocsConflict extends Error {}
export class DocsRateLimited extends Error {}
const textKey=(key:readonly unknown[])=>JSON.stringify(key);
function keyProject(key:readonly unknown[]):string{
 if(key.length<3||key[0]!==ROOT||typeof key[1]!=="string"||
   typeof key[2]!=="string"||!ID.test(key[2])||
   key.some(x=>typeof x!=="string"&&(typeof x!=="number"||!Number.isSafeInteger(x))))
  throw Error("LAB_DOCS_SCOPE_INVALID");
 return key[2];
}
function wire(v:unknown,depth=0):Wire{
 if(depth>100)throw Error("LAB_DOCS_CODEC_DEPTH");
 if(v===undefined)return {t:"undefined"};
 if(v===null||typeof v==="string"||typeof v==="boolean")return v;
 if(typeof v==="number"&&Number.isFinite(v))return v;
 if(v instanceof Uint8Array)return {t:"bytes",v:Buffer.from(v).toString("base64")};
 if(Array.isArray(v))return {t:"array",v:v.map(x=>wire(x,depth+1))};
 if(typeof v==="object"&&v!==null&&
  [Object.prototype,null].includes(Object.getPrototypeOf(v)))
  return {t:"object",v:Object.entries(v).map(([k,x])=>[k,wire(x,depth+1)])};
 throw Error("LAB_DOCS_UNSUPPORTED_VALUE");
}
function unwire(v:Wire,depth=0):unknown{
 if(depth>100)throw Error("LAB_DOCS_CODEC_DEPTH");
 if(v===null||typeof v==="string"||typeof v==="boolean"||
   (typeof v==="number"&&Number.isFinite(v)))return v;
 if(!v||typeof v!=="object")throw Error("LAB_DOCS_INVALID_VALUE");
 switch(v.t){
  case "undefined":return undefined;
  case "bytes":if(typeof v.v==="string")return Uint8Array.from(Buffer.from(v.v,"base64"));break;
  case "array":if(Array.isArray(v.v))return v.v.map(x=>unwire(x,depth+1));break;
  case "object":if(Array.isArray(v.v))return Object.fromEntries(v.v.map(([k,x])=>{
   if(typeof k!=="string")throw Error("LAB_DOCS_INVALID_VALUE");
   return [k,unwire(x,depth+1)];
  }));break;
 }
 throw Error("LAB_DOCS_INVALID_VALUE");
}
async function hash(data:Uint8Array){
 return Buffer.from(await crypto.subtle.digest("SHA-256",Uint8Array.from(data).buffer)).toString("hex");
}
export function emptyLabDocument(projectId:string){
 if(!ID.test(projectId))throw Error("LAB_DOCS_BAD_PROJECT");
 return MAGIC+" "+projectId+"\nEMPTY";
}
async function encode(image:Image){
 const plain=Buffer.from(JSON.stringify(image),"utf8");
 if(plain.length>MAX_PLAIN)throw Error("LAB_DOCS_CAPACITY_REACHED");
 const gz=gzipSync(plain);
 const result=MAGIC+" "+image.projectId+"\n"+await hash(gz)+"\n"+gz.toString("base64");
 if(result.length>MAX_DOC)throw Error("LAB_DOCS_CAPACITY_REACHED");
 return result;
}
async function decode(text:string,projectId:string):Promise<Image>{
 if(text.length>MAX_DOC+1)throw Error("LAB_DOCS_CAPACITY_REACHED");
 if(text.endsWith("\n"))text=text.slice(0,-1);
 if(text===emptyLabDocument(projectId))
  return {schema:MAGIC,projectId,generation:0,lastTx:"",rows:[]};
 const parts=text.split("\n");
 if(parts.length!==3||parts[0]!==MAGIC+" "+projectId||
  !/^[0-9a-f]{64}$/.test(parts[1])||!(/^[A-Za-z0-9+/]+={0,2}$/).test(parts[2]))
  throw Error("LAB_DOCS_WRONG_DOCUMENT_OR_FORMAT");
 const gz=Buffer.from(parts[2],"base64");
 if(await hash(gz)!==parts[1])throw Error("LAB_DOCS_HASH_MISMATCH");
 const image=JSON.parse(gunzipSync(gz,{maxOutputLength:MAX_PLAIN}).toString("utf8")) as Image;
 if(image.schema!==MAGIC||image.projectId!==projectId||!Number.isSafeInteger(image.generation)||
   image.generation<1||typeof image.lastTx!=="string"||!Array.isArray(image.rows))
  throw Error("LAB_DOCS_IMAGE_INVALID");
 validatePointers(image.archives);
 const keys=new Set<string>();
 for(const row of image.rows){
  if(!Array.isArray(row.key)||keyProject(row.key)!==projectId||
   typeof row.stamp!=="string"||keys.has(textKey(row.key)))throw Error("LAB_DOCS_ROW_INVALID");
  keys.add(textKey(row.key));unwire(row.value);
 }
 return image;
}
export function parseLabDocsMap(raw:string):Record<string,string>{
 const rows=JSON.parse(raw) as Record<string,string>;
 if(!rows||typeof rows!=="object"||Array.isArray(rows)||
   Object.keys(rows).length<1||Object.keys(rows).length>50||
   Object.entries(rows).some(([p,d])=>!ID.test(p)||["constructor","prototype","__proto__"].includes(p)||
     typeof d!=="string"||!DOC_ID.test(d))||
   new Set(Object.values(rows)).size!==Object.keys(rows).length)
  throw Error("LAB_DOCS_MAPPING_INVALID");
 return Object.assign(Object.create(null),rows);
}
export function parseLabDocsArchiveMap(raw:string,mapping:Record<string,string>):Record<string,string[]>{
 const parsed=JSON.parse(raw||"{}") as Record<string,string[]>;
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("LAB_DOCS_ARCHIVE_MAPPING_INVALID");
 const used=new Set(Object.values(mapping));
 for(const [project,docs] of Object.entries(parsed)){
  if(!Object.hasOwn(mapping,project)||!Array.isArray(docs)||docs.length>128)throw Error("LAB_DOCS_ARCHIVE_MAPPING_INVALID");
  for(const doc of docs){if(typeof doc!=="string"||!DOC_ID.test(doc)||used.has(doc))throw Error("LAB_DOCS_ARCHIVE_MAPPING_INVALID");used.add(doc);}
 }
 return Object.assign(Object.create(null),parsed);
}
const scope=new AsyncLocalStorage<Map<string,Promise<Loaded>>>();
export function withLabDocsScope<T>(work:()=>T):T{
 return scope.getStore()?work():scope.run(new Map(),work);
}
type Check={key:Deno.KvKey;versionstamp:string|null};
type Mutation={key:Deno.KvKey;value?:unknown;remove?:boolean};
export class GoogleDocsLabStorage implements LabStorage {
 readonly backend="google-docs" as const;
 readonly mapping:Record<string,string>;
 private archiveMapping:Record<string,string[]>;
 constructor(mapping:Record<string,string>,private transport:DocsTransport,private writable=true,archives:Record<string,string[]>={}){
  this.mapping=parseLabDocsMap(JSON.stringify(mapping));
  this.archiveMapping=parseLabDocsArchiveMap(JSON.stringify(archives),this.mapping);
 }
 private doc(projectId:string){
  const doc=this.mapping[projectId];
  if(!doc)throw Error("LAB_DOCS_PROJECT_NOT_CONFIGURED");
  return doc;
 }
 private async load(projectId:string,fresh=false):Promise<Loaded>{
  const doc=this.doc(projectId),cache=scope.getStore(),old=cache?.get(doc);
  if(!fresh&&old)return old;
  const p=this.transport.read(doc).then(async r=>({
   image:await decode(r.text,projectId),revision:r.revision,endIndex:r.endIndex,tabId:r.tabId,
  }));
  cache?.set(doc,p);
  try{return await p;}catch(e){if(cache?.get(doc)===p)cache?.delete(doc);throw e;}
 }
 private invalidate(projectId:string){scope.getStore()?.delete(this.doc(projectId));}
 async assertEmptyProject(projectId:string){
  const loaded=await this.load(projectId,true);
  if(loaded.image.rows.length||loaded.image.archives?.length)throw Error("BACKUP_DOCS_TARGET_NOT_EMPTY");
 }
 async assertEmptyArchiveSlots(projectId:string,fromSlot:number){
  const slots=this.archiveMapping[projectId]??[];
  for(let i=fromSlot;i<slots.length;i++){
   const loaded=await this.transport.read(slots[i]);
   if(clean(loaded.text)!==emptyLabArchiveDocument(projectId,i))throw Error("LAB_DOCS_ARCHIVE_SLOT_NOT_EMPTY");
  }
 }
 private archiveDoc(projectId:string,slot:number){
  const doc=this.archiveMapping[projectId]?.[slot];
  if(!doc)throw Error("LAB_DOCS_ARCHIVE_SLOT_NOT_CONFIGURED");
  return doc;
 }
 private async loadArchive(projectId:string,pointer:ArchivePointer):Promise<Row[]>{
  const doc=this.archiveDoc(projectId,pointer.slot),cache=scope.getStore(),key="archive:"+doc+":"+pointer.digest;
  let p=cache?.get(key);
  if(!p){
   p=this.transport.read(doc).then(async r=>{
    const value=clean(r.text),header=ARCHIVE_MAGIC+" "+projectId+" "+pointer.slot+"\n";
    if(!value.startsWith(header)||await hash(Buffer.from(value))!==pointer.digest)throw Error("LAB_DOCS_ARCHIVE_INTEGRITY");
    const image=await decode(MAGIC+" "+projectId+"\n"+value.slice(header.length),projectId);
    if(image.archives?.length||image.rows.length!==pointer.count||image.rows.some(row=>!archival(row.key))||
       await bloomFor(image.rows)!==pointer.bloom||
       JSON.stringify([...new Set(image.rows.map(row=>String(row.key[1])))].sort())!==JSON.stringify(pointer.kinds))
     throw Error("LAB_DOCS_ARCHIVE_INTEGRITY");
    return {image,revision:r.revision,endIndex:r.endIndex};
   });
   cache?.set(key,p);
  }
  try{return (await p).image.rows;}catch(e){cache?.delete(key);throw e;}
 }
 private async archivedRow(image:Image,key:Deno.KvKey){
  if(!archival(key))return undefined;
  for(const pointer of image.archives??[]){
   if(!await mayContain(pointer,key))continue;
   const row=(await this.loadArchive(image.projectId,pointer)).find(r=>textKey(r.key)===textKey(key));
   if(row)return row;
  }
  return undefined;
 }
 async get<T=unknown>(key:Deno.KvKey):Promise<Deno.KvEntryMaybe<T>>{
  const loaded=await this.load(keyProject(key));
  const row=loaded.image.rows.find(r=>textKey(r.key)===textKey(key))??await this.archivedRow(loaded.image,key);
  return row?{key,value:unwire(row.value) as T,versionstamp:row.stamp}:{key,value:null,versionstamp:null};
 }
 async *list<T=unknown>(selector:{prefix:Deno.KvKey},options:{limit?:number}={}){
  const prefix=selector.prefix;
  if(prefix.length&&prefix[0]!==ROOT)throw Error("LAB_DOCS_SCOPE_INVALID");
  const projectIds=prefix.length>=3?[keyProject(prefix)]:Object.keys(this.mapping).sort();
  const matches:Row[]=[];
  for(const id of projectIds){
   const image=(await this.load(id)).image;
   const accept=(r:Row)=>prefix.every((v,i)=>r.key[i]===v);
   matches.push(...image.rows.filter(accept));
   for(const p of image.archives??[]){
    if(prefix.length>=2&&!p.kinds.includes(String(prefix[1])))continue;
    matches.push(...(await this.loadArchive(id,p)).filter(accept));
   }
  }
  matches.sort((a,b)=>textKey(a.key).localeCompare(textKey(b.key)));
  for(const r of matches.slice(0,options.limit??matches.length))
   yield {key:r.key,value:unwire(r.value) as T,versionstamp:r.stamp};
 }
 async set(key:Deno.KvKey,value:unknown):Promise<Deno.KvCommitResult>{
  const result=await this.commit([], [{key,value}]);
  if(!result.ok)throw Error("LAB_REVISION_CONFLICT");
  return result;
 }
 atomic():LabAtomic{
  const checks:Check[]=[],mutations:Mutation[]=[];
  const tx:LabAtomic={
   check:(...c)=>{checks.push(...c);return tx;},
   set:(key,value)=>{mutations.push({key,value});return tx;},
   delete:(key)=>{mutations.push({key,remove:true});return tx;},
   commit:()=>this.commit(checks,mutations),
  };
  return tx;
 }
 // Copy history to a verified, write-once document BEFORE publishing its
 // pointer in the single head CAS. An orphan is not visible, and is never
 // overwritten. A concurrent writer can win the head CAS only once.
 private async publishArchive(image:Image,rows:Row[]):Promise<ArchivePointer>{
  const projectId=image.projectId,configured=this.archiveMapping[projectId]??[];
  const payload=await encode({schema:MAGIC,projectId,generation:1,lastTx:"archive",rows});
  const body=payload.slice((MAGIC+" "+projectId+"\n").length);
  const used=new Set((image.archives??[]).map(p=>p.slot));
  for(let slot=0;slot<configured.length;slot++){
   if(used.has(slot))continue;
   const doc=configured[slot],value=ARCHIVE_MAGIC+" "+projectId+" "+slot+"\n"+body;
   if(value.length>MAX_DOC)throw Error("LAB_DOCS_CAPACITY_REACHED");
   const before=await this.transport.read(doc);
   if(clean(before.text)!==value){
    if(clean(before.text)!==emptyLabArchiveDocument(projectId,slot))continue;
    try{await this.transport.replace(doc,before,value);}
    catch(e){
     const read=await this.transport.read(doc);
     if(clean(read.text)!==value){if(e instanceof DocsConflict)continue;throw Error("LAB_DOCS_ARCHIVE_WRITE_UNCERTAIN");}
    }
   }
   const pointer={slot,digest:await hash(Buffer.from(value)),bloom:await bloomFor(rows),count:rows.length,
    kinds:[...new Set(rows.map(r=>String(r.key[1])))].sort()};
   await this.loadArchive(projectId,pointer);
   return pointer;
  }
  throw Error("LAB_DOCS_ARCHIVE_SLOTS_EXHAUSTED");
 }
 private async rotate(image:Image):Promise<string>{
  if(!this.archiveMapping[image.projectId]?.length)return encode(image);
  for(;;){
   let text:string|undefined;
   try{text=await encode(image);}catch(e){if(!(e instanceof Error)||e.message!=="LAB_DOCS_CAPACITY_REACHED")throw e;}
   const candidates=image.rows.filter(r=>archival(r.key));
   if(text&&candidates.length<ARCHIVE_TRIGGER&&text.length<MAX_DOC*0.8)return text;
   if(!candidates.length){if(text)return text;throw Error("LAB_DOCS_CAPACITY_REACHED");}
   // A large event may require a smaller shard. No head changes on failure.
   let batch=candidates.slice(0,ARCHIVE_BATCH);
   for(;;){
    try{await encode({schema:MAGIC,projectId:image.projectId,generation:1,lastTx:"archive",rows:batch});break;}
    catch(e){if(!(e instanceof Error)||e.message!=="LAB_DOCS_CAPACITY_REACHED"||batch.length===1)throw e;batch=batch.slice(0,Math.ceil(batch.length/2));}
   }
   const pointer=await this.publishArchive(image,batch);
   image.archives=[...(image.archives??[]),pointer];
   const moved=new Set(batch.map(row=>textKey(row.key)));
   image.rows=image.rows.filter(row=>!moved.has(textKey(row.key)));
  }
 }
 private async commit(checks:Check[],mutations:Mutation[]):Promise<Deno.KvCommitResult|Deno.KvCommitError>{
  if(!this.writable)throw Error("LAB_DOCS_WRITES_DISABLED");
  const projects=new Set([...checks,...mutations].map(x=>keyProject(x.key)));
  if(projects.size!==1)throw Error("LAB_DOCS_CROSS_PROJECT_TRANSACTION");
  const projectId=[...projects][0],doc=this.doc(projectId);
  const base=await this.load(projectId);
  const rows=new Map(base.image.rows.map(r=>[textKey(r.key),r]));
  for(const c of checks){
   const row=rows.get(textKey(c.key))??await this.archivedRow(base.image,c.key);
   if((row?.stamp??null)!==c.versionstamp){this.invalidate(projectId);return {ok:false};}
  }
  const stamp=crypto.randomUUID();
  for(const m of mutations){
   const k=textKey(m.key);
   if(archival(m.key)&&await this.archivedRow(base.image,m.key))throw Error("LAB_DOCS_ARCHIVE_IMMUTABLE");
   if(m.remove)rows.delete(k);
   else rows.set(k,{key:[...m.key] as Key,stamp,value:wire(m.value)});
  }
  const image:Image={schema:MAGIC,projectId,generation:base.image.generation+1,
   lastTx:stamp,rows:[...rows.values()].sort((a,b)=>textKey(a.key).localeCompare(textKey(b.key))),
   ...(base.image.archives?{archives:[...base.image.archives]}:{})};
  const text=await this.rotate(image);
  try{
   await this.transport.replace(doc,{text:"",revision:base.revision,endIndex:base.endIndex,tabId:base.tabId},text);
  }catch(e){
   this.invalidate(projectId);
   if(e instanceof DocsConflict)return {ok:false};
   // The server might have applied an HTTP write whose acknowledgement was lost.
   // Confirm exact tx before returning success. Never replay a possibly applied write.
   let read:Loaded;
   try{read=await this.load(projectId,true);}catch{throw Error("LAB_DOCS_COMMIT_UNCERTAIN");}
   if(read.image.lastTx!==stamp){
    if(e instanceof DocsRateLimited&&read.revision===base.revision)throw Error("LAB_DOCS_RATE_LIMIT_RETRY_AFTER_READ");
    throw Error("LAB_DOCS_COMMIT_UNCERTAIN");
   }
   return {ok:true,versionstamp:stamp};
  }
  this.invalidate(projectId);
  // A positive HTTP response is a committed revision; subsequent reads reload it.
  return {ok:true,versionstamp:stamp};
 }
}

/** Fixed Google Docs API host; caller cannot direct auth to arbitrary URLs. */
export class GoogleDocsApiTransport implements DocsTransport {
 constructor(private token:()=>Promise<string>,private fetcher:typeof fetch=fetch,
  private wait:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))){}
 private async request(id:string,suffix:string,init:RequestInit={}){
  if(!DOC_ID.test(id))throw Error("LAB_DOCS_BAD_DOCUMENT_ID");
  return await this.fetcher("https://docs.googleapis.com/v1/documents/"+encodeURIComponent(id)+suffix,{
   ...init,headers:{Authorization:"Bearer "+await this.token(),"Content-Type":"application/json"},
  });
 }
 async read(id:string):Promise<DocsRead>{
  let r=await this.request(id,"?includeTabsContent=true");
  // Retry only reads. Writes are never automatically replayed on uncertain
  // outcomes. Limit latency even when a shared Google quota is exhausted.
  for(let attempt=0;attempt<2&&[429,502,503,504].includes(r.status);attempt++){
   const seconds=Number(r.headers.get("Retry-After")??"");
   const delay=Math.max(500*(2**attempt),Number.isFinite(seconds)?seconds*1000:0);
   if(delay>5000)break;
   await r.body?.cancel();
   await this.wait(delay);
   r=await this.request(id,"?includeTabsContent=true");
  }
  if(!r.ok)throw Error("LAB_DOCS_READ_HTTP_"+r.status);
  const d=await r.json() as {revisionId?:string;documentId?:string;tabs?:{
   tabProperties?:{tabId?:string};childTabs?:unknown[];documentTab?:{body?:{content?:{
    endIndex?:number;sectionBreak?:unknown;paragraph?:{elements?:{textRun?:{content?:string}}[]}
   }[]}}}[]};
  if(d.documentId!==id||!d.revisionId||d.tabs?.length!==1||d.tabs[0].childTabs?.length)
   throw Error("LAB_DOCS_DOCUMENT_STRUCTURE");
  const tab=d.tabs[0],parts=tab.documentTab?.body?.content??[];
  let text="";
  for(const part of parts){
   if(part.sectionBreak)continue;
   if(!part.paragraph)throw Error("LAB_DOCS_DOCUMENT_STRUCTURE");
   for(const e of part.paragraph.elements??[]){
    if(typeof e.textRun?.content!=="string")throw Error("LAB_DOCS_DOCUMENT_STRUCTURE");
    text+=e.textRun.content;
   }
  }
  const endIndex=parts.at(-1)?.endIndex;
  if(!Number.isSafeInteger(endIndex)||endIndex!==text.length+1||!tab.tabProperties?.tabId)
   throw Error("LAB_DOCS_DOCUMENT_STRUCTURE");
  return {text,revision:d.revisionId,endIndex:endIndex!,tabId:tab.tabProperties.tabId};
 }
 async replace(id:string,base:DocsRead,text:string){
  const tab=base.tabId?{tabId:base.tabId}:{};
  const requests:unknown[]=[];
  if(base.endIndex>2)requests.push({deleteContentRange:{range:{startIndex:1,endIndex:base.endIndex-1,...tab}}});
  requests.push({insertText:{location:{index:1,...tab},text}});
  const r=await this.request(id,":batchUpdate",{method:"POST",body:JSON.stringify({
   writeControl:{requiredRevisionId:base.revision},requests,
  })});
  if(r.ok)return;
  if(r.status===429)throw new DocsRateLimited("LAB_DOCS_RATE_LIMIT");
  // Docs commonly returns 400 for stale requiredRevisionId; distinguish it
  // from malformed requests by reading the current revision, not error text.
  if(r.status===400||r.status===409||r.status===412){
   const current=await this.read(id);
   if(current.revision!==base.revision)throw new DocsConflict("LAB_REVISION_CONFLICT");
  }
  throw Error("LAB_DOCS_WRITE_HTTP_"+r.status);
 }
}
