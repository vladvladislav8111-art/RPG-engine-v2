import assert from "node:assert/strict";
import {indexDocumentSources,lookupDocumentRecord,paragraphFingerprint,prepareDocumentTurn,planDocumentTurnWrite,type DocEvent,type DocReality,type DocumentSource} from "../src/rpg_lab_v1/document_journal.ts";
import {evaluateMechanicGraph,type MechanicGraph} from "../src/rpg_lab_v1/mechanic_graph.ts";
import {hydrateDocumentTurns} from "../src/rpg_lab_v1/document_bridge.ts";
import type {WorldV3BatchRequest} from "../src/world_sim_v3/runtime_facade.ts";
const original="E100 | D2 10:00. NPC-A saw blue butterflies and heard the word moonflower. NPC-B did not attend.";
const hash=paragraphFingerprint(original);
const recall={code:"09",hash,sourceRef:"E100",npcId:"NPC-A",start:original.indexOf("NPC-A"),end:original.indexOf(" NPC-B"),categories:["D"],importance:10,cues:["moonflower"]};
const baseline:DocReality={id:"guild.rank",revision:1,stage:"preparation",title:"Rank reform",description:"Pilot authorized, not active",effectiveAt:"D2 10:00",sourceRef:"E100",policy:{scope:"guild",ranks:["iron","bronze","gold"]}};
const fixture=():DocumentSource[]=>[
 {code:"08",documentId:"master_document_fixture_00001",revision:"r1",tabId:"t.0",text:"E101 | D2 10:00→10:01. T1=101\nE101 | correction T1=101\n↳ REF 09 | E100 | #"+hash+" · оригинал записи; не новое событие.\nRPG_WORLD_BASELINE_V2 | "+JSON.stringify(baseline)+"\nRPG_RECALL_INDEX_V2 | "+JSON.stringify(recall)},
 {code:"09",documentId:"archive_document_fixture_0001",revision:"r2",text:original},
 {code:"06",documentId:"profile_document_fixture_0001",revision:"r3",text:"NPC-A | Alice | Curious\nNPC-B | Bob | Serious"}
];
const event=(n:number,time="D2 10:02"):DocEvent=>({sourceRef:"E"+n,time,summary:"Private meeting",knownBy:["NPC-A"],observations:[{npcId:"NPC-A",fact:"A shared memory",channel:"experienced",confidence:"certain",privacy:"private"}],episode:{categories:["P"],importance:9,spans:[{text:"I remember the moonflower.",knownBy:["NPC-A"],cues:["moonflower"]}]}});
const append=(src:DocumentSource[],e:DocEvent,previous:string)=>{const plan=planDocumentTurnWrite(src,src[0].revision,previous,e);src[0].text+=plan.requests.map(r=>r.insertText.text).join("");src[0].revision="r"+e.sourceRef;return plan;};
Deno.test("document pointers remain exact, historical evidence owner-only, legacy is GM-only",()=>{
 const src=fixture(),index=indexDocumentSources(src);
 assert.equal(index.missing.length,0);assert.equal(index.lastAnchor?.time,"D2 10:01");
 const result=prepareDocumentTurn(src,{utterance:"moonflower",npcIds:["NPC-A","NPC-B"]});
 assert.equal(result.actors[0].historicalRecall[0].excerpt,original.slice(recall.start,recall.end));
 assert.equal(result.actors[1].historicalRecall.length,0);
 assert.equal(result.actors[0].memories.length,0);
 assert.equal(lookupDocumentRecord(src,"09",hash).parts.join(""),original);
 assert.equal(result.actors[0].coreCandidate,"NPC-A | Alice | Curious");
 assert.equal(prepareDocumentTurn(src.filter(x=>x.code!=="09"),{utterance:"moonflower",npcIds:["NPC-A"]}).unresolvedPointerCount,2);
});
Deno.test("document CAS, turn sequence, chronology, and memory ownership",()=>{
 const src=fixture(),e=event(102);
 assert.throws(()=>planDocumentTurnWrite(src,"wrong","E101",e),/STALE_MASTER/);
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",event(103)),/TURN_SEQUENCE/);
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",event(102,"D2 09:00")),/CLOCK_REGRESSION/);
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",{...e,episode:{...e.episode,spans:[{text:"secret",knownBy:["NPC-B"]}]}}),/WITNESS/);
 const plan=append(src,{...e,links:[{sourceRef:"E100",npcId:"NPC-A",relation:"cue"}]},"E101");
 assert.equal(plan.writeControl.requiredRevisionId,"r1");
 assert.equal(plan.committed,false);
 assert.equal(prepareDocumentTurn(src,{utterance:"moonflower",npcIds:["NPC-A","NPC-B"]}).actors[0].memories[0].excerpts[0].text,"I remember the moonflower.");
 assert.throws(()=>planDocumentTurnWrite(src,src[0].revision,"E102",e),/DUPLICATE_EVENT/);
});
Deno.test("world reality changes persist and active rank policy gates access",()=>{
 const src=fixture(),q={policyId:"guild.rank",rank:"iron",requiredRank:"bronze"};
 assert.equal(prepareDocumentTurn(src,{utterance:"",npcIds:[],rankCheck:q}).rank?.allowed,null);
 append(src,{...event(102),realities:[{...baseline,revision:2,stage:"active",sourceRef:"E102",effectiveAt:"D2 10:02"}]},"E101");
 for(let n=103;n<=152;n++)append(src,event(n),"E"+(n-1));
 const r=prepareDocumentTurn(src,{utterance:"moonflower",npcIds:["NPC-A"],rankCheck:q});
 assert.equal(r.rank?.allowed,false);assert.equal(r.anchor.sourceRef,"E152");
 assert.equal(r.actors[0].historicalRecall.length,1);
 assert.equal(prepareDocumentTurn(src,{utterance:"",npcIds:[],rankCheck:{...q,rank:"gold"}}).rank?.allowed,true);
});
const graph:MechanicGraph={revision:1,inputs:["int","level"],nodes:{mana:"int * 5",power:"mana * level",next:"power + 1"},items:{ring:{modifiers:[{target:"mana",operation:"add",expression:"10"},{target:"power",operation:"multiply",expression:"2",requiresTags:["battle"],uniqueGroup:"boost"}]}}};
Deno.test("formula graph recalculates dependency chain with unique group and equipment removal",()=>{
 const equipped=[{instanceId:"ring1",itemId:"ring"},{instanceId:"ring2",itemId:"ring"}];
 assert.deepEqual(evaluateMechanicGraph(graph,{int:10,level:2},equipped,["battle"]).values,{mana:70,power:280,next:281});
 assert.equal(evaluateMechanicGraph(graph,{int:20,level:3},equipped,["battle"]).values.power,720);
 assert.equal(evaluateMechanicGraph(graph,{int:20,level:3}).values.power,300);
 assert.throws(()=>evaluateMechanicGraph({...graph,nodes:{...graph.nodes,mana:"next"}},{int:10,level:3}),/CYCLE|cycle/i);
});
Deno.test("document bridge reads sources once, never writes server state",async()=>{
 const src=fixture(),calls:string[]=[];
 const req={saveId:"not-used",jobs:[{operation:"world_review",payload:{rpgLabDocumentV2:{mode:"prepare",sources:src.map(({code,documentId})=>({code,documentId})),request:{utterance:"moonflower",npcIds:["NPC-A"]}}}}]} as unknown as WorldV3BatchRequest;
 req.jobs.push({...req.jobs[0]});
 const result=await hydrateDocumentTurns(req,async id=>{calls.push(id);const d=src.find(x=>x.documentId===id)!;return {text:d.text,revisionId:d.revision,tabId:d.tabId};});
 assert.equal(calls.length,3);assert.equal(result.jobs.length,2);
 assert.equal((result.jobs[0].payload.rpgLabDocumentResolvedV2 as {committed:boolean}).committed,false);
});
Deno.test("world rank decision and mechanical ledger reject contradiction",()=>{
 const src=fixture();
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",{...event(102),rankUses:[{policyId:"guild.rank",rank:"iron",requiredRank:"gold",allowed:true}]}),/RANK_DECISION/);
 append(src,{...event(102),mechanicalChanges:[{key:"hero.hp",before:100,after:90,sourceRef:"E102"}],realities:[{...baseline,revision:2,stage:"active",sourceRef:"E102",effectiveAt:"D2 10:02"}]},"E101");
 assert.throws(()=>planDocumentTurnWrite(src,src[0].revision,"E102",{...event(103),mechanicalChanges:[{key:"hero.hp",before:100,after:80,sourceRef:"E103"}]}),/MECHANICAL_BEFORE_MISMATCH/);
 assert.throws(()=>planDocumentTurnWrite(src,src[0].revision,"E102",{...event(103),rankUses:[{policyId:"guild.rank",rank:"iron",requiredRank:"gold",allowed:true}]}),/RANK_DECISION/);
});
Deno.test("read-only Docs without revision still support recall; only editor CAS revision can plan writes",async()=>{
 const src=fixture(),sources=src.map(({code,documentId})=>({code,documentId}));
 const loader=(id:string)=>{const d=src.find(x=>x.documentId===id)!;return Promise.resolve({text:d.text,revisionId:null,tabId:d.tabId});};
 const envelope=(spec:Record<string,unknown>)=>({expectedSaveId:"LAB-DOCS",jobs:[{id:"doc",operation:"world_review",payload:{rpgLabDocumentV2:{sources,...spec}}}]} as WorldV3BatchRequest);
 const view=await hydrateDocumentTurns(envelope({mode:"prepare",request:{utterance:"moonflower",npcIds:["NPC-A"]}}),loader);
 const prepared=view.jobs[0].payload.rpgLabDocumentResolvedV2 as {masterRevision:string;masterRevisionKind:string;actors:{historicalRecall:unknown[]}[]};
 assert.match(prepared.masterRevision,/^sha256:[a-f0-9]{64}$/);assert.equal(prepared.masterRevisionKind,"content_digest");
 assert.equal(prepared.actors[0].historicalRecall.length,1);
 const spec={mode:"plan_write",expectedRevision:prepared.masterRevision,expectedPrevious:"E101",event:event(102)};
 await assert.rejects(hydrateDocumentTurns(envelope(spec),loader),/CONNECTOR_REVISION_REQUIRED/);
 const planned=await hydrateDocumentTurns(envelope({...spec,connectorRevision:"editor-cas-revision"}),loader);
 const plan=planned.jobs[0].payload.rpgLabDocumentResolvedV2 as {writeControl:{requiredRevisionId:string};committed:boolean;connectorRevisionRequiresFreshMasterRead:boolean};
 assert.equal(plan.writeControl.requiredRevisionId,"editor-cas-revision");assert.equal(plan.committed,false);assert.equal(plan.connectorRevisionRequiresFreshMasterRead,true);
 src[0].text+="\nnew editor content";
 await assert.rejects(hydrateDocumentTurns(envelope({...spec,connectorRevision:"editor-cas-revision"}),loader),/STALE_MASTER/);
});
Deno.test("scene retains personal identity anchors without a cue and flags stale state; graph loads from skill document",()=>{
 const src=fixture();
 src[2].text="NPC-A | Alice | Curious\nSTATE NPC-A | T1: obsolete\nNPC-B | Bob | Serious\n";
 src.push({code:"04",documentId:"skill_document_fixture_0001",revision:"r4",text:"RPG_MECHANIC_GRAPH_V1 | "+JSON.stringify(graph)});
 src.push({code:"07",documentId:"calendar_document_fixture_001",revision:"r5",text:"E101 | NPC-A scheduled an appointment tomorrow."});
 const view=prepareDocumentTurn(src,{utterance:"unrelated",npcIds:["NPC-A","NPC-B"],graph:{sourceCode:"04",base:{int:10,level:2}}});
 assert.equal(view.actors[0].historicalRecall.length,0);
 assert.equal(view.actors[0].identityAnchors.length,1);
 assert.equal(view.actors[1].identityAnchors.length,0);
 assert.equal(view.actors[0].coreCandidate,"NPC-A | Alice | Curious");
 assert.equal(view.actors[0].legacyStateCandidate[0].notCurrentProof,true);
 assert.equal(view.actors[0].scheduleGmCandidates[0].sourceRef,"E101");
 assert.equal(view.mechanical?.values.power,100);
});
import {planDocumentViewRepair} from "../src/rpg_lab_v1/document_journal.ts";
const multiFixture=()=>{
 const src=fixture(),codes=Array.from({length:15},(_,i)=>String(i).padStart(2,"0"));
 for(const code of codes)if(!src.some(d=>d.code===code))src.push({code,documentId:"document_fixture_"+code+"_long_id",revision:"r"+code,text:"existing "+code});
 src[0].text+="\nRPG_MULTIDOC_V1 | "+JSON.stringify({version:1,requiredSources:codes});
 const h=src.find(d=>d.code==="01")!;
 h.text+="\nRPG_HERO_PRESENTATION_V1 | "+JSON.stringify({appearance:"silver hair",aura:"relaxation; no automatic affection"});
 for(const [key,value] of Object.entries({"hero.form":"male","hero.equipmentVisibility":"hidden","hero.auraMode":"free","hero.posture":"sitting","hero.location":"guild","hero.activeContact":"NPC-A, 5 minutes"}))h.text+="\nRPG_STATE_VIEW_V1 | "+JSON.stringify({key,value,sourceRef:"E101"});
 return src;
};
function applyViews(src:DocumentSource[],plans:NonNullable<ReturnType<typeof planDocumentTurnWrite>["projectionPlans"]>){
 for(const p of plans){const d=src.find(x=>x.documentId===p.documentId)!;assert.equal(d.revision,p.writeControl.requiredRevisionId);
  for(const req of p.requests){
   if("insertText" in req&&req.insertText)d.text+=req.insertText.text;
   else if("replaceAllText" in req&&req.replaceAllText){const r=req.replaceAllText;assert.equal(d.text.split(r.containsText.text).length,2);d.text=d.text.replace(r.containsText.text,r.replaceText);}
  }d.revision+="x";
 }
}
Deno.test("profile is compulsory, current presentation independent of query; route journal changes into existing documents",()=>{
 const src=multiFixture();
 assert.throws(()=>prepareDocumentTurn(src.filter(d=>d.code!=="01"),{utterance:"hi",npcIds:["NPC-A"]}),/SOURCE_REQUIRED:01/);
 const initial=prepareDocumentTurn(src,{utterance:"hi",npcIds:["NPC-A"]});
 assert.equal(initial.heroPresentation?.identity.appearance,"silver hair");
 assert.equal(initial.heroPresentation?.current.find(r=>r.key==="hero.auraMode")?.value,"free");
 const e={...event(102),stateChanges:[{code:"01" as const,key:"hero.equipmentVisibility",before:"hidden",value:"visible"},{code:"14" as const,key:"inventory.sword.quantity",value:1}],mechanicalChanges:[{key:"skill.fire.level",before:1,after:2,sourceRef:"E102"}],actorChanges:[{npcId:"NPC-A",axis:"schedule" as const,key:"tomorrow",value:"meeting",sourceRef:"E102"}]};
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",{...e,stateChanges:[{code:"01",key:"hero.equipmentVisibility",before:"wrong",value:"visible"}]}),/BEFORE_MISMATCH/);
 const plan=append(src,e,"E101");assert.deepEqual(plan.projectionPlans?.map(p=>p.code).sort(),["01","04","06","07","14"]);
 assert.equal(plan.applyOrder,"08_FIRST_THEN_VIEWS");
 const partial=prepareDocumentTurn(src,{utterance:"hi",npcIds:["NPC-A"]});
 assert.equal(partial.documentViews?.readyForPlay,false);assert.equal(partial.documentViews?.pendingCount,5);
 assert.equal(partial.heroPresentation?.current.find(r=>r.key==="hero.equipmentVisibility")?.value,"visible");
 assert.throws(()=>planDocumentTurnWrite(src,src[0].revision,"E102",event(103)),/STATE_VIEWS_PENDING/);
 applyViews(src,plan.projectionPlans!.filter(p=>p.code==="01"));
 const repair=planDocumentViewRepair(src,src[0].revision,"E102");assert.equal(repair.pendingCount,4);
 applyViews(src,repair.projectionPlans);
 assert.equal(prepareDocumentTurn(src,{utterance:"hi",npcIds:["NPC-A"]}).documentViews?.readyForPlay,true);
 assert.equal(planDocumentViewRepair(src,src[0].revision,"E102").pendingCount,0);
 const next=append(src,{...event(103),stateChanges:[{code:"01",key:"hero.equipmentVisibility",before:"visible",value:"hidden"}]},"E102");
 applyViews(src,next.projectionPlans!);
 const hero=src.find(d=>d.code==="01")!;
 assert.equal(hero.text.split('"key":"hero.equipmentVisibility"').length,2);
 assert.equal(prepareDocumentTurn(src,{utterance:"hi",npcIds:["NPC-A"]}).heroPresentation?.current.find(r=>r.key==="hero.equipmentVisibility")?.value,"hidden");
});
Deno.test("multi-document plan requires editor CAS for every affected read-only source",()=>{
 const src=multiFixture(),d=src.find(x=>x.code==="01")!;d.revisionKind="content_digest";d.revision="sha256:example";
 const e={...event(102),stateChanges:[{code:"01" as const,key:"hero.form",before:"male",value:"female"}]};
 assert.throws(()=>planDocumentTurnWrite(src,"r1","E101",e),/CONNECTOR_REVISION_REQUIRED:01/);
 const p=planDocumentTurnWrite(src,"r1","E101",e,undefined,{"01":"editor-rev"});
 assert.equal(p.projectionPlans?.find(p=>p.code==="01")?.writeControl.requiredRevisionId,"editor-rev");
});
