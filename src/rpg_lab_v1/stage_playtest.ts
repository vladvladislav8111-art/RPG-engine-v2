/** Real semantic turns against the isolated Google Docs stage, never a user
 * campaign. The deterministic fixture is artificial, not imported lore.
 * Each tick is bounded and resumes from the persisted session CAS revision. */
import {validateLabPack,type LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import {encodeLabPack,decodeLabPack,type LabStored} from "./storage_codec.ts";
import {encodeLabSession,decodeLabSession,type LabSessionStored} from "./session_storage.ts";
import {commitLabCampaignEventInKv} from "./http.ts";
import type {LabStorage} from "./lab_storage.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
import {withRuntimeControl} from "../runtime_control_scope.ts";
import {withLabDocsScope} from "./google_docs_storage.ts";
import {migrationStateHash} from "./verified_chroma_backup.ts";
const ROOT="rpg-lab-v1",projectId="labcore-stage",sessionId="playtest-v1";
const packKey=[ROOT,"projects",projectId],sessionKey=[ROOT,"sessions",projectId,sessionId];
export const stagePlaytestKey=[ROOT,"control",projectId,"playtest-v1"];
export const STAGE_TEST_TURNS=16;
export type StagePlaytestStatus={version:"v1";turns:number;total:number;passed:boolean;clock:string;
 reportedOrigins:number;escalations:number;projectStatus:string|null;fuel:number;secretLeaked:boolean};
export function stageFixture():{pack:LabPack;session:LabSession}{
 const npc=(name:string)=>({name,canonRef:"synthetic."+name,traits:["methodical"],goals:["audit anomalies"],knownFacts:[]});
 const pack=validateLabPack({schema:"RPG_LAB_PACK_V1",projectId,worldId:"synthetic_lab",
  formulas:{fuel_spent:"-1"},resources:{fuel:{min:0,max:100}},lootTables:{},prices:{},economy:{taxRate:0},
  locations:{port:{name:"Relay port",kind:"room",neighbors:{}},office:{name:"Remote bureau",kind:"room",neighbors:{}},field:{name:"Survey field",kind:"region",neighbors:{}}},
  npcProfiles:{clerk:npc("clerk"),inspector:npc("inspector"),stranger:npc("stranger")},progression:{},
  actionRules:{survey:{maxCount:4,minutesPerUse:1,resourceFormulas:{fuel:"fuel_spent"}}},
  autonomyRules:{
   reports:[{id:"dispatch",speakerId:"clerk",listenerId:"inspector",terms:["anomaly"],delayMinutes:2}],
   reactions:[{id:"escalate",actorId:"inspector",terms:["anomaly"],minimum:"notable",stance:"approach",
    delayMinutes:1,cumulative:{minOrigins:3,minScore:3,project:{id:"audit",title:"Investigate anomalies",stage:"opened",reviewMinutes:2}},
    action:"Open independent case",outcome:"An official inquiry was opened pursuant to the recorded reports."}],
   projects:[
    {projectId:"audit",fromStage:"opened",toStage:"review",status:"active",action:"Assign analyst",outcome:"The analyst was assigned to cross-check the reports.",nextReviewMinutes:2},
    {projectId:"audit",fromStage:"review",toStage:"closed",status:"completed",action:"File assessment",outcome:"The bureau filed the assessment; the underlying physical cause remains unknown."}],
   scheduled:[{id:"daily",actorId:"stranger",minute:1450,action:"Audit own stock",outcome:"Stock count entered independently.",privacy:"hidden"}]
  }});
 const session:LabSession={schema:"RPG_LAB_SESSION_V1",projectId,sessionId,gameClock:"D1 00:00",
  player:{resources:{fuel:100},stats:{},inventory:{},locationId:"field"},discovered:["field"],events:[],worldEvents:[],
  npcs:{clerk:{locationId:"port",knownFacts:[],memories:[]},inspector:{locationId:"office",knownFacts:[],memories:[]},
   stranger:{locationId:"field",knownFacts:[],memories:[]}}};
 return {pack,session};
}
export function stageTestEvent(turn:number):LabTurnWithPlan{
 const time="D1 00:"+String(turn).padStart(2,"0"),sourceRef="probe"+turn;
 const observation=turn===1||turn===3||turn===5||turn===7;
 const secret=turn===7;
 const statement=secret?"Private anomaly calibration secret":"Measured anomaly sample "+turn;
 return {sourceRef,time,kind:"player_turn",summary:observation?"A survey observation was recorded.":"The survey continued.",
  gmConfirmed:true,knownBy:observation?["clerk"]:[],engineActions:[{ruleId:"survey",count:1}],
  ...(observation?{observations:[{npcId:"clerk",channel:"seen",perceivedFact:statement,learnedAt:time,confidence:"certain",
   salience:"important",privacy:secret?"private":"public",locationId:"port"}],
   // Multiple fact rows for the same first event must count as ONE origin.
   worldEvidence:Array.from({length:turn===1?3:1},(_,i)=>({factId:"fact"+turn+"_"+i,statement,scope:"One synthetic sample",
    kind:"observed" as const,level:"established" as const,significance:"notable" as const,observedBy:["clerk"],locationId:"port"}))}:{})};
}
function verifyTurn(s:LabSession,turn:number):StagePlaytestStatus{
 const origins=new Set(s.npcs.inspector.memories.filter(m=>m.channel==="report").map(m=>m.originSourceRef));
 const escalations=(s.worldEvents??[]).filter(w=>w.action==="Open independent case").length;
 const status=s.worldProjects?.audit?.status??null;
 const secretLeaked=s.npcs.inspector.memories.some(m=>m.originSourceRef==="probe7")||
  s.npcs.stranger.memories.some(m=>m.originSourceRef?.startsWith("probe"));
 // Expected timeline: reports reach inspector at 3, 5, 7; escalation at 8;
 // analyst assigned at 10 and file completed at 12.
 const count=turn>=7?3:turn>=5?2:turn>=3?1:0;
 const expected=turn>=12?"completed":turn>=10?"active":turn>=8?"accepted":null;
 if(s.player.resources.fuel!==100-turn||origins.size!==count||escalations!==Number(turn>=8)||
  status!==expected||secretLeaked||(turn>=10&&s.npcs.stranger.decisions?.["schedule.daily"]?.revision!==1))
  throw Error("LAB_STAGE_PLAYTEST_ASSERTION");
 return {version:"v1",turns:turn,total:STAGE_TEST_TURNS,passed:turn===STAGE_TEST_TURNS,clock:s.gameClock,
  reportedOrigins:origins.size,escalations,projectStatus:status,fuel:s.player.resources.fuel,secretLeaked};
}
export async function advanceStagePlaytest(db:LabStorage,budget=3):Promise<StagePlaytestStatus>{
 if(db.backend!=="google-docs"||!Number.isInteger(budget)||budget<1||budget>STAGE_TEST_TURNS)
  throw Error("LAB_STAGE_PLAYTEST_TARGET");
 // Read only from the precise stage scope; the pack cannot be replaced by an
 // imported campaign. The manifest pins the actual Google document.
 const fixture=stageFixture();
 return withRuntimeControl({runtimeMaintenance:false,runtimeControl:null,rpgLabAutonomous:true},async()=>{
  let seed=await withLabDocsScope(async()=>{
   const p=await db.get<LabStored>(packKey),s=await db.get<LabSessionStored>(sessionKey);
   if(!p.value&&!s.value){
    const done=await db.atomic().check(p).check(s).set(packKey,await encodeLabPack(fixture.pack,1,true))
      .set(sessionKey,await encodeLabSession(fixture.session,fixture.pack,1,true)).commit();
    if(!done.ok)throw Error("LAB_STAGE_PLAYTEST_SEED_CONFLICT");
    return {revision:1,session:fixture.session};
   }
   if(!p.value||!s.value||p.value.revision!==1||
    await migrationStateHash(await decodeLabPack(p.value))!==await migrationStateHash(fixture.pack))
    throw Error("LAB_STAGE_PLAYTEST_SEED_MISMATCH");
   return {revision:s.value.revision,session:await decodeLabSession(s.value,fixture.pack)};
  });
  let turn=seed.revision-1;
  if(turn<0||turn>STAGE_TEST_TURNS)throw Error("LAB_STAGE_PLAYTEST_REVISION");
  let report=verifyTurn(seed.session,turn);
  for(let i=0;i<budget&&turn<STAGE_TEST_TURNS;i++){
   await withLabDocsScope(()=>commitLabCampaignEventInKv(db,{projectId,sessionId,expectedPackRevision:1,
    expectedRevision:turn+1,event:stageTestEvent(turn+1)}));
   turn++;
   // Fresh scoped read, not an optimistic receipt or cached before-image.
   const saved=await withLabDocsScope(()=>db.get<LabSessionStored>(sessionKey));
   if(saved.value?.revision!==turn+1)throw Error("LAB_STAGE_PLAYTEST_READBACK");
   report=verifyTurn(await decodeLabSession(saved.value,fixture.pack),turn);
  }
  await withLabDocsScope(async()=>{
   const old=await db.get<StagePlaytestStatus>(stagePlaytestKey);
   if((old.value?.turns??-1)>report.turns)return;
   if(old.value?.turns===report.turns)return;
   if(!(await db.atomic().check(old).set(stagePlaytestKey,report).commit()).ok)throw Error("LAB_STAGE_PLAYTEST_REPORT_CONFLICT");
  });
  return report;
 });
}
