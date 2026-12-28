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
type Image={schema:typeof MAGIC;projectId:string;generation:number;lastTx:string;rows:Row[]};
type Loaded={image:Image;revision:string;endIndex:number;tabId?:string};
export type DocsRead={text:string;revision:string;endIndex:number;tabId?:string};
export interface DocsTransport {
 read(documentId:string):Promise<DocsRead>;
 replace(documentId:string,base:DocsRead,text:string):Promise<void>;
}
export class DocsConflict extends Error {}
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
const scope=new AsyncLocalStorage<Map<string,Promise<Loaded>>>();
export function withLabDocsScope<T>(work:()=>T):T{
 return scope.getStore()?work():scope.run(new Map(),work);
}
type Check={key:Deno.KvKey;versionstamp:string|null};
type Mutation={key:Deno.KvKey;value?:unknown;remove?:boolean};
export class GoogleDocsLabStorage implements LabStorage {
 readonly backend="google-docs" as const;
 readonly mapping:Record<string,string>;
 constructor(mapping:Record<string,string>,private transport:DocsTransport,private writable=true){
  this.mapping=parseLabDocsMap(JSON.stringify(mapping));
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
  if(loaded.image.rows.length)throw Error("BACKUP_DOCS_TARGET_NOT_EMPTY");
 }
 async get<T=unknown>(key:Deno.KvKey):Promise<Deno.KvEntryMaybe<T>>{
  const loaded=await this.load(keyProject(key));
  const row=loaded.image.rows.find(r=>textKey(r.key)===textKey(key));
  return row?{key,value:unwire(row.value) as T,versionstamp:row.stamp}:{key,value:null,versionstamp:null};
 }
 async *list<T=unknown>(selector:{prefix:Deno.KvKey},options:{limit?:number}={}){
  const prefix=selector.prefix;
  if(prefix.length&&prefix[0]!==ROOT)throw Error("LAB_DOCS_SCOPE_INVALID");
  const projectIds=prefix.length>=3?[keyProject(prefix)]:Object.keys(this.mapping).sort();
  const matches:Row[]=[];
  for(const id of projectIds){
   const image=(await this.load(id)).image;
   matches.push(...image.rows.filter(r=>prefix.every((v,i)=>r.key[i]===v)));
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
 private async commit(checks:Check[],mutations:Mutation[]):Promise<Deno.KvCommitResult|Deno.KvCommitError>{
  if(!this.writable)throw Error("LAB_DOCS_WRITES_DISABLED");
  const projects=new Set([...checks,...mutations].map(x=>keyProject(x.key)));
  if(projects.size!==1)throw Error("LAB_DOCS_CROSS_PROJECT_TRANSACTION");
  const projectId=[...projects][0],doc=this.doc(projectId);
  const base=await this.load(projectId);
  const rows=new Map(base.image.rows.map(r=>[textKey(r.key),r]));
  if(checks.some(c=>(rows.get(textKey(c.key))?.stamp??null)!==c.versionstamp)){
   this.invalidate(projectId);return {ok:false};
  }
  const stamp=crypto.randomUUID();
  for(const m of mutations){
   const k=textKey(m.key);
   if(m.remove)rows.delete(k);
   else rows.set(k,{key:[...m.key] as Key,stamp,value:wire(m.value)});
  }
  const image:Image={schema:MAGIC,projectId,generation:base.image.generation+1,
   lastTx:stamp,rows:[...rows.values()].sort((a,b)=>textKey(a.key).localeCompare(textKey(b.key)))};
  const text=await encode(image);
  try{
   await this.transport.replace(doc,{text:"",revision:base.revision,endIndex:base.endIndex,tabId:base.tabId},text);
  }catch(e){
   this.invalidate(projectId);
   if(e instanceof DocsConflict)return {ok:false};
   // The server might have applied an HTTP write whose acknowledgement was lost.
   // Confirm exact tx before returning success. Never replay a possibly applied write.
   let read:Loaded;
   try{read=await this.load(projectId,true);}catch{throw Error("LAB_DOCS_COMMIT_UNCERTAIN");}
   if(read.image.lastTx!==stamp)throw Error("LAB_DOCS_COMMIT_UNCERTAIN");
   return {ok:true,versionstamp:stamp};
  }
  this.invalidate(projectId);
  // A positive HTTP response is a committed revision; subsequent reads reload it.
  return {ok:true,versionstamp:stamp};
 }
}

/** Fixed Google Docs API host; caller cannot direct auth to arbitrary URLs. */
export class GoogleDocsApiTransport implements DocsTransport {
 constructor(private token:()=>Promise<string>,private fetcher:typeof fetch=fetch){}
 private async request(id:string,suffix:string,init:RequestInit={}){
  if(!DOC_ID.test(id))throw Error("LAB_DOCS_BAD_DOCUMENT_ID");
  return await this.fetcher("https://docs.googleapis.com/v1/documents/"+encodeURIComponent(id)+suffix,{
   ...init,headers:{Authorization:"Bearer "+await this.token(),"Content-Type":"application/json"},
  });
 }
 async read(id:string):Promise<DocsRead>{
  const r=await this.request(id,"?includeTabsContent=true");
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
  // Docs commonly returns 400 for stale requiredRevisionId; distinguish it
  // from malformed requests by reading the current revision, not error text.
  if(r.status===400||r.status===409||r.status===412){
   const current=await this.read(id);
   if(current.revision!==base.revision)throw new DocsConflict("LAB_REVISION_CONFLICT");
  }
  throw Error("LAB_DOCS_WRITE_HTTP_"+r.status);
 }
}
