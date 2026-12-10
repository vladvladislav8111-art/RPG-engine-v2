import test from "node:test";
import assert from "node:assert/strict";
import {applyConfirmedLabEvent,type LabConfirmedEvent} from "../src/rpg_lab_v1/events.ts";
import {mythicSchedule,previewLabMythicNetwork} from "../src/rpg_lab_v1/mythic_network.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
import type {LabPack} from "../src/rpg_lab_v1/engine.ts";
const pack:LabPack={schema:"RPG_LAB_PACK_V1",projectId:"mythic_lab",worldId:"danmachi.orario",
 formulas:{},resources:{},lootTables:{},prices:{},economy:{taxRate:0},locations:{},
 npcProfiles:{a:{name:"A",canonRef:"a",traits:[],goals:[],knownFacts:[]},
 b:{name:"B",canonRef:"b",traits:[],goals:[],knownFacts:[]}},progression:{}};
const fresh=():LabSession=>({schema:"RPG_LAB_SESSION_V1",projectId:pack.projectId,sessionId:"mythic_test",
 gameClock:"D0 08:00",player:{resources:{},stats:{},inventory:{}},discovered:[],npcs:{},events:[]});
const event=(ref:string,extra:Partial<LabConfirmedEvent>={}):LabConfirmedEvent=>({
 sourceRef:ref,time:"D0 08:00",summary:"Confirmed scene",kind:"world_scene",knownBy:[],gmConfirmed:true,...extra});
test("distinct posts, review due and acknowledged once without clock advance",()=>{
 let s=fresh();
 for(let i=1;i<=50;i++){
  s=applyConfirmedLabEvent(s,pack,event("evt."+i,{gmPostRef:"post."+i}));
  s=applyConfirmedLabEvent(s,pack,event("extra."+i,{gmPostRef:"post."+i}));
 }
 assert.equal(mythicSchedule(s).confirmedPosts,50);
 assert.deepEqual(mythicSchedule(s).checks.filter(x=>x.due).map(x=>x.interval),[5,10,20,25,50]);
 s=applyConfirmedLabEvent(s,pack,event("review",{mythicReview:{intervals:[5,10,20,25,50],summary:"Checked current evidence; no new action."}}));
 assert.equal(mythicSchedule(s).checks.some(x=>x.due),false);
 assert.throws(()=>applyConfirmedLabEvent(s,pack,event("review_again",{mythicReview:{intervals:[10],summary:"duplicate"}})),/NOT_DUE/);
 assert.equal(s.gameClock,"D0 08:00");
});
test("personal evidence, revisions, private output, no automatic consequences",()=>{
 let s=applyConfirmedLabEvent(fresh(),pack,event("song",{knownBy:["a"]}));
 const record={kind:"hypothesis" as const,ownerNpcId:"a",statement:"The song may be allegory",status:"active" as const,
 evidenceRefs:["song"],alternatives:"It may be fiction",confidence:"low" as const};
 const change={id:"theory",expectedRevision:0,record};
 assert.throws(()=>applyConfirmedLabEvent(s,pack,event("bad",{mythicChanges:[{...change,record:{...record,ownerNpcId:"b"}}]})),/PERSONAL_EVIDENCE/);
 s=applyConfirmedLabEvent(s,pack,event("think",{mythicChanges:[change]}));
 assert.equal(s.mythicNarrative?.records.theory.revision,1);
 assert.equal(previewLabMythicNetwork(pack,s,["b"],480).records.length,0);
 assert.equal(previewLabMythicNetwork(pack,s,["a"],480).gmOnly,true);
 assert.throws(()=>applyConfirmedLabEvent(s,pack,event("stale",{mythicChanges:[change]})),/REVISION_CONFLICT/);
 s=applyConfirmedLabEvent(s,pack,event("revise",{mythicChanges:[{...change,expectedRevision:1,record:{...record,status:"refuted"}}]}));
 assert.equal(s.mythicNarrative?.records.theory.history[0].status,"active");
 assert.deepEqual(s.player,fresh().player);
});

test("conflicts are not automatic relationship mutations; cross-owner private links blocked",()=>{
 let s=applyConfirmedLabEvent(fresh(),pack,event("witness",{knownBy:["a","b"]}));
 const r={kind:"conflict" as const,ownerNpcId:"a",statement:"A blames the traveler",status:"active" as const,
 evidenceRefs:["witness"],motive:"A lost an opportunity",perceivedLoss:"Plan failed",hidden:true};
 s=applyConfirmedLabEvent(s,pack,event("conflict",{mythicChanges:[{id:"conflict_a",expectedRevision:0,record:r}]}));
 const before=structuredClone(s.npcs);
 const theory={kind:"hypothesis" as const,ownerNpcId:"b",statement:"A might be hostile",status:"active" as const,
 evidenceRefs:["witness"],alternatives:"A may have changed plans",confidence:"low" as const,links:["conflict_a"]};
 assert.throws(()=>applyConfirmedLabEvent(s,pack,event("unknown_link",{mythicChanges:[{id:"guess",expectedRevision:0,record:theory}]})),/LINK_NOT_KNOWN/);
 assert.deepEqual(s.npcs,before);
 const p=previewLabMythicNetwork(pack,s,["b"],480);
 assert.equal(p.records.length,0);
 assert.equal(p.networkIndex.length,1);
 assert.equal(p.networkIndex[0].id,"conflict_a");
});
