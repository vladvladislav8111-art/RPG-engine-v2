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
