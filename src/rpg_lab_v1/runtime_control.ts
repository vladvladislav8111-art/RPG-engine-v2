/** Owner-directed background migration with a persistent Docs freeze fence.
 * Gameplay and read-only Bridge tools do not invoke migration writes.
 * Runtime refresh is per request, never mutates process-global configuration. */
import {config} from "../config.ts";
import {getGoogleAccessToken} from "../auth.ts";
import {withRuntimeControl,type RuntimeControlOverlay} from "../runtime_control_scope.ts";
import {GoogleDocsLabStorage,GoogleDocsApiTransport,withLabDocsScope} from "./google_docs_storage.ts";
import {loadManagedManifest,activationFingerprint,type ControlManifest,type FrozenProject} from "./runtime_control_manifest.ts";
import {advanceStagePlaytest,stagePlaytestKey,type StagePlaytestStatus} from "./stage_playtest.ts";
import {advanceStage6Playtest,STAGE6_PROJECT,type Stage6Proof} from "./stage6_playtest.ts";
import {proveLabDocsStorage} from "./docs_probe.ts";
import {copyFrozenProjectToDocs} from "./project_backup.ts";
import {importReconciledCheckpoint,verifyReconciledCheckpoint} from "./checkpoint_import.ts";
import {readExactCheckpointDocument} from "./google_drive.ts";
import type {LabStorage} from "./lab_storage.ts";

const VERSION="docs-autonomy-control-v1-2026-12-28";
const ROOT="rpg-lab-v1",STAGE="labcore-stage";
const key=(name:string)=>[ROOT,"control",STAGE,name];
type Fence={version:string;createdAt:number};
type Probe={version:string;verifiedAt:string;readback:true;staleCasRejected:true;cleanupVerified:true};
type Activation={version:string;fingerprint:string;verifiedAt:string;kvProjects:number;checkpoints:number};
type Inventory=FrozenProject[];
type NewRoutes={projects:Record<string,string>;archives:Record<string,string[]>};
const routeKey=key("new-docs-routes-v1"),stage6Key=key("stage6-proof");
function checkAppendOnlyRoutes(old:NewRoutes|null,m:ControlManifest){
 const target={projects:m.newProjects??{},archives:m.newArchives??{}};
 for(const [id,doc] of Object.entries(old?.projects??{})){
  if(target.projects[id]!==doc)throw Error("LAB_CONTROL_NEW_ROUTE_CANNOT_CHANGE");
  const prior=old!.archives[id]??[],next=target.archives[id]??[];
  if(prior.some((v,i)=>next[i]!==v))throw Error("LAB_CONTROL_NEW_ARCHIVES_APPEND_ONLY");
 }
 if(old&&(!m.docsForNewCampaigns||m.phase!=="prepare"))throw Error("LAB_CONTROL_NEW_ROUTE_CANNOT_DISABLE");
 return target;
}
const code=(error:unknown)=>{
 const msg=error instanceof Error?error.message:"LAB_CONTROL_UNKNOWN";
 // Never expose arbitrary errors, source contents or Google credential details.
 return /^[A-Z0-9_:-]{3,160}$/.test(msg)?msg:"LAB_CONTROL_OPERATION_FAILED";
};
const normal=(p:FrozenProject[])=>p.map(x=>({...x,sessions:[...x.sessions].sort((a,b)=>a.sessionId.localeCompare(b.sessionId))})).sort((a,b)=>a.projectId.localeCompare(b.projectId));
const same=(a:Inventory,b:Inventory)=>JSON.stringify(normal(a))===JSON.stringify(normal(b));
export async function inspectKvInventory(db:LabStorage):Promise<Inventory>{
 const out:Inventory=[];
 for await(const p of db.list<{revision:number}>({prefix:[ROOT,"projects"]})){
  const projectId=String(p.key[2]),sessions:FrozenProject["sessions"]=[];
  if(!/^[A-Za-z0-9_-]{3,64}$/.test(projectId)||p.key.length!==3||!Number.isSafeInteger(p.value.revision)||p.value.revision<1)
   throw Error("LAB_CONTROL_KV_PROJECT_INVALID");
  for await(const s of db.list<{revision:number}>({prefix:[ROOT,"sessions",projectId]})){
   if(s.key.length!==4||!Number.isSafeInteger(s.value.revision)||s.value.revision<1||!/^[A-Za-z0-9_-]{3,64}$/.test(String(s.key[3])))
    throw Error("LAB_CONTROL_KV_SESSION_INVALID");
   sessions.push({sessionId:String(s.key[3]),revision:s.value.revision});
   if(sessions.length>100)throw Error("LAB_CONTROL_KV_SESSIONS_LIMIT");
  }
  out.push({projectId,packRevision:p.value.revision,sessions});
  if(out.length>49)throw Error("LAB_CONTROL_KV_PROJECTS_LIMIT");
 }
 return normal(out);
}
type OpenLegacy=()=>Promise<{db:LabStorage;close:()=>void}>;
type Dependencies={load:()=>Promise<ControlManifest>;stage:(m:ControlManifest)=>LabStorage;
 project:(m:ControlManifest,project:string)=>LabStorage;openLegacy:OpenLegacy;
 source:(id:string)=>Promise<string>;now:()=>number;writesAllowed:()=>boolean;};
const productionDeps:Dependencies={
 load:loadManagedManifest,
 stage:m=>new GoogleDocsLabStorage({[STAGE]:m.stage.head},new GoogleDocsApiTransport(getGoogleAccessToken),config.allowWrites,{[STAGE]:m.stage.archives}),
 project:(m,id)=>new GoogleDocsLabStorage({[id]:(m.projects[id]??m.newProjects?.[id])!},new GoogleDocsApiTransport(getGoogleAccessToken),config.allowWrites,{[id]:m.archives[id]??m.newArchives?.[id]??[]}),
 openLegacy:async()=>{const kv=await Deno.openKv();return {db:kv,close:()=>kv.close()};},
 source:readExactCheckpointDocument,now:Date.now,writesAllowed:()=>config.allowWrites,
};
export class ManagedRuntimeControl{
 private cache?:{value:Promise<ControlManifest>;at:number};
 private tickActive=false;private lastError:string|null=null;
 private observed?:{at:number;manifest:ControlManifest;stage:LabStorage;probe:Probe|null;fence:Fence|null;activation:Activation|null;inventory:Inventory|null;playtest:StagePlaytestStatus|null;newRoutes:NewRoutes|null;stage6:Stage6Proof|null};
 constructor(private dep:Dependencies=productionDeps){}
 private async manifest(fresh=false){
  if(!fresh&&this.cache&&this.dep.now()-this.cache.at<5000)return await this.cache.value;
  const value=this.dep.load(),current={value,at:this.dep.now()};this.cache=current;
  try{return await value;}catch(error){if(this.cache===current)this.cache=undefined;throw error;}
 }
 private async status(fresh=false){
  const m=await this.manifest(fresh);
  if(!fresh&&this.observed&&this.observed.manifest===m&&this.dep.now()-this.observed.at<5000)return this.observed;
  const stage=this.dep.stage(m);
  const state=await withLabDocsScope(async()=>{
   const p=await stage.get<Probe>(key("probe")),f=await stage.get<Fence>(key("fence")),
    a=await stage.get<Activation>(key("activation")),i=await stage.get<Inventory>(key("inventory")),test=await stage.get<StagePlaytestStatus>(stagePlaytestKey),routes=await stage.get<NewRoutes>(routeKey),stage6=await stage.get<Stage6Proof>(stage6Key);
   return {at:this.dep.now(),manifest:m,stage,probe:p.value,fence:f.value,activation:a.value,inventory:i.value,playtest:test.value,newRoutes:routes.value,stage6:stage6.value};
  });
  this.observed=state;return state;
 }
 /** Read-only request resolution. A lost manifest or proof never falls back
  * to old KV after activation. All errors are maintenance, not destructive writes. */
 async overlay():Promise<RuntimeControlOverlay>{
  try{
   const state=await this.status(),m=state.manifest;
   const goodProbe=state.probe?.version===VERSION&&state.probe.readback===true&&state.probe.staleCasRejected===true&&state.probe.cleanupVerified===true;
   const ready=!!goodProbe&&(!m.playtest||state.playtest?.passed===true)&&state.fence?.version===VERSION&&
    state.activation?.version===VERSION&&state.activation.fingerprint===await activationFingerprint(m);
   const active=m.phase==="active"&&ready;
   checkAppendOnlyRoutes(state.newRoutes,m);
   const routes=state.newRoutes;
   const newRequired=m.phase==="prepare"&&!!m.docsForNewCampaigns;
   const newEnabled=newRequired&&!!goodProbe&&!!state.playtest?.passed&&!!routes&&
    (!m.stage6Playtest||state.stage6?.passed===true);
   if(routes&&(!goodProbe||!state.playtest?.passed))throw Error("LAB_CONTROL_NEW_ROUTE_PROOF_LOST");
   if(state.stage6?.passed&&!m.stage6Playtest)throw Error("LAB_CONTROL_STAGE6_CANNOT_DISABLE");
   const newOverlay=newRequired?{rpgLabRequireDocsForNew:true,rpgLabNewDocsMap:JSON.stringify(newEnabled?routes!.projects:{}),
    rpgLabNewDocsArchiveMap:JSON.stringify(newEnabled?routes!.archives:{}),rpgLabAutonomous:newEnabled}:{};
   const report={version:VERSION,phase:m.phase,generation:m.generation,stageVerified:goodProbe,
    frozen:!!state.fence,readyToActivate:ready,activationVerified:active,inventory:state.inventory??[],lastBackgroundError:this.lastError,
    configuredProjects:Object.keys(m.projects).sort(),requiredNarrativeProjects:m.requiredNarrativeProjects,playtest:state.playtest,newDocsRequired:newRequired,newDocsReady:newEnabled,newDocsProjects:Object.keys(newEnabled?routes!.projects:{}).sort(),playtestV2:state.stage6,retiredProjects:(m.retiredKvProjects??[]).map(k=>k.projectId)};
   if(active)return {runtimeMaintenance:false,runtimeControl:report,legacyRuntimeDisabled:true,
    rpgLabStorage:"google-docs",rpgLabAutonomous:true,rpgLabDocsMigrationEnabled:false,allowRawCommits:false,
    rpgLabDocsMap:JSON.stringify(m.projects),rpgLabDocsArchiveMap:JSON.stringify(m.archives),
    rpgLabCheckpointMap:"{}"};
   // A persistent fence makes rollback to writable KV impossible, even if a
   // control document is edited back to 'prepare' or a new worker starts.
   const maintenance=m.phase!=="prepare"||!!state.fence||!!state.activation;
   return {runtimeMaintenance:maintenance,runtimeControl:report,legacyRuntimeDisabled:true,...newOverlay,...(maintenance?{allowWrites:false,allowRawCommits:false}:{})};
  }catch(error){
   return {runtimeMaintenance:true,runtimeControl:{version:VERSION,phase:"control_unavailable",error:code(error)},allowWrites:false,allowRawCommits:false};
  }
 }
 /** Run at startup/on a bounded independent timer, never inside a Bridge call.
  * The private owner-edited manifest explicitly authorizes each operation. */
 async tick(){
  if(this.tickActive)return;this.tickActive=true;
  try{
   const s=await this.status(true),m=s.manifest,stage=s.stage;
   if(m.phase==="active"){this.lastError=null;return;} // never inspect KV after activation
   if(m.phase==="prepare"&&s.fence)throw Error("LAB_CONTROL_FENCE_PREVENTS_KV_RESUME");
   if(!this.dep.writesAllowed())throw Error("LAB_CONTROL_SERVER_WRITES_DISABLED");
   if(!s.probe){
    // Isolated stage has no real campaign. CAS protects concurrent replicas.
    const proof=await proveLabDocsStorage(stage);
    if(!proof.readback||!proof.staleCasRejected||!proof.cleanupVerified)throw Error("LAB_CONTROL_STAGE_PROOF_FAILED");
    const result=await stage.atomic().check({key:key("probe"),versionstamp:null}).set(key("probe"),{
     version:VERSION,verifiedAt:new Date(this.dep.now()).toISOString(),readback:true,staleCasRejected:true,cleanupVerified:true
    } satisfies Probe).commit();
    if(!result.ok)throw Error("LAB_CONTROL_STAGE_PROOF_CONFLICT");
   }else if(s.probe.version!==VERSION||!s.probe.cleanupVerified||!s.probe.readback||!s.probe.staleCasRejected)
    throw Error("LAB_CONTROL_STAGE_PROOF_INVALID");
   // Read only: inventory contains IDs/revisions, no private gameplay data.
   const legacy=await this.dep.openLegacy();
   try{
    const inventory=await inspectKvInventory(legacy.db);
    if(!s.inventory||!same(s.inventory,inventory)){
     const old=await stage.get(key("inventory"));
     if(!(await stage.atomic().check(old).set(key("inventory"),inventory).commit()).ok)throw Error("LAB_CONTROL_INVENTORY_CONFLICT");
    }
    if(m.phase==="prepare"){
     // Owner opt-in; actual gameplay is exclusively in the pinned stage.
     // Each invocation is bounded, can resume after a worker restart.
     if(m.playtest&&!s.playtest?.passed)await advanceStagePlaytest(stage);
     const target=checkAppendOnlyRoutes(s.newRoutes,m);
     if(m.docsForNewCampaigns&&s.playtest?.passed){
      if(inventory.some(x=>Object.hasOwn(target.projects,x.projectId)))throw Error("LAB_CONTROL_NEW_ROUTE_KV_COLLISION");
      if(JSON.stringify(target)!==JSON.stringify(s.newRoutes)){
       for(const id of Object.keys(target.projects)){
        const db=this.dep.project(m,id);
        if(!db.assertEmptyProject||!db.assertEmptyArchiveSlots)throw Error("LAB_CONTROL_NEW_ROUTE_DOCS_REQUIRED");
        if(!s.newRoutes?.projects[id])await db.assertEmptyProject(id);
        await db.assertEmptyArchiveSlots(id,s.newRoutes?.archives[id]?.length??0);
       }
       const old=await stage.get<NewRoutes>(routeKey);
       if(JSON.stringify(old.value)!==JSON.stringify(s.newRoutes))throw Error("LAB_CONTROL_NEW_ROUTE_CONFLICT");
       if(!(await stage.atomic().check(old).set(routeKey,target).commit()).ok)throw Error("LAB_CONTROL_NEW_ROUTE_CONFLICT");
      }
      if(m.stage6Playtest&&!s.stage6?.passed){
       const proof=await advanceStage6Playtest(this.dep.project(m,STAGE6_PROJECT));
       const old=await stage.get<Stage6Proof>(stage6Key);
       if((old.value?.turns??0)<proof.turns&&!(await stage.atomic().check(old).set(stage6Key,proof).commit()).ok)
        throw Error("LAB_CONTROL_STAGE6_PROOF_CONFLICT");
      }
     }
     this.lastError=null;return;
    }
    // Set permanent fence first, then allow time for in-flight old requests to
    // finish. No real turn or old legacy write is permitted while frozen.
    let fence=await stage.get<Fence>(key("fence"));
    if(!fence.value){
     const result=await stage.atomic().check(fence).set(key("fence"),{version:VERSION,createdAt:this.dep.now()} satisfies Fence).commit();
     if(!result.ok)throw Error("LAB_CONTROL_FENCE_CONFLICT");
     fence=await stage.get<Fence>(key("fence"));
    }
    if(!fence.value||fence.value.version!==VERSION)throw Error("LAB_CONTROL_FENCE_INVALID");
    if(this.dep.now()<Math.max(Date.parse(m.freezeNotBefore!),fence.value.createdAt+120000)){
     this.lastError="LAB_CONTROL_WAITING_FOR_FREEZE";return;
    }
    const fingerprint=await activationFingerprint(m);
    if(s.activation?.version===VERSION&&s.activation.fingerprint===fingerprint){
     this.lastError=null;return; // verified; operator must explicitly set active
    }
    if(!same(inventory,[...m.kvProjects,...(m.retiredKvProjects??[])]))throw Error("LAB_CONTROL_KV_PLAN_NOT_CURRENT");
    if(m.playtest&&!s.playtest?.passed)throw Error("LAB_CONTROL_STAGE_PLAYTEST_REQUIRED");
    // Disallow a manifest change in the middle of final publication.
    const stillCurrent=async()=>{
     const now=await this.manifest(true);
     if(now.phase!=="freeze"||now.generation!==m.generation||await activationFingerprint(now)!==fingerprint)
      throw Error("LAB_CONTROL_MANIFEST_CHANGED");
    };
    for(const job of m.kvProjects){
     await stillCurrent();await copyFrozenProjectToDocs(legacy.db,this.dep.project(m,job.projectId),job.projectId);
    }
    for(const job of m.checkpoints){
     await stillCurrent();
     const target=this.dep.project(m,job.projectId);
     try{await verifyReconciledCheckpoint(target,job.projectId,job.bundleId,job.expectedSha256,this.dep.source);}
     catch(error){
      if(!target.assertEmptyProject)throw error;
      await target.assertEmptyProject(job.projectId);
      await importReconciledCheckpoint(target,job.projectId,job.bundleId,job.expectedSha256,this.dep.source,true);
      await verifyReconciledCheckpoint(target,job.projectId,job.bundleId,job.expectedSha256,this.dep.source);
     }
    }
    await stillCurrent();
    if(!same(await inspectKvInventory(legacy.db),inventory))throw Error("LAB_CONTROL_SOURCE_CHANGED_DURING_MIGRATION");
    const old=await stage.get<Activation>(key("activation"));
    if(!(await stage.atomic().check(old).set(key("activation"),{version:VERSION,fingerprint,
      verifiedAt:new Date(this.dep.now()).toISOString(),kvProjects:m.kvProjects.length,checkpoints:m.checkpoints.length
     } satisfies Activation).commit()).ok)throw Error("LAB_CONTROL_ACTIVATION_PROOF_CONFLICT");
    this.lastError=null;
   }finally{legacy.close();}
  }catch(error){this.lastError=code(error);}
  finally{this.tickActive=false;this.observed=undefined;}
 }
}
export function runManagedRuntime(handler:(r:Request)=>Promise<Response>,controller=new ManagedRuntimeControl()){
 // Unrelated to any specific read-only RPC. The owner manifest authorizes the
 // startup job and subsequent timer; Deno may restart idle workers.
 void controller.tick();setInterval(()=>void controller.tick(),30000);
 return async(req:Request)=>{
  // No Google calls and no control information for unauthorized requests.
  const bearer=req.headers.get("authorization")?.replace(/^Bearer\s+/i,"");
  const direct=req.headers.get("x-runtime-key");
  if(bearer!==config.apiKey&&direct!==config.apiKey){
   const path=new URL(req.url).pathname;
   if(req.method==="GET"&&path==="/")return Response.json({service:"RPG Lab",status:"managed"});
   if(req.method==="GET"&&path==="/rpg-lab/v1/ui")return handler(req);
   return new Response(JSON.stringify({error:"unauthorized"}),{status:401,headers:{"content-type":"application/json"}});
  }
  return withRuntimeControl(await controller.overlay(),()=>handler(req));
 };
}
