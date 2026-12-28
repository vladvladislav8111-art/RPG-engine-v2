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
