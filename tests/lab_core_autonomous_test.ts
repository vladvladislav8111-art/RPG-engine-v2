import assert from "node:assert/strict";
import {validateLabPack,type LabPack} from "../src/rpg_lab_v1/engine.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
import {planAutonomousTurn} from "../src/rpg_lab_v1/autonomous_turn.ts";
import {resolveLabMechanicalActions} from "../src/rpg_lab_v1/mechanical_actions.ts";
import {applyGuardedLabEvent,type LabTurnWithPlan} from "../src/rpg_lab_v1/turn_guard.ts";
function pack():LabPack {
 const npc=(name:string)=>({name,canonRef:"canon."+name,traits:["curious"],goals:["investigate"],knownFacts:[]});
 return validateLabPack({schema:"RPG_LAB_PACK_V1",projectId:"alpha",worldId:"test.space",
 formulas:{cast_cost:"-3",gain_xp:"2",fuel_cost:"-2"},resources:{mana:{min:0,max:50},xp:{min:0,max:1000},fuel:{min:0,max:100}},
 lootTables:{},prices:{},economy:{taxRate:0},locations:{port:{name:"Port",kind:"room",neighbors:{}},space:{name:"Space",kind:"region",neighbors:{}}},
 npcProfiles:{witness:npc("witness"),listener:npc("listener"),remote:npc("remote")},progression:{},
 actionRules:{cast:{maxCount:30,minutesPerUse:1,resourceFormulas:{mana:"cast_cost",xp:"gain_xp"}},
 flight:{maxCount:30,minutesPerUse:1,resourceFormulas:{fuel:"fuel_cost"}}},
 autonomyRules:{publicRumors:{delayMinutes:5,maxPerTurn:2},scheduled:[{id:"check",actorId:"remote",minute:1450,action:"Audit logs",outcome:"An internal log review was carried out.",privacy:"hidden"}]}} );
}
function session():LabSession{
 return {schema:"RPG_LAB_SESSION_V1",projectId:"alpha",sessionId:"main",gameClock:"D1 00:00",roleplayGuard:"strict",
 player:{resources:{mana:20,xp:0,fuel:100},stats:{},inventory:{},locationId:"space"},discovered:["space"],
 npcs:{witness:{knownFacts:["news"],locationId:"port",memories:[{sourceRef:"news",summary:"A rare device was observed",learnedAt:"D1 00:00",knownBy:["witness"],privacy:"public",confidence:"certain",salience:"important"}]},
 listener:{knownFacts:[],locationId:"port",memories:[]},
 remote:{knownFacts:[],locationId:"space",memories:[]}},
 events:[{sourceRef:"news",summary:"A rare device was observed",time:"D1 00:00",knownBy:["witness"]}],worldEvents:[]};
}
const event=(ref="turn1",time="D1 00:15"):LabTurnWithPlan=>({sourceRef:ref,time,kind:"player_turn",summary:"The player waits.",knownBy:[],gmConfirmed:true,locationId:"space"});
Deno.test("World autonomously relays public news one hop, no remote clairvoyance, executes schedule once",()=>{
 const p=pack(),s=session(),e=event();
 const auto=planAutonomousTurn(p,s,e);
 assert.equal(auto.receipt.relays.length,1);assert.equal(auto.receipt.scheduledIds.length,1);
 const next=applyGuardedLabEvent(s,p,e,1,undefined,undefined,{event:auto.event,reviewedActors:auto.receipt.reviewedActors}).next;
 assert.equal(next.npcs.listener.memories[0].channel,"report");
 assert.equal(next.npcs.listener.memories[0].locationId,"port");
 assert.equal(next.npcs.listener.memories[0].originSourceRef,"news");
 assert.equal(next.npcs.remote.decisions?.["schedule.check"].stance,"accept");
 assert.equal(next.npcs.remote.memories.length,0);
 const second=planAutonomousTurn(p,next,event("turn2","D1 00:20"));
 assert.equal(second.receipt.relays.length,0);assert.equal(second.receipt.scheduledIds.length,0);
});
Deno.test("Private memory never propagates by public rumor rule",()=>{
 const p=pack(),s=session();s.npcs.witness.memories[0].privacy="private";
 assert.equal(planAutonomousTurn(p,s,event()).receipt.relays.length,0);
});
Deno.test("Generic spell training and spacecraft fuel burn are computed, not supplied by GM",()=>{
 const p=pack(),s=session(),e={...event(),engineActions:[{ruleId:"cast",count:5},{ruleId:"flight",count:3}]};
 const result=resolveLabMechanicalActions(p,s,e);
 const next=applyGuardedLabEvent(s,p,e,1,undefined,undefined,{event:result.event,reviewedActors:[]}).next;
 assert.deepEqual(next.player.resources,{mana:5,xp:10,fuel:94});
 assert.throws(()=>resolveLabMechanicalActions(p,s,{...e,engineActions:[{ruleId:"cast",count:7}]}),/INSUFFICIENT/);
 assert.throws(()=>resolveLabMechanicalActions(p,s,{...e,time:"D1 00:01"}),/TIME_INSUFFICIENT/);
 assert.throws(()=>resolveLabMechanicalActions(p,s,{...e,effects:{resources:{mana:10}}}),/CONFLICT/);
});
Deno.test("Due work transitions only upon explicitly defined rule; unsupported work stays unresolved",()=>{
 const p=pack(),s=session();
 s.worldProjects={job:{ownerNpcId:"witness",originRef:"news",title:"Research",stage:"samples",status:"active",privacy:"hidden",
 startedMinute:1440,lastReviewMinute:1440,nextReviewMinute:1450,revision:1,latestEvidenceRef:"news"}};
 let r=planAutonomousTurn(p,s,event());assert.deepEqual(r.receipt.unresolvedProjectIds,["job"]);
 p.autonomyRules!.projects=[{projectId:"job",fromStage:"samples",toStage:"catalogued",status:"completed",action:"Catalogue samples",outcome:"Samples entered in the catalogue."}];
 r=planAutonomousTurn(p,s,event());assert.deepEqual(r.receipt.projectIds,["job"]);
 const next=applyGuardedLabEvent(s,p,event(),1,undefined,undefined,{event:r.event,reviewedActors:r.receipt.reviewedActors}).next;
 assert.equal(next.worldProjects?.job.status,"completed");
});
Deno.test("Transformative evidence triggers only a representative who knows the relevant fact",()=>{
 const p=pack(),s=session();
 s.worldEvidence={device:{factId:"device",sourceRef:"news",statement:"A rare device was observed",scope:"one device",
 kind:"observed",level:"established",significance:"transformative",observedBy:["witness"],locationId:"port"}};
 p.autonomyRules!.reactions=["witness","remote"].map(actorId=>({id:"assess."+actorId,actorId,terms:["device"],minimum:"transformative",stance:"approach",
 action:"Open a private assessment",outcome:"An assessment was initiated; no technical claim has been verified.",delayMinutes:5}));
 let auto=planAutonomousTurn(p,s,event());
 assert.deepEqual(auto.receipt.reactionIds,["assess.witness.device"]);
 const next=applyGuardedLabEvent(s,p,event(),1,undefined,undefined,{event:auto.event,reviewedActors:auto.receipt.reviewedActors}).next;
 assert.equal(next.npcs.witness.decisions?.["reaction.assess.witness.device"].stance,"approach");
 assert.equal(next.npcs.remote.decisions?.["reaction.assess.remote.device"],undefined);
 auto=planAutonomousTurn(p,next,event("turn2","D1 00:25"));assert.equal(auto.receipt.reactionIds.length,0);
});

Deno.test("Exact time supports Somnia and Stella sub-minute clocks, rejects backdating and unconfigured year crossings",async()=>{
 const {elapsedLabMs}=await import("../src/rpg_lab_v1/game_clock.ts");
 assert.equal(elapsedLabMs("Д12 14:02:15.382","Д12 14:06:15.382"),240000);
 assert.equal(elapsedLabMs("742.198 03:37:54.065","742.198 03:38:00.000"),5935);
 assert.equal(elapsedLabMs("D12 14:02:15,75","D12 14:02:16.125"),375);
 assert.throws(()=>elapsedLabMs("742.366 23:59","743.001 00:00"),/CALENDAR_BOUNDARY/);
 const p=pack(),s=session();s.gameClock="D1 00:00:59.900";
 p.actionRules!.cast={maxCount:30,secondsPerUse:2,resourceFormulas:{mana:"cast_cost"}};
 assert.throws(()=>resolveLabMechanicalActions(p,s,{...event("e","D1 00:01:00"),engineActions:[{ruleId:"cast",count:1}]}),/TIME_INSUFFICIENT/);
 assert.throws(()=>applyGuardedLabEvent(s,p,event("e","D1 00:00:59.800"),1),/CLOCK_REGRESSION/);
 const x=resolveLabMechanicalActions(p,s,{...event("e","D1 00:01:03.900"),engineActions:[{ruleId:"cast",count:2}]});
 assert.equal(x.receipt[0].minutes,4/60);
});
Deno.test("Continuous processes conserve coupled stocks, start on next interval, stop when capacity reached",async()=>{
 const {resolveLabContinuousProcesses}=await import("../src/rpg_lab_v1/continuous_process.ts");
 const p=pack(),s=session();
 p.resources={...p.resources,raw:{min:0,max:100},work:{min:0,max:100},active:{min:0,max:1}};
 s.player.resources={...s.player.resources,raw:20,work:5,active:1};s.gameClock="742.198 10:33:00";
 p.continuousRules={factory:{activeResource:"active",resourceRatesPerHour:{raw:-17.0775,work:17.0775}}};
 validateLabPack(p);
 const e=event("turn1","742.198 10:34:00");
 let r=resolveLabContinuousProcesses(p,s,e);
 assert.ok(Math.abs((r.event.effects?.resources?.work??0)-0.284625)<1e-10);
 assert.ok(Math.abs((r.event.effects?.resources?.raw??0)+0.284625)<1e-10);
 s.player.resources.raw=0.1;r=resolveLabContinuousProcesses(p,s,e);
 assert.ok(Math.abs((r.event.effects?.resources?.work??0)-0.1)<1e-10);
 assert.ok(r.receipt[0].workedSeconds<60);
 s.player.resources.active=0;r=resolveLabContinuousProcesses(p,s,{...e,effects:{resources:{active:1}}},true);
 assert.equal(r.receipt.length,0);
 assert.throws(()=>resolveLabContinuousProcesses(p,s,{...e,effects:{resources:{work:9}}}),/MANUAL_DELTA_FORBIDDEN/);
});

Deno.test("Long prose source retains latest corrections; structured files remain strict",async()=>{
 const {readDriveSourceText}=await import("../src/rpg_lab_v1/google_drive.ts");
 const {mergeGoogleProjectSources}=await import("../src/rpg_lab_v1/google_merge.ts");
 const text="АКТУАЛЬНО Д12, T1005 → 1006\n"+"Старый журнал 🌙.\n".repeat(30000)+"\nE1009 | new state\nR1009-REPLAY | corrected response.";
 const large=await readDriveSourceText(new Response(text),true);
 assert.equal(large.abridged,true);assert.ok(large.text.length<90000);assert.ok(large.text.includes("R1009-REPLAY"));
 const r=mergeGoogleProjectSources(pack(),[{id:"fixture",name:"08 — Текущее сохранение",mimeType:"application/vnd.google-apps.document",modifiedTime:"",...large}]);
 assert.equal(r.notes[0].checkpointAudit?.headerTurn,1005);
 assert.equal(r.notes[0].checkpointAudit?.latestTurn,1009);
 assert.equal(r.notes[0].checkpointAudit?.staleHeader,true);
 assert.ok(r.notes[0].excerpt.includes("R1009-REPLAY"));
 assert.equal(r.imported.length,0);
 await assert.rejects(readDriveSourceText(new Response(text),false),/TEXT_LIMIT/);
});

Deno.test("Zero-delay faction reacts on the same witnessed discovery; superseded evidence is not resurrected",()=>{
 const p=pack(),s=session();
 p.autonomyRules={reactions:[{id:"assess",actorId:"listener",terms:["device"],minimum:"transformative",stance:"approach",action:"Assess",outcome:"An assessment began.",delayMinutes:0}]};
 s.roleplayGuard=undefined;
 const time="D1 00:01";
 const e:LabTurnWithPlan={...event("discover",time),knownBy:["listener"],observations:[{npcId:"listener",channel:"seen",perceivedFact:"A rare device",learnedAt:time,confidence:"certain",salience:"important",privacy:"private"}],
  worldEvidence:[{factId:"newdevice",statement:"A rare device",scope:"one device",kind:"observed",level:"established",significance:"transformative",observedBy:["listener"]}]};
 const r=planAutonomousTurn(p,s,e);
 assert.deepEqual(r.receipt.reactionIds,["assess.newdevice"]);
 const next=applyGuardedLabEvent(s,p,e,1,undefined,undefined,{event:r.event,reviewedActors:r.receipt.reviewedActors}).next;
 assert.equal(next.npcs.listener.decisions?.["reaction.assess.newdevice"].stance,"approach");
 const other=structuredClone(s);
 other.worldEvidence={old:{factId:"old",sourceRef:"news",statement:"A rare device",scope:"one device",kind:"observed",level:"established",significance:"transformative",observedBy:["witness"]},
  corrected:{factId:"corrected",sourceRef:"corr",statement:"Misclassified observation",scope:"same object",kind:"observed",level:"established",significance:"notable",observedBy:["witness"],supersedesFactId:"old"}};
 p.autonomyRules!.reactions![0].actorId="witness";
 assert.deepEqual(planAutonomousTurn(p,other,event()).receipt.reactionIds,[]);
});

Deno.test("More than 32 independent one-shot tasks do not exhaust the NPC decision window or repeat",async()=>{
 const {planNpcMemoryWindow}=await import("../src/rpg_lab_v1/npc_memory_archive.ts");
 const p=pack();let s=session();s.roleplayGuard=undefined;
 p.autonomyRules={scheduled:Array.from({length:60},(_,i)=>({id:"work"+i,actorId:"remote",minute:1440+i,
  action:"Perform scheduled work",outcome:"The approved check finished.",privacy:"hidden" as const}))};
 const executed=new Set<string>(),archived=new Set<string>();
 for(let i=1;i<=70;i++){
  const plan=planNpcMemoryWindow(s);s=plan.working;
  for(const d of plan.decisions){assert.ok(!archived.has(d.decision.subjectId));archived.add(d.decision.subjectId);}
  const e=event("turn"+i,"D1 "+String(Math.floor(i/60)).padStart(2,"0")+":"+String(i%60).padStart(2,"0"));
  const r=planAutonomousTurn(p,s,e);
  for(const id of r.receipt.scheduledIds){assert.ok(!executed.has(id));executed.add(id);}
  s=applyGuardedLabEvent(s,p,e,i,undefined,undefined,{event:r.event,reviewedActors:r.receipt.reviewedActors}).next;
 }
 assert.equal(executed.size,60);assert.ok(archived.size>0);
 assert.equal(archived.size,Object.keys(s.npcs.remote.autonomyHistory??[]).length);
});
