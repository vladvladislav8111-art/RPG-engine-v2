import {hydrateDocumentTurns} from "../rpg_lab_v1/document_bridge.ts";
/** One authoritative CONTROL read per batch; optional bounded live offer read. */
import {config} from '../config.ts';
import {sheetsBatchGet,docsGet} from '../google.ts';
import {dispatchWorldV3Batch,type WorldV3BatchRequest} from './runtime_facade.ts';
import {attachAuthoritativeWorldSources,parseLiveClock} from './source_bridge.ts';
import {hydrateLabBridgeRequest} from '../rpg_lab_v1/bridge.ts';
import {loadLabProjectFromKv,loadLabSessionFromKv,storage,commitLabCampaignEventInKv} from '../rpg_lab_v1/http.ts';
import {getGoogleProjectSources,autoSyncGoogleProject} from '../rpg_lab_v1/google_sync.ts';
export async function simulateWorldV3BatchLive(req:WorldV3BatchRequest){
 const labKeys=new Set(["rpgLabNarrationV1","rpgLabSceneV1","rpgLabTickV1","rpgLabSessionV1","rpgLabV1","rpgLabSourcesV1","rpgLabDocumentV2"]);
 if(config.legacyRuntimeDisabled&&(!Array.isArray(req.jobs)||!req.jobs.length||
   req.jobs.some(j=>j.operation!=="world_review"||!j.payload||
   Object.keys(j.payload).length!==1||!labKeys.has(Object.keys(j.payload)[0])||
   (j.payload.rpgLabV1!==undefined&&typeof j.payload.rpgLabV1==="object"&&j.payload.rpgLabV1!==null&&"pack" in j.payload.rpgLabV1))))
  throw Error("LEGACY_RUNTIME_DISABLED_USE_NAMED_LAB_CAMPAIGN");
 const documentHydrated=await hydrateDocumentTurns(req,docsGet);
 const hydrated=await hydrateLabBridgeRequest(documentHydrated,loadLabProjectFromKv,async(projectId)=>{
 const kv=await storage(projectId);
 await autoSyncGoogleProject(kv,projectId);
 return await getGoogleProjectSources(kv,projectId);
},loadLabSessionFromKv,async(projectId,sessionId,expectedRevision,expectedPackRevision,event)=>{
 const db=await storage(projectId);
 if(db.backend!=="google-docs")throw Error("LAB_PREVIEW_DOCS_REQUIRED");
 return commitLabCampaignEventInKv(db,{projectId,sessionId,expectedRevision,expectedPackRevision,
  event:{...event,gmConfirmed:true}},undefined,true);
});
 if(config.legacyRuntimeDisabled)
  return dispatchWorldV3Batch(hydrated,config.rpgLabStorage==="google-docs"||config.rpgLabRequireDocsForNew?"LAB-DOCS":"LAB-PREPARE");
 const liveBoard=Array.isArray(hydrated.jobs)&&hydrated.jobs.some(j=>j.operation==='offer_board'&&j.payload?.boardMode==='CURRENT_SOURCE_ONLY');
 const liveSkills=Array.isArray(hydrated.jobs)&&hydrated.jobs.some(j=>j.operation==='capability_check'||(j.operation==='craft_advance'&&j.payload?.taskKind!==undefined)||j.operation==='task_plan'||(j.operation==='workshop_capacity'&&j.payload?.taskPlanV1!==undefined));
 const ranges=['CONTROL!A1:D15',...(liveBoard?['OPPORTUNITIES_CURRENT!A1:W500']:[]),...(liveSkills?['COMPETENCES!A1:L100','SPECIALIZATIONS!A1:I200','CHARACTERISTICS!A1:H100','MILESTONES!A1:L200']:[])];
 const source=await sheetsBatchGet(config.files.TEMP_RUNTIME,ranges);
 const clock=parseLiveClock(source['CONTROL!A1:D15']??[]);
 const result=dispatchWorldV3Batch(hydrated,clock.saveId);
 return attachAuthoritativeWorldSources({request:hydrated,result,clock,
   opportunityRows:liveBoard?source['OPPORTUNITIES_CURRENT!A1:W500']??[]:undefined,
   skillRows:liveSkills?{competences:source['COMPETENCES!A1:L100']??[],specializations:source['SPECIALIZATIONS!A1:I200']??[],characteristics:source['CHARACTERISTICS!A1:H100']??[],milestones:source['MILESTONES!A1:L200']??[]}:undefined});
}

