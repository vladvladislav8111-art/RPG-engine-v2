import assert from "node:assert/strict";
import type {LabPack} from "../src/rpg_lab_v1/engine.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
import {resolveSomniaPlan,somniaGoliathLoot,somniaSkillGain,type SomniaOperation} from "../src/rpg_lab_v1/somnia_turn.ts";
import {effectiveSomniaPack,initialEquipment,initialSomniaState,validateSomniaState} from "../src/rpg_lab_v1/somnia_state.ts";
import {somniaAssessment,somniaIdentity} from "../src/rpg_lab_v1/somnia_npc_policy.ts";
import type {LabWorldEvidence} from "../src/rpg_lab_v1/world_evidence.ts";
import {GoogleDocsLabStorage,emptyLabDocument,withLabDocsScope,type DocsRead,type DocsTransport} from "../src/rpg_lab_v1/google_docs_storage.ts";
const projectId="somnia_orario_current",sessionId="isolated";
const npc=(name:string)=>({name,canonRef:"canon."+name,traits:["Careful"],goals:["Old generic goal"],knownFacts:[]});
const pack:LabPack={schema:"RPG_LAB_PACK_V1",projectId,worldId:"danmachi.somnia",formulas:{},
 resources:{hp:{min:0,max:2794.3645833335},mp:{min:0,max:4530.5},valis:{min:0,max:1e12},rift_cores:{min:0,max:3},
 ...Object.fromEntries(["SK020","SK021","SK055","SK043","SK014","SK011"].flatMap(id=>[[id+"_level",{min:1,max:100}],[id+"_xp",{min:0,max:1e9}]]))},
 lootTables:{},prices:{},economy:{taxRate:0},locations:{room:{name:"Room",kind:"room",neighbors:{}}},
 npcProfiles:{"NPC-FINN":npc("Finn"),"NPC-HEPHAESTUS":npc("Hephaestus"),"NPC-OURANOS":npc("Ouranos")},progression:{},
 continuousRules:{passiveMana:{resourceRatesPerHour:{mp:90078.9}}}};
const setup=():LabSession=>({schema:"RPG_LAB_SESSION_V1",projectId,sessionId,gameClock:"D12 14:06:15.382",roleplayGuard:"strict",
 player:{resources:{hp:2794.3645833335,mp:4530.5,valis:1256057,rift_cores:0,SK020_level:53,SK020_xp:10690,SK021_level:61,SK021_xp:12149,
 SK055_level:5,SK055_xp:169.5,SK043_level:14,SK043_xp:5,SK014_level:34,SK014_xp:3915,SK011_level:28,SK011_xp:2105},
 stats:{STR:27.625,DEX:44,VIT:209,INT:329,WIS:290,LUK:10,level:40,xp:8680,xp_threshold:8680,free_stats:100,SK007_level:42,SK007_xp:1160,SK007_threshold:8865,SK039_level:28,SK039_xp:1655.5,SK039_threshold:3965,SK047_level:26,SK047_xp:2801,SK047_threshold:3425},
 inventory:{...Object.fromEntries(Object.values(initialEquipment).map(id=>[id!,1])),"RES-017":267,ITEM209:1,ITEM201:1,ITEM210:2},locationId:"room"},
 discovered:["room"],npcs:{"NPC-FINN":{knownFacts:[],memories:[]},"NPC-HEPHAESTUS":{knownFacts:[],memories:[]},"NPC-OURANOS":{knownFacts:[],memories:[]}},events:[]});
const event=(sourceRef:string,time:string,somniaPlan:SomniaOperation[])=>({sourceRef,time,kind:"player_turn",summary:"Isolated forward mechanics",gmConfirmed:true as const,knownBy:[],somniaPlan});
const battle:SomniaOperation[]=[{kind:"openRift",id:"rift_test",ratio:4,template:"goliath"},{kind:"enterRift",id:"rift_test"},
 {kind:"volley",charge:8,streams:3,target:"goliath",clearLineConfirmed:true,distanceMeters:30},{kind:"collect",id:"rift_test"},
 {kind:"exitRift",id:"rift_test"},{kind:"closeRift",id:"rift_test"}];
Deno.test("Somnia E970 reproduction, separate loot, gate and three-stream overlap",()=>{
 const s=setup(),before=JSON.stringify(s),e=event("turn1","D12 14:08:15.382",battle);
 const a=resolveSomniaPlan(pack,s,e);
 const d=a.receipt[2].detail;
 assert.equal(d.costPerVolley,594);assert.equal(d.arrows,30);assert.equal(d.hitCount,5);assert.equal(d.hpRemoved,240000);
 assert.ok(Math.abs((d.formationSeconds as number)-18.41432225)<1e-6);
 assert.ok(Math.abs((d.rawPerArrow as number)-55663.797765)<1e-6);
 assert.equal(a.receipt[0].mpSpent,387);assert.equal(a.player.resources.rift_cores,0);
 assert.equal(a.player.stats.xp,8680);assert.equal(a.player.stats.free_stats,100);
 assert.equal(a.player.resources.SK021_xp,12188);assert.equal(a.player.resources.SK014_xp,3920);
 assert.equal(a.player.stats.SK007_xp,1166.5);assert.equal(a.player.inventory.ITEM192,1);
 assert.equal((a.receipt[3].detail as {magicStones:number}).magicStones,0);
 assert.equal(JSON.stringify(s),before);
 assert.deepEqual(resolveSomniaPlan(pack,s,e),a);
 validateSomniaState(pack,{...s,player:a.player});
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:08:15.382",[...battle.slice(0,4),{kind:"collect",id:"rift_test"}])),/LOOT_NOT_AVAILABLE/);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:06:16.382",battle)),/TIME_INSUFFICIENT/);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("short","D12 14:06:29.781",[{kind:"volley",charge:8,streams:1,target:"practice"}])),/TIME_INSUFFICIENT/);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:08:15.382",[...battle.slice(0,2),{kind:"volley",charge:1,streams:1,target:"goliath",clearLineConfirmed:true,distanceMeters:30}])),/COMBAT_REQUIRES_ADJUDICATION/);
});
Deno.test("Somnia rift core cap and distinct external/internal time, no farming while idle",()=>{
 const s=setup(),ops:SomniaOperation[]=Array.from({length:3},(_,i)=>({kind:"openRift",id:"rift_"+i,ratio:4,template:"grove"}));
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:08:15.382",[...ops,{kind:"openRift",id:"rift_4",ratio:4,template:"grove"}])),/RIFT_CORE_LIMIT/);
 const a=resolveSomniaPlan(pack,s,event("open","D12 14:08:15.382",[...ops,{kind:"enterRift",id:"rift_0"},{kind:"meditate",seconds:240}]));
 assert.equal(a.player.resources.rift_cores,3);
 assert.equal(a.receipt.at(-1)?.externalSeconds,60);
 assert.equal(a.player.resources.SK011_xp,2131);
 assert.deepEqual(a.player.inventory,s.player.inventory);
 assert.equal(a.player.stats.xp,s.player.stats.xp);
});
Deno.test("Somnia craft consumes confirmed materials and equipment recalculates without free HP",()=>{
 const s=setup(),a=resolveSomniaPlan(pack,s,event("craft","D12 14:09:15.382",[{kind:"craft",recipe:"training_set_25",count:1}]));
 assert.equal(a.player.inventory["RES-017"],219);assert.equal(a.player.inventory["somnia.craft.training_set_25"],1);
 assert.equal(a.player.stats.SK039_xp,1818);assert.equal(a.receipt[0].internalSeconds,125);assert.equal(a.receipt[0].detail.qualityMin,128);assert.equal(a.receipt[0].detail.qualityMax,128);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 15:06:15.382",[{kind:"craft",recipe:"training_set_25",count:6}])),/CRAFT_MATERIAL_INSUFFICIENT/);
 const eq={...initialEquipment,head:"ITEM209",body:null};
 const b=resolveSomniaPlan(pack,s,event("equip","D12 14:08:15.382",[{kind:"equip",equipment:eq}]));
 const caps=effectiveSomniaPack(pack,{...s,player:b.player}).resources;
 assert.equal(b.player.stats.INT,274);assert.equal(b.player.stats.VIT,277);
 assert.ok(caps.hp.max>pack.resources.hp.max);assert.equal(b.player.resources.hp,s.player.resources.hp);
 assert.ok(caps.mp.max<pack.resources.mp.max);assert.ok(b.player.resources.mp<=caps.mp.max);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:08:15.382",[{kind:"equip",equipment:{...initialEquipment,left:"ITEM201"}}])),/TWO_HANDED/);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:08:15.382",[{kind:"equip",equipment:{...initialEquipment,body:"ITEM195"}}])),/NOT_OWNED/);
});
Deno.test("Somnia mirror barrier: maintenance, partial repair, direct reflection and safe spillover rejection",()=>{
 const s=setup();
 const ops:SomniaOperation[]=[{kind:"barrier",mode:"activate",formationSeconds:2},
  {kind:"barrierImpact",damage:500,directMagic:true,reflect:true,confirmedHit:true},{kind:"wait",seconds:30},{kind:"barrier",mode:"deactivate"}];
 const a=resolveSomniaPlan(pack,s,event("shield","D12 14:06:47.382",ops));
 assert.equal(a.receipt[1].detail.reflected,500);assert.ok(a.receipt[2].mpSpent>337.5);
 assert.equal(a.player.stats.SK047_xp,2814);assert.equal(a.player.somnia?.barrier,null);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad","D12 14:07:15.382",[ops[0],{kind:"barrierImpact",damage:1e6,directMagic:false,reflect:false,confirmedHit:true}])),/SPILLOVER/);
});
Deno.test("Somnia skill overflow and independent boss loot slots",()=>{
 const s=setup();s.player.stats.SK039_level=1;s.player.stats.SK039_xp=49;
 somniaSkillGain(s.player,"SK039",100);
 assert.equal(s.player.stats.SK039_level,3);assert.equal(s.player.stats.SK039_xp,34);
 for(let i=1;i<=200;i++){
  const l=somniaGoliathLoot("isolated",i);
  assert.equal(l.magicStones,0);
  assert.equal(Object.keys(l.drops).filter(x=>["ITEM198","ITEM204","ITEM205","ITEM206","ITEM207","ITEM208"].includes(x)).length,1);
  for(const id of ["ITEM192","ITEM193","ITEM194","ITEM195"])assert.equal(l.drops[id],1);
 }
});
Deno.test("Somnia different faction interests, distinct evidence escalation, no omniscience",()=>{
 const s=setup();
 const f=(id:string,ref:string,text:string,observedBy:string[]):LabWorldEvidence=>({factId:id,sourceRef:ref,statement:text,scope:"Direct observers",kind:"observed",level:"established",significance:"transformative",observedBy});
 const evidence=[f("gear","e1","Уникальное снаряжение и неизвестная магия",["NPC-FINN","NPC-HEPHAESTUS"]),f("rift","e2","Независимый разлом и Подземелье",["NPC-FINN","NPC-OURANOS"])];
 const memory=(actor:string,ref:string,channel:string,text:string)=>({sourceRef:ref,knownBy:[actor],learnedAt:"D12 14:06",summary:text,channel,confidence:"certain",privacy:"private"});
 const fm=[memory("NPC-FINN","e1","seen",evidence[0].statement),memory("NPC-FINN","e2","seen",evidence[1].statement)];
 const a=somniaAssessment(pack,s,"NPC-FINN",evidence,fm,18140);
 assert.ok(a);assert.equal(a.reviewMinutes,10);assert.equal(a.evidenceRefs.length,2);
 assert.equal(somniaAssessment(pack,s,"NPC-FINN",evidence,[fm[0],fm[0]],18140)?.reviewMinutes,30);
 assert.equal(somniaAssessment(pack,s,"NPC-OURANOS",evidence,[],18140),null);
 const b=somniaAssessment(pack,s,"NPC-HEPHAESTUS",evidence,[memory("NPC-HEPHAESTUS","e1","seen",evidence[0].statement)],18140);
 assert.ok(b);assert.notEqual(a.action,b.action);
 const c=somniaAssessment(pack,s,"NPC-OURANOS",evidence,[{...memory("NPC-OURANOS","relay","report",evidence[1].statement),originSourceRef:"e2"}],18140);
 assert.ok(c);assert.equal(c.stance,"defer");assert.equal(c.reviewMinutes,60);
 const identity=somniaIdentity(pack,"NPC-OURANOS");
 assert.ok(identity.goals[0].includes("устойчивость"));assert.ok(identity.voice&&identity.deepCore&&identity.habitualLogic);
 assert.deepEqual(identity.knownFacts,[]);assert.equal(identity.canonRef,pack.npcProfiles["NPC-OURANOS"].canonRef);
 assert.equal(somniaIdentity({...pack,projectId:"other"},"NPC-OURANOS"),pack.npcProfiles["NPC-OURANOS"]);
 assert.equal(somniaAssessment({...pack,projectId:"other"},s,"NPC-FINN",evidence,fm,18140),null);
});
Deno.test("Somnia scene brief never turns a partial report into objective knowledge",async()=>{
 const {buildLabSceneBrief}=await import("../src/rpg_lab_v1/living_world.ts");
 const s=setup();
 s.worldEvidence={fact:{factId:"fact",sourceRef:"e1",statement:"Скрытая численная характеристика 999999",scope:"Private test",kind:"measured",level:"established",method:"Secret calibration",significance:"transformative",observedBy:["NPC-FINN"]}};
 s.npcs["NPC-OURANOS"].memories.push({sourceRef:"relay",originSourceRef:"e1",summary:"Сообщили о необычном предмете",learnedAt:"D12 14:06",knownBy:["NPC-OURANOS"],channel:"report",privacy:"private"});
 const brief=buildLabSceneBrief(pack,s,{npcIds:["NPC-OURANOS"]});
 const fact=brief.actors[0].knownWorldEvidence[0];
 assert.equal(fact.statement,"Сообщили о необычном предмете");assert.equal(fact.level,"unverified");assert.equal(fact.method,null);
 assert.equal(JSON.stringify(brief).includes("999999"),false);
});
class IsolatedDocs implements DocsTransport {
 text=emptyLabDocument(projectId);rev=1;writes=0;
 async read(_id:string):Promise<DocsRead>{return {text:this.text+"\n",revision:String(this.rev),endIndex:this.text.length+2,tabId:"main"};}
 async replace(_id:string,base:DocsRead,text:string){assert.equal(base.revision,String(this.rev));this.text=text;this.rev++;this.writes++;}
}
Deno.test("Somnia authoritative prepare, confirm and reopen using isolated Docs; preview never writes",async()=>{
 const {commitLabCampaignEventInKv}=await import("../src/rpg_lab_v1/http.ts");
 const {encodeLabPack}=await import("../src/rpg_lab_v1/storage_codec.ts");
 const {encodeLabSession,decodeLabSession}=await import("../src/rpg_lab_v1/session_storage.ts");
 const {config}=await import("../src/config.ts");
 const fake=new IsolatedDocs(),db=new GoogleDocsLabStorage({[projectId]:"doc-isolated-somnia"},fake);
 const key=["rpg-lab-v1","sessions",projectId,sessionId];
 await db.atomic().set(["rpg-lab-v1","projects",projectId],await encodeLabPack(pack,1))
  .set(key,await encodeLabSession(setup(),pack,1)).commit();
 const old=config.rpgLabAutonomous;config.rpgLabAutonomous=false;
 try{
  const args={projectId,sessionId,expectedPackRevision:1,expectedRevision:1,event:event("turn1","D12 14:08:15.382",battle)};
  const before=fake.writes;
  const preview=await withLabDocsScope(()=>commitLabCampaignEventInKv(db,args,undefined,true));
  assert.ok("prepared" in preview&&preview.prepared);assert.equal(fake.writes,before);
  const committed=await withLabDocsScope(()=>commitLabCampaignEventInKv(db,args));
  assert.equal(committed.revision,2);assert.equal(fake.writes,before+1);
  const stored=await db.get<import("../src/rpg_lab_v1/session_storage.ts").LabSessionStored>(key);
  const next=await decodeLabSession(stored.value!,pack);
  assert.equal(next.player.resources.SK021_xp,12188);assert.equal(next.player.inventory.ITEM192,1);
  assert.equal(next.player.somnia?.nextEncounter,1);assert.equal(next.player.resources.rift_cores,0);
  await assert.rejects(commitLabCampaignEventInKv(db,{...args,expectedRevision:2}),/ALREADY_APPLIED/);
  assert.equal(fake.writes,before+1);
 }finally{config.rpgLabAutonomous=old;}
});
Deno.test("Somnia autonomous turn creates graded, role-specific cases only for informed actors",async()=>{
 const {planAutonomousTurn}=await import("../src/rpg_lab_v1/autonomous_turn.ts");
 const {applyConfirmedLabEvent}=await import("../src/rpg_lab_v1/events.ts");
 const s=setup();const policyPack:LabPack={...pack,autonomyRules:{profilePolicy:"profile_v1"}};
 s.worldEvidence={
  eq:{factId:"eq",sourceRef:"e1",statement:"Необычное снаряжение и магия",scope:"Private test",kind:"observed",level:"established",significance:"transformative",observedBy:["NPC-FINN","NPC-HEPHAESTUS"]},
  rift:{factId:"rift",sourceRef:"e2",statement:"Разлом и Подземелье",scope:"Private test",kind:"observed",level:"established",significance:"transformative",observedBy:["NPC-FINN"]}};
 for(const f of Object.values(s.worldEvidence))for(const id of f.observedBy)s.npcs[id].memories.push({sourceRef:f.sourceRef,summary:f.statement,
  perceivedFact:f.statement,learnedAt:"D12 14:06",knownBy:[id],channel:"seen",confidence:"certain",privacy:"private"});
 const original=JSON.stringify(s);
 const event={sourceRef:"test_world",time:"D12 14:20",summary:"Independent source-bound assessment",kind:"world_action",knownBy:[],gmConfirmed:true as const};
 const planned=planAutonomousTurn(policyPack,s,event,new Set(),undefined,false,true);
 assert.equal(JSON.stringify(s),original);assert.equal(planned.receipt.reactionIds.length,2);
 assert.equal(planned.receipt.relays.length,0);
 const projects=planned.event.worldProjectChanges??[];
 assert.equal(projects.length,2);assert.equal(projects.find(x=>x.record.ownerNpcId==="NPC-FINN")?.record.nextReviewMinute,18150);
 assert.equal(projects.find(x=>x.record.ownerNpcId==="NPC-HEPHAESTUS")?.record.nextReviewMinute,18170);
 assert.ok(!projects.some(x=>x.record.ownerNpcId==="NPC-OURANOS"));
 const candidate=applyConfirmedLabEvent(s,policyPack,planned.event);
 assert.equal(Object.keys(candidate.worldProjects??{}).length,2);
 assert.ok(!candidate.npcs["NPC-OURANOS"].decisions);
});
Deno.test("Somnia actor goals are real motives, not GM constraints; settings and memory stay separate",()=>{
 const p={...pack,npcProfiles:{...pack.npcProfiles,
  "NPC-AIZ":{...npc("Aiz"),goals:["Future canon must not be assumed"]},
  "NPC-DEMETER":{...npc("Demeter"),goals:["Do not assume future events"]},
  "NPC-OC-002":{...npc("Maren"),goals:["Not an adventurer"]}}};
 assert.ok(somniaIdentity(p,"NPC-AIZ").goals.includes("стать сильнее"));
 assert.ok(somniaIdentity(p,"NPC-DEMETER").goals[0].includes("урожае"));
 assert.ok(somniaIdentity(p,"NPC-OC-002").goals[0].includes("арендаторами"));
 assert.deepEqual(somniaIdentity(p,"NPC-AIZ").knownFacts,[]);
});

import {biomeSeed,biomeLayout,biomeView,createBiomeRun,validateBiomeRun,validateBiomeCatalog,biomeProfile,biomeHarvest,biomeOpenCache,biomeMove,biomeTarget,biomeKill,biomeClaim,biomeCompleted,resolvedBiomes,somniaBiomes} from "../src/rpg_lab_v1/biome_catalog.ts";
Deno.test("Procedural catalog: 1000 compact variants, unique deterministic layouts, bounded connected map",()=>{
 const variants=Object.fromEntries(Array.from({length:1000},(_,i)=>["test_"+i,{profileId:"base",name:"Test "+i}]));
 const profile={...somniaBiomes.a004,requires:[]};
 const catalog=resolvedBiomes("test.world",{base:profile},variants);
 assert.equal(Object.keys(catalog).length,1001);assert.ok(JSON.stringify(variants).length<85000);
 assert.equal(biomeProfile("unrelated",undefined,"a004"),undefined);
 assert.throws(()=>validateBiomeCatalog({bad:{...profile,cacheItems:["ITEM201"]}}),/BIOME_CACHE/);
 assert.throws(()=>resolvedBiomes("test.world",{base:profile},{bad:{profileId:"absent",name:"Bad"}}),/BIOME_VARIANT/);
 const distinct=new Set<string>();
 for(let i=0;i<1000;i++){
  const run=createBiomeRun(catalog["test_"+i],biomeSeed("isolated",i+1,"test_"+i));validateBiomeRun(run);
  const layout=biomeLayout(run);assert.deepEqual(layout,biomeLayout(structuredClone(run)));distinct.add(JSON.stringify(layout));
  const visited=new Set([0]);while(visited.size<layout.length){const prior=visited.size;for(const x of [...visited])for(const e of layout[x].edges)visited.add(e.to);assert.ok(visited.size>prior);}
  assert.equal(layout[0].creatures.length,0);assert.ok(JSON.stringify(run).length<8000);
 }
 assert.equal(distinct.size,1000);
});
Deno.test("A004 preview is deterministic, cost/time and core ledger, no reset on reentry",()=>{
 const s=setup(),before=JSON.stringify(s),ops:SomniaOperation[]=[{kind:"openRift",id:"rift_a004",template:"a004",ratio:4},{kind:"enterRift",id:"rift_a004"}];
 const e=event("bio1","D12 14:06:29.382",ops),a=resolveSomniaPlan(pack,s,e);
 assert.deepEqual(a,resolveSomniaPlan(pack,s,e));assert.equal(JSON.stringify(s),before);assert.equal(a.receipt[0].mpSpent,72);assert.equal(a.player.resources.rift_cores,1);
 let state={...s,player:a.player,gameClock:e.time};validateSomniaState(pack,state);
 const b=state.player.somnia!.rifts.rift_a004.biome!,edge=biomeLayout(b)[0].edges[0];
 const moved=resolveSomniaPlan(pack,state,event("bio2","D12 14:07:29.382",[{kind:"biomeMove",to:edge.to,clearRouteConfirmed:true}]));
 state={...state,player:moved.player,gameClock:"D12 14:07:29.382"};const target=biomeLayout(b)[edge.to].creatures[0].id;assert.equal(biomeView(state.player.somnia!.rifts.rift_a004.biome!).creatures[0].id,target);
 const attack=event("bio3","D12 14:08:29.382",[{kind:"volley",target:"biome",targetId:target,charge:1,streams:1,clearLineConfirmed:true,distanceMeters:10},{kind:"biomeClaim",targetId:target}]);
 const kill=resolveSomniaPlan(pack,state,attack);state={...state,player:kill.player,gameClock:attack.time};validateSomniaState(pack,state);
 assert.throws(()=>resolveSomniaPlan(pack,state,event("duplicate","D12 14:09:29.382",[{kind:"biomeClaim",targetId:target}])),/BIOME_CLAIM_UNAVAILABLE/);
 const re=resolveSomniaPlan(pack,state,event("reentry","D12 14:09:29.382",[{kind:"exitRift",id:"rift_a004"},{kind:"enterRift",id:"rift_a004"}]));
 assert.equal(re.player.somnia!.rifts.rift_a004.biome!.claimed.length,1);assert.equal(re.player.somnia!.rifts.rift_a004.biome!.room,edge.to);
 const closed=resolveSomniaPlan(pack,{...state,player:re.player,gameClock:"D12 14:09:29.382"},event("close","D12 14:10:29.382",[{kind:"exitRift",id:"rift_a004"},{kind:"closeRift",id:"rift_a004"}]));
 assert.equal(closed.player.resources.rift_cores,0);assert.equal(closed.receipt[1].detail.completed,false);
});
Deno.test("Finite resource and chest ledger, no duplicate drops, completed only after exploration and combat",()=>{
 const r=createBiomeRun(somniaBiomes.a004,456),layout=biomeLayout(r);
 const n=layout[0].nodes[0];assert.throws(()=>biomeHarvest(r,n.id,n.stock+1,100),/BIOME_HARVEST/);
 const harvested=biomeHarvest(r,n.id,n.stock,100);assert.equal(harvested.quantity,n.stock);assert.throws(()=>biomeHarvest(r,n.id,1,100),/BIOME_HARVEST/);
 const visit=(room:number,parent=-1)=>{for(const m of layout[room].creatures){biomeTarget(r,m.id);biomeKill(r,m.id);biomeClaim(r,m.id);assert.throws(()=>biomeClaim(r,m.id),/BIOME_CLAIM/);}if(layout[room].cache){biomeOpenCache(r);assert.throws(()=>biomeOpenCache(r),/BIOME_CACHE/);}for(const e of layout[room].edges)if(e.to!==parent){biomeMove(r,e.to);visit(e.to,room);biomeMove(r,room);}};
 assert.equal(biomeCompleted(r),false);visit(0);assert.equal(biomeCompleted(r),true);validateBiomeRun(r);
});
Deno.test("Somnia: 100 luck points are conserved and cannot be allocated twice",()=>{
 const s=setup(),before=JSON.stringify(s),e=event("luck",s.gameClock,[{kind:"allocateLuck",points:100}]);
 const r=resolveSomniaPlan(pack,s,e);assert.equal(r.player.stats.LUK,110);assert.equal(r.player.stats.free_stats,0);
 assert.equal(r.receipt[0].externalSeconds,0);assert.equal(JSON.stringify(s),before);
 assert.throws(()=>resolveSomniaPlan(pack,{...s,player:r.player},e),/STAT_POINTS/);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("bad",s.gameClock,[{kind:"allocateLuck",points:101}])),/STAT_POINTS/);
});
Deno.test("Boss objective: approach and formation overlap; claim once; unlock desert without killing side mobs",()=>{
 let s=setup();s.player.somnia=initialSomniaState(pack,s);s.player.somnia.completedBiomes=["a001","a002","a003","a004"];
 const enter=event("a005","D12 14:06:29.382",[{kind:"openRift",id:"rift_boss",template:"a005",ratio:4},{kind:"enterRift",id:"rift_boss"}]);
 let r=resolveSomniaPlan(pack,s,enter);s={...s,player:r.player,gameClock:enter.time};
 const b=s.player.somnia!.rifts.rift_boss.biome!,rooms=biomeLayout(b),boss=rooms.at(-1)!;
 const route:number[]=[];function find(x:number,parent:number):boolean{if(x===boss.id)return true;for(const e of rooms[x].edges){if(e.to===parent)continue;route.push(e.to);if(find(e.to,x))return true;route.pop();}return false;}assert.ok(find(0,-1));
 const attack=event("attack","D12 14:07:00.382",[{kind:"volley",target:"biome",targetId:boss.creatures[0].id,streams:3,charge:8,clearLineConfirmed:true,distanceMeters:25,approach:route}]);
 r=resolveSomniaPlan(pack,s,attack);s={...s,player:r.player,gameClock:attack.time};assert.equal(r.receipt[0].detail.arrows,30);assert.equal(r.receipt[0].detail.costPerVolley,594);assert.equal(r.receipt[0].detail.hitCount,1);
 assert.ok(biomeCompleted(s.player.somnia!.rifts.rift_boss.biome!));assert.equal(s.player.somnia!.rifts.rift_boss.biome!.dead.length,1);
 const claim=event("claim","D12 14:07:02.382",[{kind:"biomeClaim",targetId:boss.creatures[0].id}]);r=resolveSomniaPlan(pack,s,claim);s={...s,player:r.player,gameClock:claim.time};assert.equal(s.player.inventory["biome.slime_sovereign_core"],1);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("repeat","D12 14:07:04.382",[{kind:"biomeClaim",targetId:boss.creatures[0].id}])),/CLAIM_UNAVAILABLE/);
 r=resolveSomniaPlan(pack,s,event("desert","D12 14:07:35.382",[{kind:"exitRift",id:"rift_boss"},{kind:"closeRift",id:"rift_boss"},{kind:"openRift",template:"a006",id:"rift_desert",ratio:4},{kind:"enterRift",id:"rift_desert"}]));
 assert.ok(r.player.somnia!.completedBiomes!.includes("a005"));assert.equal(r.player.somnia!.activeRift,"rift_desert");assert.equal(biomeView(r.player.somnia!.rifts.rift_desert.biome!).environment,"Песчаные дюны");assert.equal(r.player.resources.rift_cores,1);
});
Deno.test("Partial checkpoint inventory repair is explicit, scoped and idempotent",()=>{
 const s=setup();s.sessionId="somnia_main";s.gameClock="D12 14:18:05.382";
 const enter=event("test-entry","D12 14:18:19.382",[{kind:"openRift",id:"rift_A004_001",template:"a004",ratio:4},{kind:"enterRift",id:"rift_A004_001"}]);
 const r=resolveSomniaPlan(pack,s,enter),state={...s,player:r.player,gameClock:enter.time};
 const fix=event("test-reconcile",state.gameClock,[{kind:"restoreImportedPickaxes"}]);const result=resolveSomniaPlan(pack,state,fix);assert.equal(result.player.inventory.ITEM118,2);assert.equal(state.player.inventory.ITEM118,undefined);
 assert.throws(()=>resolveSomniaPlan(pack,{...state,player:result.player},fix),/IMPORT_RECONCILIATION_SCOPE/);
 assert.throws(()=>resolveSomniaPlan(pack,{...state,sessionId:"other_session"},fix),/IMPORT_RECONCILIATION_SCOPE/);
});

Deno.test("Data-driven volley changes actual reducer output without editing skill code",async()=>{
 const {legacyVolley}=await import("../src/rpg_lab_v1/rulebook.ts");
 const s=setup();
 const rule=structuredClone(legacyVolley);rule.revision=2;rule.outputs.count="arrows*2";
 const custom={...pack,rulebook:{"somnia.volley":rule}};
 const turn=event("rule1","D12 14:06:35.382",[{kind:"volley",charge:2,streams:1,target:"practice"}]);
 const old=resolveSomniaPlan(pack,s,turn),updated=resolveSomniaPlan(custom,s,turn);
 assert.equal(updated.receipt[0].detail.arrows,2*(old.receipt[0].detail.arrows as number));
 assert.equal(updated.receipt[0].detail.ruleRevision,2);
 assert.equal(s.player.resources.SK021_xp,12149);
});
Deno.test("Configured family generates new procedural rifts and persists profile snapshot",()=>{
 const custom:LabPack={...pack,somniaConfig:{maxRiftRatio:8,maxRiftCores:5,characterCap:100},
  biomeFamilies:{caverns:{profileId:"a004",level:[12,70],rooms:[5,9],span:[60,120],variancePercent:20}}};
 const s=setup(),turn=event("newbiome","D12 14:07:15.382",[{kind:"openRift",id:"rift_cave40",template:"cave_40",ratio:8,procedural:{family:"caverns",level:40}}]);
 const first=resolveSomniaPlan(custom,s,turn),second=resolveSomniaPlan(custom,s,turn);
 assert.deepEqual(first,second);
 assert.equal(first.player.somnia!.rifts.rift_cave40.biome!.profile.level,40);
 assert.equal(first.player.somnia!.rifts.rift_cave40.ratio,8);
 validateSomniaState(custom,{...s,player:first.player});
 assert.throws(()=>resolveSomniaPlan(pack,s,turn),/BIOME_FAMILY_UNKNOWN/);
});
Deno.test("Configured gear is owned, has slot checks and alters real volley charge",()=>{
 const custom:LabPack={...pack,somniaConfig:{gear:{TEST_RING:{slots:["ring1","ring2"],stats:{INT:10},modifiers:{damageMultiplier:2,chargeBonus:2}}}}};
 const s=setup();s.player.inventory.TEST_RING=1;
 const outfit={...initialEquipment,ring1:"TEST_RING"};
 const turn=event("equip_new","D12 14:06:45.382",[{kind:"equip",equipment:outfit},{kind:"volley",charge:8,streams:1,target:"practice"}]);
 const result=resolveSomniaPlan(custom,s,turn);
 assert.equal(result.player.stats.INT,s.player.stats.INT-40+10);
 assert.equal(result.player.somnia!.equipment.ring1,"TEST_RING");
 assert.throws(()=>resolveSomniaPlan(custom,{...s,player:{...s.player,inventory:{...s.player.inventory,TEST_RING:0}}},turn),/EQUIP_NOT_OWNED/);
});
Deno.test("New skill training and XP threshold are defined by data, not a new switch case",()=>{
 const custom:LabPack={...pack,rulebook:{
  "somnia.skill.SK020":{revision:1,inputs:["level","INT","WIS","STR","DEX","VIT","LUK","charge"],outputs:{mana:"charge*2",seconds:"3",xp:"10+level",chargeCap:"4"}},
  "somnia.progression.SK020":{revision:1,inputs:["level"],outputs:{threshold:"20000+level"}}
 }};
 const s=setup();
 const result=resolveSomniaPlan(custom,s,event("universal_training","D12 14:06:25.382",[{kind:"practiceSkill",skillId:"SK020",count:2,charge:3}]));
 assert.equal(result.receipt[0].detail.xpNominal,126);
 assert.equal(result.player.resources.SK020_xp,10816);
 assert.equal(result.receipt[0].internalSeconds,6);
 assert.throws(()=>resolveSomniaPlan(pack,s,event("no_definition","D12 14:06:25.382",[{kind:"practiceSkill",skillId:"SK020",count:1,charge:1}])),/SKILL_RULE_UNKNOWN/);
});
