import assert from "node:assert/strict";
import {captureEpisodeSpans,episodeIndex,rankMemories,validateEpisode,type Episode} from "../src/rpg_lab_v1/episode.ts";
import {runRule,legacyVolley,volleyValues} from "../src/rpg_lab_v1/rulebook.ts";
import {generateBiome,somniaBiomes,biomeLayout,createBiomeRun} from "../src/rpg_lab_v1/biome_catalog.ts";
import {applyConfirmedLabEvent,type LabConfirmedEvent} from "../src/rpg_lab_v1/events.ts";
import {hydrateLabBridgeRequest} from "../src/rpg_lab_v1/bridge.ts";
import {planAutonomousTurn} from "../src/rpg_lab_v1/autonomous_turn.ts";
import type {LabPack} from "../src/rpg_lab_v1/engine.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
import type {WorldV3BatchRequest} from "../src/world_sim_v3/runtime_facade.ts";
const npc=(name:string)=>({name,canonRef:"canon."+name,traits:["Observant"],goals:["Own plans"],knownFacts:[]});
const pack:LabPack={schema:"RPG_LAB_PACK_V1",projectId:"episode_test",worldId:"test.world",
 formulas:{},resources:{hp:{min:0,max:100}},lootTables:{},prices:{},economy:{taxRate:0},
 locations:{room:{name:"Room",kind:"room",neighbors:{}}},npcProfiles:{freya:npc("Freya"),loki:npc("Loki")},progression:{}};
const session:LabSession={schema:"RPG_LAB_SESSION_V1",projectId:pack.projectId,sessionId:"isolated",
 gameClock:"D1 08:00",player:{resources:{hp:100},stats:{},inventory:{},locationId:"room"},discovered:["room"],npcs:{},events:[]};
const secret="Лунная орхидея — наш знак.";
const episode:Episode={categories:["R","P","D"],importance:8,personalImportance:{freya:10,loki:2},spans:[
 {text:secret,knownBy:["freya"],context:"Произнесено во сне.",cues:["орхидея"]},
 {text:"Встретились у входа.",knownBy:["loki"]}
]};
const event:LabConfirmedEvent={sourceRef:"e100",kind:"scene",time:"D1 08:10",summary:"Разговор.",knownBy:["freya","loki"],gmConfirmed:true,episode,
 observations:["freya","loki"].map(npcId=>({npcId,channel:"experienced",perceivedFact:"Разговор.",learnedAt:"D1 08:10",confidence:"certain",salience:"ordinary",privacy:"private"}))};
Deno.test("Rule definitions allow thresholds and dependent outputs, reject cycles and unknown input",()=>{
 const inputs={level:50,INT:100,WIS:90,charge:4,costMultiplier:.8055,chargeBonus:0,castMultiplier:1,damageMultiplier:1};
 const r=volleyValues(undefined,inputs);assert.equal(r.values.count,10);
 assert.equal(r.values.maxCharge,6);
 const book={x:{revision:1,inputs:["level"],outputs:{value:"level*2",cost:"value+1"}}};
 assert.deepEqual(runRule(book,"x",{level:5}).outputs,{value:10,cost:11});
 assert.throws(()=>runRule(book,"x",{wrong:5}),/INPUTS/);
 assert.throws(()=>runRule({x:{revision:1,inputs:[],outputs:{a:"b",b:"a"}}},"x",{}),/CYCLE/);
 assert.equal(legacyVolley.revision,1);
});
Deno.test("Procedural family: same seed same profile, many levels, reject out-of-range",()=>{
 const families={cave:{profileId:"a004",level:[10,90] as [number,number],rooms:[3,12] as [number,number],span:[30,200] as [number,number],variancePercent:10}};
 const at=(l:number,s:number)=>generateBiome(somniaBiomes,families,"cave",l,s);
 assert.deepEqual(at(40,123),at(40,123));
 assert.notDeepEqual(at(40,123),at(40,124));
 assert.ok(at(55,123).creatures[0].hp>at(10,123).creatures[0].hp);
 for(let i=10;i<=90;i++)assert.equal(biomeLayout(createBiomeRun(at(i,i),i)).length,at(i,i).rooms);
 assert.throws(()=>at(91,1),/FAMILY_LEVEL/);
});
Deno.test("Capture exact excerpt, private index and validation of witnesses",()=>{
 const source="лишнее\n"+secret+"\nдругая сцена";
 assert.equal(captureEpisodeSpans(source,[{start:7,end:7+secret.length,knownBy:["freya"]}])[0].text,secret);
 assert.throws(()=>validateEpisode(episode,["freya","loki"],["loki"]),/WITNESS/);
 const copy=applyConfirmedLabEvent(session,pack,event);
 const fm=copy.npcs.freya.memories[0],lm=copy.npcs.loki.memories[0];
 assert.equal(fm.episodeIndex!.importance,10);assert.equal(lm.episodeIndex!.importance,2);
 assert.ok(fm.episodeIndex!.tokens.includes("орхидея"));assert.ok(!lm.episodeIndex!.tokens.includes("орхидея"));
 assert.equal(rankMemories([fm,lm],"loki","орхидея",5,true).length,0);
 assert.equal(rankMemories([fm],"freya","орхидея",5,false).length,0);
 assert.equal(rankMemories([fm],"freya","орхидея",5,true)[0].m.sourceRef,"e100");
 assert.ok(!JSON.stringify(copy).includes(secret)); // precise excerpt lives in event receipt only
 assert.deepEqual(fm.episodeIndex,episodeIndex(episode,"freya"));
});
Deno.test("Scene bridge recalls an archived exact cue automatically, does not transfer it to another NPC",async()=>{
 const confirmed=applyConfirmedLabEvent(session,pack,event);
 const loaded=structuredClone(confirmed);loaded.npcs.freya.memories=[];loaded.npcs.loki.memories=[];
 const req={expectedSaveId:session.sessionId,jobs:[{id:"scene",operation:"world_review",payload:{rpgLabSceneV1:{projectId:pack.projectId,sessionId:session.sessionId,npcIds:["freya","loki"],utterance:"Орхидея"}}}]} as WorldV3BatchRequest;
 const result=await hydrateLabBridgeRequest(req,async()=>({pack,revision:1}),undefined,async()=>({pack,packRevision:1,session:loaded,sessionRevision:2,
  readArchivedMemories:async()=>({freya:confirmed.npcs.freya.memories,loki:confirmed.npcs.loki.memories}),readEpisode:async()=>episode}));
 const payload=result.jobs[0].payload as {rpgLabSceneResolvedV1:{episodicRecall:{npcId:string;memories:{excerpts:{text:string}[]}[]}[]}};
 const [f,l]=payload.rpgLabSceneResolvedV1.episodicRecall;
 assert.equal(f.memories[0].excerpts[0].text,secret);assert.equal(l.memories.length,0);
 assert.equal(loaded.npcs.freya.memories.length,0);
});
Deno.test("Strict autonomy leaves unresolved work due rather than manufacturing a daily delay",()=>{
 const p:LabPack={...pack,autonomyRules:{profilePolicy:"profile_v1"},requireAutonomyResolution:true};
 const s:LabSession={...session,worldProjects:{test:{ownerNpcId:"freya",originRef:"e1",title:"Investigate",stage:"collect_information",status:"active",privacy:"hidden",startedMinute:480,lastReviewMinute:480,nextReviewMinute:481,revision:1,latestEvidenceRef:"e1"}}};
 const t=planAutonomousTurn(p,s,{sourceRef:"tick",kind:"world_tick",summary:"Tick",time:"D1 08:02",knownBy:[],gmConfirmed:true});
 assert.deepEqual(t.receipt.unresolvedProjectIds,["test"]);
 assert.equal(t.event.worldProjectChanges?.length,0);
 assert.equal(s.worldProjects!.test.nextReviewMinute,481);
});
Deno.test("Opt-in episode guard rejects uncategorized player turns; existing packs unchanged",()=>{
 const plain:LabConfirmedEvent={sourceRef:"turn",kind:"player_turn",time:"D1 08:02",summary:"Routine",knownBy:[],gmConfirmed:true};
 assert.throws(()=>applyConfirmedLabEvent(session,{...pack,requireEpisodeForPlayerTurns:true},plain),/EPISODE_REQUIRED/);
 assert.equal(applyConfirmedLabEvent(session,pack,plain).events.length,1);
 assert.equal(applyConfirmedLabEvent(session,{...pack,requireEpisodeForPlayerTurns:true},{...plain,episode:{categories:["B"],importance:1}}).events.length,1);
});
