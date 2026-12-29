import assert from "node:assert/strict";
import {GoogleDocsLabStorage,DocsConflict,emptyLabDocument,withLabDocsScope,type DocsRead,type DocsTransport,GoogleDocsApiTransport} from "../src/rpg_lab_v1/google_docs_storage.ts";
import {exportLabProjectBackup,restoreProjectBackupToDocs} from "../src/rpg_lab_v1/project_backup.ts";
const K=(project:string,key="main")=>["rpg-lab-v1","sessions",project,key] as const;
class Fake implements DocsTransport {
 docs=new Map<string,{text:string;rev:number}>();
 reads=0;writes=0;dropAck=false;
 add(id:string,project:string){this.docs.set(id,{text:emptyLabDocument(project),rev:1});}
 async read(id:string):Promise<DocsRead>{
  this.reads++;const d=this.docs.get(id)!;
  return {text:d.text+"\n",revision:String(d.rev),endIndex:d.text.length+2,tabId:"t.0"};
 }
 async replace(id:string,base:DocsRead,text:string){
  const cur=this.docs.get(id)!;
  if(String(cur.rev)!==base.revision)throw new DocsConflict();
  this.docs.set(id,{text,rev:cur.rev+1});this.writes++;
  if(this.dropAck){this.dropAck=false;throw Error("network_reset");}
 }
}
function setup(){
 const f=new Fake();f.add("doc-alphabet","alpha");f.add("doc-beta-test","beta");
 return {f,db:new GoogleDocsLabStorage({alpha:"doc-alphabet",beta:"doc-beta-test"},f)};
}
Deno.test("Google Docs atomic snapshot preserves binary, Unicode and journal; no KV",async()=>{
 const {f,db}=setup();const key=K("alpha");
 await withLabDocsScope(async()=>{
  const base=await db.get(key);assert.equal(base.versionstamp,null);
  assert.equal((await db.atomic().check(base).set(key,{value:"Сомния🌙",bytes:Uint8Array.of(0,255)}).set(["rpg-lab-v1","event_refs","alpha","main","e1"],{event:"e1"}).commit()).ok,true);
  const rec=await db.get<{value:string;bytes:Uint8Array}>(key);
  assert.equal(rec.value?.value,"Сомния🌙");assert.deepEqual(rec.value?.bytes,Uint8Array.of(0,255));
 });
 assert.equal(f.writes,1);assert.equal(f.reads,2);
});
Deno.test("Two concurrent writers cannot both commit at same revision",async()=>{
 const {f,db}=setup();let release!:()=>void;
 const gate=new Promise<void>(r=>release=r);
 let reads=0;
 const attempt=(value:number)=>withLabDocsScope(async()=>{
  const base=await db.get(K("alpha"));
  if(++reads===2)release();await gate;
  return db.atomic().check(base).set(K("alpha"),value).commit();
 });
 const result=await Promise.all([attempt(1),attempt(2)]);
 assert.equal(result.filter(x=>x.ok).length,1);assert.equal(f.writes,1);
});
Deno.test("Lost acknowledgment reconciles exact committed transaction, no duplicate",async()=>{
 const {f,db}=setup();f.dropAck=true;
 const done=await db.atomic().check({key:K("alpha"),versionstamp:null}).set(K("alpha"),{revision:1}).commit();
 assert.equal(done.ok,true);assert.equal(f.writes,1);
 assert.deepEqual((await db.get(K("alpha"))).value,{revision:1});
});
Deno.test("No access to Legacy or cross-project transaction; wrong marker rejected",async()=>{
 const {f,db}=setup();
 await assert.rejects(db.get(["legacy","Shura"]),/SCOPE_INVALID/);
 await assert.rejects(db.atomic().set(K("alpha"),1).set(K("beta"),2).commit(),/CROSS_PROJECT/);
 f.docs.get("doc-alphabet")!.text="unrelated personal document";
 await assert.rejects(db.get(K("alpha")),/WRONG_DOCUMENT/);assert.equal(f.writes,0);
});
Deno.test("Corruption detected before reading or mutating; read-only gate",async()=>{
 const {f,db}=setup();await db.set(K("alpha"),{revision:1});
 const doc=f.docs.get("doc-alphabet")!;doc.text=doc.text.replace(/\n[0-9a-f]{64}\n/,"\n"+"0".repeat(64)+"\n");
 await assert.rejects(db.get(K("alpha")),/HASH_MISMATCH/);
 const readOnly=new GoogleDocsLabStorage({beta:"doc-beta-test"},f,false);
 await assert.rejects(readOnly.set(K("beta"),1),/WRITES_DISABLED/);
 assert.equal(f.writes,1);
});
Deno.test("Google API uses requiredRevisionId and explicit tab, no delete final newline",async()=>{
 const calls:Request[]=[];
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const req=new Request(input,init);calls.push(req);
  if(req.method==="GET")return Response.json({documentId:"doc-alphabet",revisionId:"rev0",
   tabs:[{tabProperties:{tabId:"t.0"},documentTab:{body:{content:[{endIndex:1,sectionBreak:{}},{endIndex:6,paragraph:{elements:[{textRun:{content:"test\n"}}]}}]}}}]});
  return Response.json({documentId:"doc-alphabet"});
 };
 const api=new GoogleDocsApiTransport(async()=>"fake-token",fetcher as typeof fetch);
 const base=await api.read("doc-alphabet");await api.replace("doc-alphabet",base,"next");
 const body=await calls[1].json();assert.deepEqual(body.writeControl,{requiredRevisionId:"rev0"});
 assert.deepEqual(body.requests[0],{deleteContentRange:{range:{startIndex:1,endIndex:5,tabId:"t.0"}}});
});
Deno.test("300 durable transitions and reconnect, immutable event references",async()=>{
 const {f,db}=setup();const key=K("alpha");
 for(let i=1;i<=300;i++)await withLabDocsScope(async()=>{
  const old=await db.get<{revision:number}>(key);
  assert.equal(old.value?.revision??0,i-1);
  const ref=["rpg-lab-v1","event_refs","alpha","main","e"+i];
  const result=await db.atomic().check(old).check({key:ref,versionstamp:null})
    .set(key,{revision:i}).set(ref,{revision:i,summary:"ordinary event"}).commit();
  assert.equal(result.ok,true);
 });
 const fresh=new GoogleDocsLabStorage({alpha:"doc-alphabet"},f);
 assert.deepEqual((await fresh.get(key)).value,{revision:300});
 let count=0;for await(const _ of fresh.list({prefix:["rpg-lab-v1","event_refs","alpha","main"]}))count++;
 assert.equal(count,300);assert.equal(f.writes,300);
});
Deno.test("Copy isolated project as one commit; verify exact historical rows",async()=>{
 const {f,db}=setup();await db.set(["rpg-lab-v1","projects","alpha"],{revision:4,data:Uint8Array.of(1,2)});
 await db.set(K("alpha"),{revision:9});
 await db.set(K("beta"),{revision:77});
 const snap=await exportLabProjectBackup(db,"alpha","main");
 assert.equal(snap.entries.length,2);
 const dest=new Fake();dest.add("doc-alpha-new","alpha");
 const target=new GoogleDocsLabStorage({alpha:"doc-alpha-new"},dest);
 const result=await restoreProjectBackupToDocs(target,snap);
 assert.equal(result.verified,true);assert.equal(dest.writes,1);
 assert.deepEqual((await target.get(K("alpha"))).value,{revision:9});
 assert.deepEqual((await db.get(K("beta"))).value,{revision:77});
 await assert.rejects(restoreProjectBackupToDocs(target,snap),/TARGET_NOT_EMPTY/);
});

Deno.test("300 actual RPG Lab semantic turns with persisted archive and no KV",async()=>{
 const {commitLabCampaignEventInKv}=await import("../src/rpg_lab_v1/http.ts");
 const {encodeLabPack}=await import("../src/rpg_lab_v1/storage_codec.ts");
 const {encodeLabSession,decodeLabSession}=await import("../src/rpg_lab_v1/session_storage.ts");
 const {config}=await import("../src/config.ts");
 const {f,db}=setup(),key=K("alpha");
 const pack:import("../src/rpg_lab_v1/engine.ts").LabPack={
  schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",
  formulas:{fuel_cost:"-1"},resources:{fuel:{min:0,max:1000}},
  lootTables:{},prices:{},economy:{taxRate:0},locations:{port:{name:"Port",kind:"room",neighbors:{}}},
  npcProfiles:{crew:{name:"Crew",canonRef:"canon.crew",traits:["dutiful"],goals:["audit"],knownFacts:[]}},
  progression:{},actionRules:{flight:{maxCount:50,minutesPerUse:1,resourceFormulas:{fuel:"fuel_cost"}}},
  autonomyRules:{scheduled:[{id:"check",actorId:"crew",minute:1445,action:"Audit logs",outcome:"Logs reviewed.",privacy:"hidden"}]}
 };
 const session:import("../src/rpg_lab_v1/session.ts").LabSession={
  schema:"RPG_LAB_SESSION_V1",projectId:"alpha",sessionId:"main",gameClock:"D1 00:00",roleplayGuard:"strict",
  player:{resources:{fuel:1000},stats:{},inventory:{},locationId:"port"},discovered:["port"],npcs:{},events:[],worldEvents:[]};
 await db.atomic().set(["rpg-lab-v1","projects","alpha"],await encodeLabPack(pack,1))
  .set(key,await encodeLabSession(session,pack,1)).commit();
 const old=config.rpgLabAutonomous;config.rpgLabAutonomous=true;
 try{
  const before=f.writes;
  const draft={projectId:"alpha",sessionId:"main",expectedRevision:1,expectedPackRevision:1,
   event:{sourceRef:"turn1",time:"D1 00:06",kind:"player_turn",summary:"Preview flight.",knownBy:[],gmConfirmed:true as const,
    engineActions:[{ruleId:"flight",count:2}]}};
  const trial=await withLabDocsScope(()=>commitLabCampaignEventInKv(db,draft,undefined,true));
  assert.ok("prepared" in trial&&trial.prepared);
  assert.deepEqual(trial.resourceChanges,[{id:"fuel",before:1000,after:998}]);
  assert.equal(trial.revision,1);
  // Exercise the same hydrated bridge payload consumed by the live dispatcher.
  const {hydrateLabBridgeRequest}=await import("../src/rpg_lab_v1/bridge.ts");
  const {dispatchWorldV3Batch}=await import("../src/world_sim_v3/runtime_facade.ts");
  const hydrated=await hydrateLabBridgeRequest({expectedSaveId:"LAB-DOCS",jobs:[{
   id:"preview",operation:"world_review",payload:{rpgLabSessionV1:{projectId:"alpha",sessionId:"main",
    npcIds:[],prepareTurn:{expectedRevision:1,expectedPackRevision:1,event:draft.event}}}
  }]},async()=>({pack,revision:1}),undefined,async()=>({pack,packRevision:1,session,sessionRevision:1}),
  async(projectId,sessionId,expectedRevision,expectedPackRevision,event)=>withLabDocsScope(()=>
   commitLabCampaignEventInKv(db,{projectId,sessionId,expectedRevision,expectedPackRevision,event},undefined,true)));
  const dispatched=dispatchWorldV3Batch(hydrated,"LAB-DOCS");
  assert.equal(dispatched.results[0].result.ok,true);
  const preview=dispatched.results[0].result as {ok:true;value:{turnPreview:{prepared:boolean;resourceChanges:unknown}}};
  assert.equal(preview.value.turnPreview.prepared,true);
  assert.deepEqual(preview.value.turnPreview.resourceChanges,trial.resourceChanges);
  await assert.rejects(commitLabCampaignEventInKv(db,{...draft,expectedRevision:2},undefined,true),/REVISION_CONFLICT/);
  assert.equal(f.writes,before);
  for(let i=1;i<=300;i++){
   const h=Math.floor(i/60),m=i%60,clock="D1 "+String(h).padStart(2,"0")+":"+String(m).padStart(2,"0");
   const result=await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:i,
    expectedPackRevision:1,event:{sourceRef:"turn"+i,time:clock,kind:"player_turn",summary:"One minute of flight.",knownBy:[],gmConfirmed:true,
     engineActions:[{ruleId:"flight",count:1}]}}));
   assert.equal(result.revision,i+1);
  }
  const record=await db.get<import("../src/rpg_lab_v1/session_storage.ts").LabSessionStored>(key);
  const loaded=await decodeLabSession(record.value!,pack);
  assert.equal(loaded.player.resources.fuel,700);
  assert.equal(loaded.npcs.crew.decisions?.["schedule.check"].revision,1);
  assert.equal(loaded.events.length+(loaded.archivedEventCount??0),300);
  assert.equal(loaded.gameClock,"D1 05:00");
  assert.equal((await db.get(["rpg-lab-v1","event_refs","alpha","main","turn1"])).value!==null,true);
  await assert.rejects(commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:301,
   event:{sourceRef:"turn1",time:"D1 05:00",kind:"player_turn",summary:"Duplicate replay.",knownBy:[],gmConfirmed:true}}),/ALREADY_APPLIED/);
  assert.equal(f.writes,301);
 }finally{config.rpgLabAutonomous=old;}
});

Deno.test("Archive rotation preserves exact events, stamps, duplicate checks and isolation",async()=>{
 const {emptyLabArchiveDocument}=await import("../src/rpg_lab_v1/google_docs_storage.ts");
 const {f}=setup();const ids=["doc-alpha-archive-zero","doc-alpha-archive-one"];
 ids.forEach((id,i)=>f.docs.set(id,{text:emptyLabArchiveDocument("alpha",i),rev:1}));
 const db=new GoogleDocsLabStorage({alpha:"doc-alphabet",beta:"doc-beta-test"},f,true,{alpha:ids});
 const tx=db.atomic().set(K("alpha"),{revision:512});
 for(let i=0;i<512;i++)tx.set(["rpg-lab-v1","event_refs","alpha","main","e"+i],{i});
 const done=await tx.commit();assert.equal(done.ok,true);assert.equal(f.writes,2);
 const fresh=new GoogleDocsLabStorage({alpha:"doc-alphabet"},f,true,{alpha:ids});
 let n=0;for await(const r of fresh.list<{i:number}>({prefix:["rpg-lab-v1","event_refs","alpha","main"]})){
  assert.equal(r.versionstamp,done.ok?done.versionstamp:null);n++;
 }
 assert.equal(n,512);
 const ref=["rpg-lab-v1","event_refs","alpha","main","e0"];
 assert.deepEqual((await fresh.get(ref)).value,{i:0});
 assert.equal((await fresh.atomic().check({key:ref,versionstamp:null}).set(ref,{i:999}).commit()).ok,false);
 await assert.rejects(fresh.set(ref,{i:999}),/ARCHIVE_IMMUTABLE/);
 assert.equal((await fresh.get<{revision:number}>(K("alpha"))).value?.revision??0,512);
 const archive=f.docs.get(ids[0])!;archive.text=archive.text.replace(/\n[0-9a-f]{64}\n/,"\n"+"0".repeat(64)+"\n");
 await assert.rejects(fresh.get(ref),/ARCHIVE_INTEGRITY/);
});
Deno.test("Unpublished archive written before failed head CAS stays unreachable; retry reuses only identical orphan",async()=>{
 const {emptyLabArchiveDocument}=await import("../src/rpg_lab_v1/google_docs_storage.ts");
 const f=new Fake();f.add("doc-alphabet","alpha");
 const slot="doc-alpha-archive-zero";f.docs.set(slot,{text:emptyLabArchiveDocument("alpha",0),rev:1});
 const original=f.replace.bind(f);let conflict=true;
 f.replace=async(id,base,text)=>{if(id==="doc-alphabet"&&conflict){conflict=false;throw new DocsConflict();}await original(id,base,text);};
 const db=new GoogleDocsLabStorage({alpha:"doc-alphabet"},f,true,{alpha:[slot]});
 const tx=db.atomic().set(K("alpha"),{revision:1});
 for(let i=0;i<512;i++)tx.set(["rpg-lab-v1","event_refs","alpha","main","e"+i],{i});
 assert.equal((await tx.commit()).ok,false);
 assert.equal(f.writes,1);assert.equal((await db.get(K("alpha"))).value,null);
 assert.equal((await db.get(["rpg-lab-v1","event_refs","alpha","main","e0"])).value,null);
 await db.assertEmptyProject("alpha");
 // A different archive is not allowed to overwrite the orphan.
 const retry=db.atomic().set(K("alpha"),{revision:2});
 for(let i=0;i<512;i++)retry.set(["rpg-lab-v1","event_refs","alpha","main","x"+i],{i});
 await assert.rejects(retry.commit(),/SLOTS_EXHAUSTED/);
 assert.equal((await db.get(K("alpha"))).value,null);assert.equal(f.writes,1);
});
Deno.test("Long semantic play rotates memories without losing private or prior evidence",async()=>{
 const {emptyLabArchiveDocument}=await import("../src/rpg_lab_v1/google_docs_storage.ts");
 const {commitLabCampaignEventInKv}=await import("../src/rpg_lab_v1/http.ts");
 const {encodeLabPack}=await import("../src/rpg_lab_v1/storage_codec.ts");
 const {encodeLabSession,decodeLabSession}=await import("../src/rpg_lab_v1/session_storage.ts");
 const {readArchivedNpcMemories}=await import("../src/rpg_lab_v1/npc_memory_archive.ts");
 const {reviewLabSessionMemory}=await import("../src/rpg_lab_v1/memory_view.ts");
 const {f}=setup();const slots=Array.from({length:8},(_,i)=>"doc-alpha-archive-"+i);
 slots.forEach((id,i)=>f.docs.set(id,{text:emptyLabArchiveDocument("alpha",i),rev:1}));
 const db=new GoogleDocsLabStorage({alpha:"doc-alphabet"},f,true,{alpha:slots});
 const pack:import("../src/rpg_lab_v1/engine.ts").LabPack={
  schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",
  formulas:{},resources:{},lootTables:{},prices:{},economy:{taxRate:0},
  locations:{port:{name:"Port",kind:"room",neighbors:{}}},
  npcProfiles:{crew:{name:"Crew",canonRef:"canon.crew",traits:["dutiful"],goals:["audit"],knownFacts:[]},other:{name:"Other",canonRef:"canon.other",traits:["curious"],goals:["work"],knownFacts:[]}},
  progression:{}};
 const session:import("../src/rpg_lab_v1/session.ts").LabSession={
  schema:"RPG_LAB_SESSION_V1",projectId:"alpha",sessionId:"main",gameClock:"D1 00:00:00",
  player:{resources:{},stats:{},inventory:{},locationId:"port"},discovered:["port"],npcs:{},events:[]};
 const headKey=K("alpha");
 await db.atomic().set(["rpg-lab-v1","projects","alpha"],await encodeLabPack(pack,1)).set(headKey,await encodeLabSession(session,pack,1)).commit();
 for(let i=1;i<=525;i++){
  const h="00",m=String(Math.floor(i/60)).padStart(2,"0"),sec=String(i%60).padStart(2,"0"),time="D1 "+h+":"+m+":"+sec;
  await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:i,
   event:{sourceRef:"e"+i,time,kind:"player_turn",summary:"Observation "+i,knownBy:["crew"],gmConfirmed:true,
    observations:[{npcId:"crew",channel:"seen",perceivedFact:i===1?"Unique private clue":"Observation "+i,learnedAt:time,confidence:"certain",salience:"ordinary",privacy:"private"}]}}));
 }
 const read=await db.get<import("../src/rpg_lab_v1/session_storage.ts").LabSessionStored>(headKey);
 const live=await decodeLabSession(read.value!,pack);
 const archived=await readArchivedNpcMemories(db,live,["crew","other"]);
 assert.equal(new Set([...live.npcs.crew.memories,...archived.crew].map(m=>m.sourceRef)).size,525);
 assert.equal(archived.other.length,0);assert.ok(live.npcs.crew.memories.length<384);
 assert.equal(reviewLabSessionMemory(pack,live,{npcIds:["crew"],query:"Unique private clue"},archived).npcSummaries[0].matchingMemoryCount,0);
 assert.equal(reviewLabSessionMemory(pack,live,{npcIds:["crew"],includePrivate:true,query:"Unique private clue"},archived).npcSummaries[0].matchingMemoryCount,1);
 const result=await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:526,
  event:{sourceRef:"e526",time:"D1 00:08:46",kind:"player_turn",summary:"Old clue referenced",knownBy:["crew"],gmConfirmed:true,
   npcDecisionChanges:[{npcId:"crew",subjectId:"clue",stance:"accept",reason:"The original personal observation remains valid.",evidenceRefs:["e1"],privacy:"private"}]}}));
 assert.equal(result.revision,527);
 assert.ok(f.writes>527); // actual external archive documents were used
});

Deno.test("Google Docs 429 reads retry with bounded delay; write is never silently replayed",async()=>{
 const waits:number[]=[],methods:string[]=[];
 const fetcher=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const req=new Request(input,init);methods.push(req.method);
  if(req.method==="POST")return new Response("",{status:429});
  if(methods.length===1)return new Response("",{status:429,headers:{"Retry-After":"1"}});
  return Response.json({documentId:"doc-alphabet",revisionId:"rev0",
   tabs:[{tabProperties:{tabId:"t.0"},documentTab:{body:{content:[{endIndex:1,sectionBreak:{}},{endIndex:6,paragraph:{elements:[{textRun:{content:"test\n"}}]}}]}}}]});
 };
 const api=new GoogleDocsApiTransport(async()=>"fake-token",fetcher as typeof fetch,async ms=>{waits.push(ms);});
 const base=await api.read("doc-alphabet");assert.deepEqual(waits,[1000]);
 await assert.rejects(api.replace("doc-alphabet",base,"next"),/RATE_LIMIT/);
 assert.deepEqual(methods,["GET","GET","POST"]);
});

Deno.test("Explicit external Docs checkpoint import is atomic and refuses stale source, incomplete coverage and duplicate import",async()=>{
 const {importReconciledCheckpoint,checkpointTextHash,CHECKPOINT_SECTIONS}=await import("../src/rpg_lab_v1/checkpoint_import.ts");
 const {f,db}=setup(),sourceId="source-document-001",bundleId="bundle-document-001";
 const pack:import("../src/rpg_lab_v1/engine.ts").LabPack={
  schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",formulas:{},resources:{fuel:{min:0,max:1000}},
  lootTables:{},prices:{},economy:{taxRate:0},locations:{port:{name:"Port",kind:"room",neighbors:{}}},npcProfiles:{},progression:{}};
 const session:import("../src/rpg_lab_v1/session.ts").LabSession={
  schema:"RPG_LAB_SESSION_V1",projectId:"alpha",sessionId:"main",gameClock:"742.198 10:34:12.123",roleplayGuard:"strict",
  player:{resources:{fuel:887.5},stats:{},inventory:{},locationId:"port"},discovered:["port"],npcs:{},
  events:[{sourceRef:"T0300",summary:"Existing saved scene.",time:"742.198 10:34:12.123",knownBy:[]}],worldEvents:[]};
 const source="frozen journal: fuel 887.5",sources=[{documentId:sourceId,sha256:await checkpointTextHash(source),sections:[...CHECKPOINT_SECTIONS]}];
 const b={schema:"LAB_RECONCILED_CHECKPOINT_V1",projectId:"alpha",sessionId:"main",checkpointRef:"T0300",sources,unresolved:[],pack,session,
  historicalSourceRefs:["T0001","T0300"]};
 let raw=JSON.stringify(b),current=source;
 const reader=async(id:string)=>id===bundleId?raw:current;
 const run=async(commit:boolean)=>importReconciledCheckpoint(db,"alpha",bundleId,await checkpointTextHash(raw),reader,commit);
 current+=" changed";await assert.rejects(run(true),/SOURCE_CHANGED/);assert.equal(f.writes,0);current=source;
 raw=JSON.stringify({...b,unresolved:["inventory"]});await assert.rejects(run(true),/INCOMPLETE/);assert.equal(f.writes,0);
 raw=JSON.stringify({...b,sources:[{...sources[0],sections:["history"]}]});await assert.rejects(run(true),/SECTIONS_UNVERIFIED/);
 raw=JSON.stringify(b);
 assert.equal((await run(false)).imported,false);assert.equal(f.writes,0);
 const result=await run(true);assert.equal(result.imported,true);assert.equal(result.gameClock,session.gameClock);assert.equal(f.writes,1);
 const ref=await db.get<{event:{gmConfirmed:boolean};importedHistory:boolean}>(["rpg-lab-v1","event_refs","alpha","main","T0001"]);
 assert.equal(ref.value?.importedHistory,true);assert.equal(ref.value?.event.gmConfirmed,false);
 const {commitLabCampaignEventInKv}=await import("../src/rpg_lab_v1/http.ts");
 await assert.rejects(commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:1,
  event:{sourceRef:"T0001",time:session.gameClock,kind:"player_turn",summary:"Replay",knownBy:[],gmConfirmed:true}}),/ALREADY_APPLIED/);
 await assert.rejects(run(true),/TARGET_NOT_EMPTY/);assert.equal(f.writes,1);
});
Deno.test("Staging Docs probe uses CAS and verifies cleanup, never touches live campaigns",async()=>{
 const {proveLabDocsStorage}=await import("../src/rpg_lab_v1/docs_probe.ts");
 const f=new Fake();f.add("doc-stage-001","labcore-stage");f.add("doc-alpha-001","alpha");
 const db=new GoogleDocsLabStorage({"labcore-stage":"doc-stage-001",alpha:"doc-alpha-001"},f);
 const proof=await proveLabDocsStorage(db);assert.equal(proof.cleanupVerified,true);assert.equal(f.writes,3);
 assert.equal(f.docs.get("doc-alpha-001")!.rev,1);
 await db.set(["rpg-lab-v1","projects","labcore-stage"],{real:false});
 await assert.rejects(proveLabDocsStorage(db),/TARGET_NOT_EMPTY/);
});

Deno.test("Docs stores valid large world packs without the legacy per-value KV gzip ceiling",async()=>{
 const {encodeLabPack,decodeLabPack}=await import("../src/rpg_lab_v1/storage_codec.ts");
 const {f,db}=setup(),locations:import("../src/rpg_lab_v1/engine.ts").LabPack["locations"]={};
 for(let i=0;i<140;i++){
  const description=Array.from({length:26},()=>crypto.randomUUID()).join(" ");
  locations["p"+i]={name:"Place "+i,kind:"room",description,neighbors:{}};
 }
 const pack:import("../src/rpg_lab_v1/engine.ts").LabPack={
  schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",formulas:{},resources:{},lootTables:{},prices:{},
  economy:{taxRate:0},locations,npcProfiles:{},progression:{}};
 await assert.rejects(encodeLabPack(pack,1),/CODEC_LIMIT/);
 const stored=await encodeLabPack(pack,1,true);assert.ok(stored.pack);
 await db.set(["rpg-lab-v1","projects","alpha"],stored);
 const got=await db.get<import("../src/rpg_lab_v1/storage_codec.ts").LabStored>(["rpg-lab-v1","projects","alpha"]);
 assert.deepEqual(await decodeLabPack(got.value!),pack);assert.equal(f.writes,1);
});

Deno.test("Private control manifest: pinned stage, explicit complete plan, preview isolation",async()=>{
 const {parseControlManifest,managedProduction}=await import("../src/rpg_lab_v1/runtime_control_manifest.ts");
 const {checkpointTextHash}=await import("../src/rpg_lab_v1/checkpoint_import.ts");
 const base={schema:"RPG_LAB_RUNTIME_CONTROL_V1",generation:1,phase:"prepare",
  stage:{head:"doc-stage-001",archives:[]},projects:{},archives:{},kvProjects:[],checkpoints:[],requiredNarrativeProjects:["alpha"],freezeNotBefore:null};
 const hash=await checkpointTextHash(base.stage.head);
 assert.equal((await parseControlManifest(JSON.stringify(base),hash)).phase,"prepare");
 await assert.rejects(parseControlManifest(JSON.stringify({...base,stage:{head:"doc-wrong-001",archives:[]}}),hash),/CONTROL_INVALID/);
 await assert.rejects(parseControlManifest(JSON.stringify({...base,phase:"freeze"}),hash),/PLAN_INCOMPLETE/);
 assert.equal(managedProduction("production","true"),true);
 assert.equal(managedProduction("preview/xyz","true"),false);
 assert.equal(managedProduction("git-branch/main","true"),false);
 assert.equal(managedProduction("production",""),false);
});
Deno.test("Managed control proves actual storage interface, copies pack-only KV, gates freeze, and never falls back after activation",async()=>{
 const {ManagedRuntimeControl}=await import("../src/rpg_lab_v1/runtime_control.ts");
 const {parseControlManifest}=await import("../src/rpg_lab_v1/runtime_control_manifest.ts");
 const {checkpointTextHash}=await import("../src/rpg_lab_v1/checkpoint_import.ts");
 const f=new Fake();f.add("doc-stage-001","labcore-stage");f.add("doc-alpha-target","alpha");f.add("doc-legacy-one","alpha");
 const stage=new GoogleDocsLabStorage({"labcore-stage":"doc-stage-001"},f);
 const target=new GoogleDocsLabStorage({alpha:"doc-alpha-target"},f);
 const source=new GoogleDocsLabStorage({alpha:"doc-legacy-one"},f);
 await source.set(["rpg-lab-v1","projects","alpha"],{revision:3,data:"complete existing pack"});
 await source.set(["rpg-lab-v1","event_refs","alpha","history","event1"],{revision:2,data:"old"});
 let now=Date.now(),opens=0,broken=false;
 let manifest:import("../src/rpg_lab_v1/runtime_control_manifest.ts").ControlManifest={
  schema:"RPG_LAB_RUNTIME_CONTROL_V1",generation:1,phase:"prepare",stage:{head:"doc-stage-001",archives:[]},
  projects:{alpha:"doc-alpha-target"},archives:{},kvProjects:[{projectId:"alpha",packRevision:3,sessions:[]}],
  checkpoints:[],requiredNarrativeProjects:[],freezeNotBefore:null};
 const pin=await checkpointTextHash(manifest.stage.head);
 const c=new ManagedRuntimeControl({load:async()=>{if(broken)throw Error("LAB_CONTROL_DRIVE_HTTP_429");
  return parseControlManifest(JSON.stringify(manifest),pin)},stage:()=>stage,project:()=>target,
  openLegacy:async()=>{opens++;return {db:source,close:()=>{}}},source:async()=>"",now:()=>now,writesAllowed:()=>true});
 await c.tick();
 assert.equal((await c.overlay()).runtimeMaintenance,false);
 assert.equal((await c.overlay()).runtimeControl?.stageVerified,true);
 assert.equal((await target.get(["rpg-lab-v1","projects","alpha"])).value,null);
 manifest={...manifest,generation:2,phase:"freeze",freezeNotBefore:new Date(now).toISOString()};
 now+=6000;assert.equal((await c.overlay()).runtimeMaintenance,true);await c.tick();
 assert.equal((await target.get(["rpg-lab-v1","projects","alpha"])).value,null);
 now+=121000;await c.tick();
 assert.deepEqual((await target.get(["rpg-lab-v1","projects","alpha"])).value,{revision:3,data:"complete existing pack"});
 assert.equal((await c.overlay()).runtimeControl?.readyToActivate,true);
 assert.equal((await c.overlay()).runtimeMaintenance,true);
 manifest={...manifest,generation:3,phase:"active"};now+=6000;
 const a=await c.overlay();assert.equal(a.rpgLabStorage,"google-docs");assert.equal(a.legacyRuntimeDisabled,true);assert.equal(a.runtimeMaintenance,false);
 const before=opens;await c.tick();assert.equal(opens,before);
 manifest={...manifest,generation:4,phase:"prepare"};now+=6000;
 assert.equal((await c.overlay()).runtimeMaintenance,true);await c.tick();assert.equal(opens,before);
 broken=true;now+=6000;const b=await c.overlay();assert.equal(b.runtimeMaintenance,true);assert.equal(b.allowWrites,false);
});
Deno.test("Control overlays are isolated between concurrent requests and never mutate base config",async()=>{
 const {withRuntimeControl}=await import("../src/runtime_control_scope.ts");
 const {config}=await import("../src/config.ts");
 const before=config.rpgLabStorage;
 await Promise.all([
  withRuntimeControl({runtimeMaintenance:false,runtimeControl:{phase:"active"},rpgLabStorage:"google-docs"},async()=>{
   await Promise.resolve();assert.equal(config.rpgLabStorage,"google-docs");assert.equal(config.runtimeControl?.phase,"active");
  }),
  withRuntimeControl({runtimeMaintenance:true,runtimeControl:{phase:"freeze"},allowWrites:false},async()=>{
   await Promise.resolve();assert.equal(config.rpgLabStorage,before);assert.equal(config.runtimeMaintenance,true);assert.equal(config.allowWrites,false);
  })
 ]);
 assert.equal(config.rpgLabStorage,before);assert.equal(config.runtimeControl,null);
});

Deno.test("Stage-only semantic playtest resumes on actual Docs interface; cumulative evidence, remote reports, independent executed work",async()=>{
 const {advanceStagePlaytest,STAGE_TEST_TURNS,stagePlaytestKey}=await import("../src/rpg_lab_v1/stage_playtest.ts");
 const f=new Fake();f.add("doc-stage-001","labcore-stage");
 const stage=new GoogleDocsLabStorage({"labcore-stage":"doc-stage-001"},f);
 f.add("doc-untouched-001","alpha");
 const unrelated=new GoogleDocsLabStorage({alpha:"doc-untouched-001"},f);
 await unrelated.set(K("alpha"),{revision:91,untouched:true});
 for(let i=0;i<STAGE_TEST_TURNS;i+=3){
  const fresh=new GoogleDocsLabStorage({"labcore-stage":"doc-stage-001"},f);
  const proof=await advanceStagePlaytest(fresh,3);
  assert.equal(proof.turns,Math.min(i+3,STAGE_TEST_TURNS));
 }
 const result=await advanceStagePlaytest(stage,3);
 assert.equal(result.passed,true);assert.equal(result.projectStatus,"completed");
 assert.equal(result.reportedOrigins,3);assert.equal(result.escalations,1);assert.equal(result.secretLeaked,false);
 assert.deepEqual((await stage.get(stagePlaytestKey)).value,result);
 assert.deepEqual((await unrelated.get(K("alpha"))).value,{revision:91,untouched:true});
 const writes=f.writes;await advanceStagePlaytest(stage,3);assert.equal(f.writes,writes);
});

Deno.test("Retired KV projects must be explicit, cannot overlap targets or require a narrative import",async()=>{
 const {parseControlManifest}=await import("../src/rpg_lab_v1/runtime_control_manifest.ts");
 const {checkpointTextHash}=await import("../src/rpg_lab_v1/checkpoint_import.ts");
 const stage={head:"doc-stage-001",archives:[]};
 const m={schema:"RPG_LAB_RUNTIME_CONTROL_V1",generation:2,phase:"freeze",
  stage,projects:{alpha:"doc-alpha-target"},archives:{},kvProjects:[{projectId:"alpha",packRevision:3,sessions:[]}],
  retiredKvProjects:[{projectId:"closed_campaign",packRevision:2,sessions:[{sessionId:"main",revision:42}]}],
  checkpoints:[],requiredNarrativeProjects:[],freezeNotBefore:"2026-12-28T00:00:00Z",playtest:true};
 const hash=await checkpointTextHash(stage.head);
 assert.equal((await parseControlManifest(JSON.stringify(m),hash)).retiredKvProjects?.length,1);
 await assert.rejects(parseControlManifest(JSON.stringify({...m,retiredKvProjects:m.kvProjects}),hash),/PLAN_INVALID|DUPLICATE/);
 await assert.rejects(parseControlManifest(JSON.stringify({...m,requiredNarrativeProjects:["closed_campaign"]}),hash),/PLAN_INCOMPLETE/);
});

Deno.test("More than 256 independent world actions survive a Docs journal rotation",async()=>{
 const {commitLabCampaignEventInKv}=await import("../src/rpg_lab_v1/http.ts");
 const {encodeLabPack}=await import("../src/rpg_lab_v1/storage_codec.ts");
 const {encodeLabSession,decodeLabSession}=await import("../src/rpg_lab_v1/session_storage.ts");
 const {emptyLabArchiveDocument}=await import("../src/rpg_lab_v1/google_docs_storage.ts");
 const {f}=setup();const slots=Array.from({length:4},(_,i)=>"doc-alpha-world-archive-"+i);
 slots.forEach((id,i)=>f.docs.set(id,{text:emptyLabArchiveDocument("alpha",i),rev:1}));
 const db=new GoogleDocsLabStorage({alpha:"doc-alphabet"},f,true,{alpha:slots});
 const pack:import("../src/rpg_lab_v1/engine.ts").LabPack={
  schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",formulas:{},resources:{},lootTables:{},prices:{},
  economy:{taxRate:0},locations:{port:{name:"Port",kind:"room",neighbors:{}}},
  npcProfiles:{crew:{name:"Crew",canonRef:"canon.crew",traits:["dutiful"],goals:["audit"],knownFacts:[]}},progression:{}};
 const session:import("../src/rpg_lab_v1/session.ts").LabSession={schema:"RPG_LAB_SESSION_V1",projectId:"alpha",sessionId:"main",
  gameClock:"D1 00:00",player:{resources:{},stats:{},inventory:{},locationId:"port"},discovered:["port"],npcs:{},events:[],worldEvents:[]};
 await db.atomic().set(["rpg-lab-v1","projects","alpha"],await encodeLabPack(pack,1,true)).set(K("alpha"),await encodeLabSession(session,pack,1,true)).commit();
 // 24 turns * 12 independent actions yields 288 entries; no artificial GM
 // reminders are needed to preserve the oldest executed actions.
 for(let i=1;i<=24;i++)await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:"alpha",sessionId:"main",expectedRevision:i,
  event:{sourceRef:"turn"+i,time:"D1 00:"+String(i).padStart(2,"0"),kind:"player_turn",summary:"Time passed.",knownBy:[],gmConfirmed:true,
   worldActions:Array.from({length:12},(_,j)=>({npcId:"crew",action:"Audit "+i+"-"+j,outcome:"Recorded.",privacy:"hidden" as const}))}}));
 const loaded=await decodeLabSession((await db.get<import("../src/rpg_lab_v1/session_storage.ts").LabSessionStored>(K("alpha"))).value!,pack);
 let count=loaded.worldEvents?.length??0;
 for await(const row of db.list<NonNullable<typeof loaded.worldEvents>>({prefix:["rpg-lab-v1","world_event_archive","alpha","main"]}))count+=row.value.length;
 assert.equal(count,288);assert.ok(loaded.worldEvents!.length<256);
});

Deno.test("Stage6 new Docs project: archive both registries, chronological long jump, profile policy, no secret or duplicate",async()=>{
 const {advanceStage6Playtest,STAGE6_PROJECT}=await import("../src/rpg_lab_v1/stage6_playtest.ts");
 const {emptyLabArchiveDocument}=await import("../src/rpg_lab_v1/google_docs_storage.ts");
 const f=new Fake();const doc="doc-stage6-head-001";f.add(doc,STAGE6_PROJECT);
 const slots=Array.from({length:6},(_,i)=>"doc-stage6-archive-"+i);
 slots.forEach((id,i)=>f.docs.set(id,{text:emptyLabArchiveDocument(STAGE6_PROJECT,i),rev:1}));
 const fresh=()=>new GoogleDocsLabStorage({[STAGE6_PROJECT]:doc},f,true,{[STAGE6_PROJECT]:slots});
 const partial=await advanceStage6Playtest(fresh(),2);
 assert.equal(partial.turns,2);assert.ok(partial.archivedFacts>0);assert.ok(partial.archivedProjects>0);
 const proof=await advanceStage6Playtest(fresh(),2);
 assert.equal(proof.passed,true);assert.equal(proof.fuel,92);assert.equal(proof.privateLeak,false);
 assert.equal(proof.duplicateRejected,true);assert.equal(proof.terminalReuseRejected,true);assert.ok(proof.assessmentsCompleted>=2);
 assert.ok(proof.timelineTicks>=3);assert.equal(proof.correctionVerified,true);
});

Deno.test("Stage6 control requires Docs before proof, exposes only verified append-only routes and leaves legacy untouched",async()=>{
 const {ManagedRuntimeControl}=await import("../src/rpg_lab_v1/runtime_control.ts");
 const {advanceStagePlaytest,STAGE_TEST_TURNS}=await import("../src/rpg_lab_v1/stage_playtest.ts");
 const {STAGE6_PROJECT}=await import("../src/rpg_lab_v1/stage6_playtest.ts");
 const {parseControlManifest}=await import("../src/rpg_lab_v1/runtime_control_manifest.ts");
 const {checkpointTextHash}=await import("../src/rpg_lab_v1/checkpoint_import.ts");
 const f=new Fake();f.add("doc-stage-001","labcore-stage");f.add("doc-stage6-head-001",STAGE6_PROJECT);f.add("doc-new-001","new-world");
 f.add("doc-legacy-one","alpha");
 const stage=new GoogleDocsLabStorage({"labcore-stage":"doc-stage-001"},f);
 const target=new GoogleDocsLabStorage({[STAGE6_PROJECT]:"doc-stage6-head-001"},f);
 const empty=new GoogleDocsLabStorage({"new-world":"doc-new-001"},f);
 const source=new GoogleDocsLabStorage({alpha:"doc-legacy-one"},f);
 await source.set(["rpg-lab-v1","projects","alpha"],{revision:91});
 let manifest:import("../src/rpg_lab_v1/runtime_control_manifest.ts").ControlManifest={
  schema:"RPG_LAB_RUNTIME_CONTROL_V1",generation:3,phase:"prepare",stage:{head:"doc-stage-001",archives:[]},
  projects:{},archives:{},kvProjects:[],checkpoints:[],requiredNarrativeProjects:[],freezeNotBefore:null,playtest:true,
  docsForNewCampaigns:true,stage6Playtest:true,newProjects:{[STAGE6_PROJECT]:"doc-stage6-head-001","new-world":"doc-new-001"}};
 const pin=await checkpointTextHash(manifest.stage.head);
 const c=new ManagedRuntimeControl({load:()=>parseControlManifest(JSON.stringify(manifest),pin),stage:()=>stage,
  project:(_,id)=>id===STAGE6_PROJECT?target:empty,openLegacy:async()=>({db:source,close:()=>{}}),source:async()=>"",now:()=>Date.now(),writesAllowed:()=>true});
 await c.tick();
 for(let i=0;i<STAGE_TEST_TURNS;i+=3)await advanceStagePlaytest(stage,3);
 await c.tick();let o=await c.overlay();
 assert.equal(o.rpgLabRequireDocsForNew,true);assert.equal(o.runtimeControl?.newDocsReady,false);
 assert.equal(o.rpgLabNewDocsMap,"{}");
 await c.tick();o=await c.overlay();
 assert.equal(o.runtimeControl?.newDocsReady,true);
 assert.deepEqual(JSON.parse(o.rpgLabNewDocsMap!),manifest.newProjects);
 assert.equal(o.runtimeMaintenance,false);
 assert.equal((await empty.get(["rpg-lab-v1","projects","new-world"])).value,null);
 assert.deepEqual((await source.get(["rpg-lab-v1","projects","alpha"])).value,{revision:91});
 manifest={...manifest,generation:4,newProjects:{...manifest.newProjects,"new-world":"doc-replacement-001"}};
 await c.tick();assert.equal((await c.overlay()).runtimeMaintenance,true);
});

Deno.test("Stage6 roleplay preview bounds forecast without rejecting long time jumps and shows committed world activity",async()=>{
 const {stage6Fixture}=await import("../src/rpg_lab_v1/stage6_playtest.ts");
 const {readLabRoleplayScene}=await import("../src/rpg_lab_v1/roleplay_adapter.ts");
 const {pack,session}=stage6Fixture();
 session.worldEvents=[{sourceRef:"audit01",time:"D1 00:00",npcId:"clerk",action:"Audit",outcome:"Filed an attributed notice.",privacy:"hidden"}];
 const view=await readLabRoleplayScene(async()=>({pack,session,packRevision:1,sessionRevision:1}),{
  projectId:pack.projectId,sessionId:session.sessionId,npcIds:["clerk"],toMinute:15000});
 assert.ok(view.engineAutonomy?.previewTruncated);
 assert.equal(view.engineAutonomy?.confirmedRecentWorldActions[0].sourceRef,"audit01");
 assert.equal(view.resolutionRequired,false);
});

Deno.test("Saved campaign size is independent of the client job limit",async()=>{
 const {evaluateLabPack}=await import("../src/rpg_lab_v1/engine.ts");
 const {stage6Fixture}=await import("../src/rpg_lab_v1/stage6_playtest.ts");
 const {pack,session}=stage6Fixture();
 const {withSessionDefaults}=await import("../src/rpg_lab_v1/session.ts");
 const jobs=[{id:"forecast",kind:"world_tick",args:{fromMinute:1440,toMinute:1441,npcIds:[Object.keys(pack.npcProfiles)[0]]}}];
 const large={...session,extra:"x".repeat(65000)};
 assert.throws(()=>evaluateLabPack(pack,withSessionDefaults(jobs,large)),/BATCH_LIMIT/);
 const result=evaluateLabPack(pack,jobs,raw=>withSessionDefaults(raw,large));
 assert.equal(result.results[0].ok,true,result.results[0].error);
});
