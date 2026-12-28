/** Live, independently resumable proof of the new-project Docs route.
 * The fixture is synthetic; it cannot bind to or alter a real campaign. */
import {validateLabPack,type LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import type {LabWorldEvidence} from "./world_evidence.ts";
import type {LabWorldProject} from "./living_world.ts";
import {encodeLabPack,decodeLabPack,type LabStored} from "./storage_codec.ts";
import {encodeLabSession,decodeLabSession,type LabSessionStored} from "./session_storage.ts";
import {commitLabCampaignEventInKv} from "./http.ts";
import {readWorldRegistry} from "./world_registry_archive.ts";
import {migrationStateHash} from "./verified_chroma_backup.ts";
import {withRuntimeControl} from "../runtime_control_scope.ts";
import {withLabDocsScope} from "./google_docs_storage.ts";
import type {LabStorage} from "./lab_storage.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
const ROOT="rpg-lab-v1",SESSION="proof-v2";
export const STAGE6_PROJECT="labcore-playtest-20261229";
const PK=[ROOT,"projects",STAGE6_PROJECT],SK=[ROOT,"sessions",STAGE6_PROJECT,SESSION];
export const stage6ProofKey=[ROOT,"control",STAGE6_PROJECT,"proof-v2"];
export type Stage6Proof={version:"v2";turns:number;total:4;passed:boolean;archivedFacts:number;archivedProjects:number;
 timelineTicks:number;assessmentsCompleted:number;remoteReports:number;privateLeak:boolean;fuel:number;clock:string;
 duplicateRejected:boolean;terminalReuseRejected:boolean;correctionVerified:boolean};
export function stage6Fixture():{pack:LabPack;session:LabSession}{
 const npc=(name:string,faction:string)=>({name,canonRef:"synthetic."+name,traits:["methodical","cautious"],goals:["audit anomaly samples"],knownFacts:[],faction});
 const pack=validateLabPack({schema:"RPG_LAB_PACK_V1",projectId:STAGE6_PROJECT,worldId:"synthetic.lab",
  formulas:{consume:"-1"},resources:{fuel:{min:0,max:100}},lootTables:{},prices:{},economy:{taxRate:0},
  locations:{port:{name:"Relay port",kind:"room",neighbors:{}},office:{name:"Bureau",kind:"room",neighbors:{}},field:{name:"Survey field",kind:"region",neighbors:{}}},
  npcProfiles:{clerk:npc("clerk","bureau"),inspector:npc("inspector","bureau"),stranger:npc("stranger","unrelated")},
  progression:{},actionRules:{survey:{maxCount:10,minutesPerUse:1,resourceFormulas:{fuel:"consume"}}},
  autonomyRules:{profilePolicy:"profile_v1"}});
 // Historical fixture starts near both former capacities: 250 objective
 // facts and 120 completed jobs. Nothing here belongs to a user campaign.
 const worldEvidence:Record<string,LabWorldEvidence>={},worldProjects:Record<string,LabWorldProject>={};
 for(let i=0;i<250;i++)worldEvidence["oldfact"+i]={factId:"oldfact"+i,sourceRef:"history"+i,statement:"Routine calibration "+i,scope:"Synthetic routine record",kind:"observed",level:"established",significance:"routine",observedBy:["clerk"]};
 for(let i=0;i<120;i++)worldProjects["oldjob"+i]={ownerNpcId:"clerk",originRef:"history"+i,title:"Completed synthetic work "+i,
  stage:"closed",status:"completed",privacy:"hidden",startedMinute:1,lastReviewMinute:i+2,revision:3,latestEvidenceRef:"history"+i};
 const session:LabSession={schema:"RPG_LAB_SESSION_V1",projectId:STAGE6_PROJECT,sessionId:SESSION,gameClock:"D1 00:00",
  player:{resources:{fuel:100},stats:{},inventory:{},locationId:"field"},discovered:["field"],events:[],worldEvents:[],worldEvidence,worldProjects,
  npcs:{clerk:{locationId:"port",knownFacts:[],memories:[]},inspector:{locationId:"office",knownFacts:[],memories:[]},stranger:{locationId:"field",knownFacts:[],memories:[]}}};
 return {pack,session};
}
export function stage6Event(turn:number):LabTurnWithPlan{
 const time=["","D1 00:01","D1 00:02","D10 12:00","D10 12:01"][turn],sourceRef="v2turn"+turn;
 const observed=turn!==3,statement=turn===1?"Audit anomaly sample is unusually strong":turn===2?"Private anomaly calibration secret":"Corrected routine calibration";
 return {sourceRef,time,kind:"player_turn",summary:observed?"Recorded synthetic observation.":"Nine and a half days elapsed.",
  gmConfirmed:true,knownBy:observed?["clerk"]:[],engineActions:[{ruleId:"survey",count:turn===3?5:1}],
  ...(observed?{observations:[{npcId:"clerk",channel:"seen",perceivedFact:statement,learnedAt:time,confidence:"certain",salience:turn===4?"ordinary":"important",
   privacy:turn===2?"private":"public",locationId:"port"}],
   worldEvidence:[{factId:"newfact"+turn,statement,scope:"One synthetic sample",kind:"observed",level:"established",significance:turn===1?"transformative":"routine",
    observedBy:["clerk"],locationId:"port",...(turn===4?{supersedesFactId:"oldfact0"}:{})}]}:{})};
}
export async function advanceStage6Playtest(db:LabStorage,budget=2):Promise<Stage6Proof>{
 if(db.backend!=="google-docs"||!Number.isInteger(budget)||budget<1||budget>4)throw Error("LAB_STAGE6_TARGET_REQUIRED");
 const {pack,session}=stage6Fixture();
 return withRuntimeControl({runtimeMaintenance:false,runtimeControl:null,rpgLabAutonomous:true},async()=>{
  let rev=await withLabDocsScope(async()=>{
   const p=await db.get<LabStored>(PK),s=await db.get<LabSessionStored>(SK);
   if(!p.value&&!s.value){
    const commit=await db.atomic().check(p).check(s).set(PK,await encodeLabPack(pack,1,true)).set(SK,await encodeLabSession(session,pack,1,true)).commit();
    if(!commit.ok)throw Error("LAB_STAGE6_SEED_CONFLICT");return 1;
   }
   if(!p.value||!s.value||p.value.revision!==1||await migrationStateHash(await decodeLabPack(p.value))!==await migrationStateHash(pack))throw Error("LAB_STAGE6_SEED_MISMATCH");
   return s.value.revision;
  });
  if(rev<1||rev>5)throw Error("LAB_STAGE6_REVISION_INVALID");
  for(let i=0;i<budget&&rev<=4;i++,rev++){
   await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:STAGE6_PROJECT,sessionId:SESSION,expectedRevision:rev,expectedPackRevision:1,event:stage6Event(rev)}));
  }
  const s=await withLabDocsScope(async()=>{
   const saved=await db.get<LabSessionStored>(SK);
   if(saved.value?.revision!==rev)throw Error("LAB_STAGE6_READBACK");
   return decodeLabSession(saved.value,pack);
  });
  const archived=await withLabDocsScope(()=>readWorldRegistry(db,s));
  const remoteReports=s.npcs.inspector.memories.filter(m=>m.channel==="report"&&m.originSourceRef==="v2turn1").length;
  const privateLeak=s.npcs.inspector.memories.some(m=>m.originSourceRef==="v2turn2")||
   s.npcs.stranger.memories.some(m=>m.originSourceRef==="v2turn1"||m.originSourceRef==="v2turn2");
  const completed=Object.entries({...archived.projects,...s.worldProjects}).filter(([id,p])=>id.startsWith("policy.case.")&&p.status==="completed").length;
  let ticks=0;
  if(rev>=4){
   const event=await db.get<{autonomousTimeline?:{ticks:number}}>([ROOT,"event_refs",STAGE6_PROJECT,SESSION,"v2turn3"]);
   ticks=event.value?.autonomousTimeline?.ticks??0;
  }
  let duplicateRejected=false,terminalReuseRejected=false,correctionVerified=false;
  if(rev===5){
   const e=stage6Event(4);
   const fail=async(event:LabTurnWithPlan,code:string)=>{
    try{await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId:STAGE6_PROJECT,sessionId:SESSION,expectedRevision:5,event}));}
    catch(err){if(err instanceof Error&&err.message===code)return true;throw err;}
    throw Error("LAB_STAGE6_UNEXPECTED_COMMIT");
   };
   duplicateRejected=await fail({...e,sourceRef:"duplicate_fact_attempt",engineActions:undefined,
    worldEvidence:[{...e.worldEvidence![0],factId:"oldfact0",supersedesFactId:undefined}]},"LAB_WORLD_EVIDENCE_DUPLICATE_OR_BAD_ID");
   terminalReuseRejected=await fail({...e,sourceRef:"terminal_project_attempt",engineActions:undefined,worldEvidence:undefined,
    worldProjectChanges:[{projectId:"oldjob0",expectedRevision:0,record:{...archived.projects.oldjob0,originRef:"terminal_project_attempt",latestEvidenceRef:"terminal_project_attempt",revision:1}}]},"LAB_WORLD_PROJECT_ARCHIVED_TERMINAL");
   correctionVerified=s.worldEvidence?.newfact4?.supersedesFactId==="oldfact0"&&archived.facts.oldfact0?.sourceRef==="history0";
  }
  const turns=rev-1,fuel=100-turns-(turns>=3?4:0);
  if(s.player.resources.fuel!==fuel||privateLeak||
   (turns>=1&&(!archived.facts.oldfact0||!archived.projects.oldjob0))||
   (turns>=3&&(remoteReports!==1||completed<2||ticks<3))||
   (turns===4&&(!duplicateRejected||!terminalReuseRejected||!correctionVerified)))
   throw Error("LAB_STAGE6_ASSERTION_FAILED");
  const proof:Stage6Proof={version:"v2",turns,total:4,passed:turns===4,archivedFacts:Object.keys(archived.facts).length,
   archivedProjects:Object.keys(archived.projects).length,timelineTicks:ticks,assessmentsCompleted:completed,remoteReports,
   privateLeak,fuel,clock:s.gameClock,duplicateRejected,terminalReuseRejected,correctionVerified};
  await withLabDocsScope(async()=>{
   const old=await db.get<Stage6Proof>(stage6ProofKey);
   if((old.value?.turns??0)>=turns)return;
   if(!(await db.atomic().check(old).set(stage6ProofKey,proof).commit()).ok)throw Error("LAB_STAGE6_PROOF_CONFLICT");
  });
  return proof;
 });
}
