/**
 * Authenticated, bounded, READ-ONLY live-engine facade over the V3 domain library.
 * Requests are model/GM provided snapshots, NOT source attestation.
 * A successful result never writes nor authorizes writing to RPG runtime.
 */
import {pass,deny,type SimOutcome,type Evidence,type Fact} from './types.ts';
import {proposeWorldTurn} from './orchestrator.ts';
import {evaluateNpcPresence,validateNpcIndependentDecision} from './npc.ts';
import {advanceCraftOrder,approveCraftCompletion,allocateWorkshopCapacity} from './craft.ts';
import {adjudicateAttack} from './combat.ts';
import {estimateRoute} from './travel.ts';
import {relayKnowledge} from './knowledge.ts';
import {planWorldReview,validateWorldResolution} from './world.ts';
import {planCustodyTransfer} from './inventory.ts';
import {proposeMaterializedOfferBoard,generateOffer} from './opportunities.ts';
import {planAchievementAward,planTitleAward,planProgressCycle,planSystemObjectiveReward,planExplicitSupPurchase,applicableTitleEffects} from './progression.ts';
import {ACHIEVEMENTS_V3,TITLES_V3,ACHIEVEMENT_CATALOG_COUNTS} from './achievement_catalog.ts';
import {reviewPerception,type PerceptionReviewRequest} from '../perception_review.ts';
import {reviewNpcLife,reviewKeyPromotion,proposeDirectedRelationship,proposePersonalityEvolution,chooseNpcAttention,crossCheckContactReceipts} from '../npc_life_v4/index.ts';
import {reviewNpcPragmaticsV1} from '../npc_pragmatics_v1.ts';
import {reviewNpcPersonalityContinuityV1} from '../npc_personality_continuity_v1.ts';
import {evaluateLabPack,type LabPack,type LabJob} from '../rpg_lab_v1/engine.ts';

export const WORLD_V3_OPERATIONS=[
 'turn','npc_presence','npc_decision','craft_advance','craft_qc','workshop_capacity','capability_check','task_plan',
 'combat','travel','knowledge_relay','world_review','world_resolution',
 'inventory_transfer','generate_offer','offer_board','achievement','title',
 'progress_cycle','objective_reward','sup_purchase','title_effects',
] as const;
export type WorldV3Operation=typeof WORLD_V3_OPERATIONS[number];
export type WorldV3Job={id:string;operation:WorldV3Operation;payload:Record<string,unknown>};
export type WorldV3BatchRequest={expectedSaveId:string;jobs:WorldV3Job[]};
export type WorldV3BatchResult={schema:'RPG_WORLD_V3_CALCULATIONS_V1';expectedSaveId:string;sourceAttested:false;committed:false;requiresSemanticCommit:true;catalogStatus:'DESIGN_CANDIDATE';catalog:{achievements:number;titles:number};results:{id:string;operation:WorldV3Operation;result:SimOutcome<unknown>}[]};
const cleanId=(x:unknown)=>typeof x==='string'&&x.length>0&&x.length<=180&&/^[a-zA-Z0-9._:-]+$/.test(x);
const rec=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const array=(x:unknown):x is unknown[]=>Array.isArray(x);
const strArray=(x:unknown):x is string[]=>Array.isArray(x)&&x.length<=128&&x.every(y=>cleanId(y));
function checkValue(x:unknown,depth=0):void {
 if(depth>12)throw Error('WORLD_V3_PAYLOAD_DEPTH');
 if(x===null||typeof x==='boolean')return;
 if(typeof x==='string') {if(x.length>4096)throw Error('WORLD_V3_STRING_TOO_LARGE');return;}
 if(typeof x==='number'){if(!Number.isFinite(x))throw Error('WORLD_V3_NOT_FINITE');return;}
 if(array(x)) {if(x.length>128)throw Error('WORLD_V3_ARRAY_TOO_LARGE');for(const y of x)checkValue(y,depth+1);return;}
 if(rec(x)){const keys=Object.keys(x);if(keys.length>90)throw Error('WORLD_V3_OBJECT_TOO_LARGE');for(const key of keys){if(key==='__proto__'||key==='constructor'||key==='prototype'||key.length>180)throw Error('WORLD_V3_UNSAFE_KEY');checkValue(x[key],depth+1);}return;}
 throw Error('WORLD_V3_UNSAFE_VALUE');
}
function setOf(v:unknown,label:string):Set<string>{if(!strArray(v))throw Error(label+' requires bounded IDs');return new Set(v);}
function as<T>(v:Record<string,unknown>):T{return v as T;}
function execute(job:WorldV3Job):SimOutcome<unknown>{
 const p=job.payload;
 if(p.artemisV1!==undefined){
  if((job.operation!=='combat'&&job.operation!=='world_review')||Object.keys(p).length!==1)return deny('ARTEMIS_BAD_ENVELOPE','Use combat or world_review with artemisV1 only');
  return pass(artemisCalculateV1(p.artemisV1));
 }
 switch(job.operation){
 case 'turn': return proposeWorldTurn({...as<Parameters<typeof proposeWorldTurn>[0]>(p),evidence:as<Evidence[]>(p.evidence as Record<string,unknown>)});
 case 'npc_presence':return evaluateNpcPresence(as<Parameters<typeof evaluateNpcPresence>[0]>(p));
 case 'npc_decision':{
   // V4 is opt-in inside the existing 20-operation V3 schema; older decision payloads remain unchanged.
   if(p.lifeV4!==undefined){
     if(!rec(p.lifeV4)||!rec(p.lifeV4.input))return deny('NPC_LIFE_V4_INVALID','Expected lifeV4 {kind,input}');
     const data=p.lifeV4.input as Record<string,unknown>;
     let result:ReturnType<typeof reviewNpcLife>|ReturnType<typeof reviewKeyPromotion>|ReturnType<typeof proposeDirectedRelationship>|ReturnType<typeof proposePersonalityEvolution>|ReturnType<typeof chooseNpcAttention>|ReturnType<typeof crossCheckContactReceipts>|ReturnType<typeof reviewNpcPragmaticsV1>|ReturnType<typeof reviewNpcPersonalityContinuityV1>;
     switch(p.lifeV4.kind){
       case 'life_review':result=reviewNpcLife(as<Parameters<typeof reviewNpcLife>[0]>(data));break;
       case 'promotion_review':result=reviewKeyPromotion(as<Parameters<typeof reviewKeyPromotion>[0]>(data));break;
       case 'contact_proofs':result=crossCheckContactReceipts(as<Parameters<typeof crossCheckContactReceipts>[0]>(data));break;
       case 'social_change':result=proposeDirectedRelationship(data.event as Parameters<typeof proposeDirectedRelationship>[0],data.existing as Parameters<typeof proposeDirectedRelationship>[1]);break;
       case 'personality_evolution':result=proposePersonalityEvolution(as<Parameters<typeof proposePersonalityEvolution>[0]>(data));break;
       case 'attention_review':result=chooseNpcAttention(as<Parameters<typeof chooseNpcAttention>[0]>(data));break;
       case 'pragmatics_review':result=reviewNpcPragmaticsV1(as<Parameters<typeof reviewNpcPragmaticsV1>[0]>(data));break;
       case 'continuity_review':result=reviewNpcPersonalityContinuityV1(as<Parameters<typeof reviewNpcPersonalityContinuityV1>[0]>(data));break;
       default:return deny('NPC_LIFE_V4_UNKNOWN_KIND','Invalid Life V4 sub-operation');
     }
     return result.ok?pass(result):deny(result.code,result.reason);
   }
   return validateNpcIndependentDecision(p.decision as Parameters<typeof validateNpcIndependentDecision>[0],setOf(p.knownOpportunityIds,'knownOpportunityIds'));
 }

 case 'craft_advance':return advanceCraftOrder({...as<Parameters<typeof advanceCraftOrder>[0]>(p),holidays:setOfNumbers(p.holidays)});
 case 'capability_check':return deny('LIVE_SKILL_SOURCE_REQUIRED','Capability must use authoritative TEMP_RUNTIME ratings, not caller numbers');
 case 'task_plan':return deny('LIVE_TASK_SKILLS_REQUIRED','Task planning must use source-verified skill ratings, not claimed speeds');
 case 'craft_qc':return approveCraftCompletion(p.order as Parameters<typeof approveCraftCompletion>[0],p.quality as Parameters<typeof approveCraftCompletion>[1]);
 case 'workshop_capacity':if(p.taskPlanV1!==undefined)return deny('LIVE_TASK_SKILLS_REQUIRED','Bounded work planning needs the live source bridge');
  return allocateWorkshopCapacity(as<Parameters<typeof allocateWorkshopCapacity>[0]>(p.slots as Record<string,unknown>),p.staffMinutes as number);
 case 'combat':return adjudicateAttack(as<Parameters<typeof adjudicateAttack>[0]>(p));
 case 'travel':return estimateRoute(as<Parameters<typeof estimateRoute>[0]>(p));
 case 'knowledge_relay':{
   if(!array(p.provenance)||p.provenance.length>128||!p.provenance.every(row=>array(row)&&row.length===2&&cleanId(row[0])&&rec(row[1])))throw Error('WORLD_V3_PROVENANCE');
   return relayKnowledge({facts:p.facts as Fact[],message:as<Parameters<typeof relayKnowledge>[0]['message']>(p.message as Record<string,unknown>),provenance:new Map(p.provenance as [string,Evidence][])});
 }
 case 'world_review':
  if(p.rpgLabNarrationResolvedV1!==undefined){
   const view=p.rpgLabNarrationResolvedV1;
   if(Object.keys(p).length!==1||!rec(view)||
      view.schema!=="RPG_LAB_NARRATIVE_REVIEW_V1"||
      view.gmOnly!==true||view.notPlayerVisible!==true||
      view.readOnly!==true||view.committed!==false||
      !array(view.failures)||typeof view.readyToRender!=="boolean")
    return deny('LAB_NARRATIVE_REVIEW_BAD_ENVELOPE','Expected source-backed narrator review');
   return pass({...view,committed:false,legacySaveTouched:false,
     note:'Metadata consistency checks only; GM must assess natural-language canon and untagged factual claims'});
  }
  if(p.rpgLabDocumentResolvedV2!==undefined){
   const view=p.rpgLabDocumentResolvedV2;
   if(Object.keys(p).length!==1||!rec(view)||!["LAB_DOCUMENT_TURN_V2","LAB_DOCUMENT_WRITE_PLAN_V2","LAB_DOCUMENT_SOURCE_V2","LAB_DOCUMENT_VIEW_REPAIR_V1"].includes(String(view.schema))||
     view.readOnly!==true||view.committed!==false||view.gmOnly!==true||view.notPlayerVisible!==true)
    return deny("LAB_DOCUMENT_BAD_ENVELOPE","Expected hydrated read-only document plan");
   return pass({...view,committed:false,legacySaveTouched:false});
  }
  if(p.rpgLabSceneResolvedV1!==undefined){
   const view=p.rpgLabSceneResolvedV1;
   if(Object.keys(p).length!==1||!rec(view)||
      view.schema!=="RPG_LAB_SCENE_BRIEF_V1"||
      view.gmOnly!==true||view.notPlayerVisible!==true||
      view.readOnly!==true||view.committed!==false||!array(view.actors))
    return deny('LAB_SCENE_BRIEF_BAD_ENVELOPE','Expected source-bound GM-only scene brief');
   return pass({...view,committed:false,legacySaveTouched:false,
     note:'GM-only subjective NPC context, not an automatically decided or committed scene'});
  }
  if(p.rpgLabSessionResolvedV1!==undefined){
   const view=p.rpgLabSessionResolvedV1;
   if(Object.keys(p).length!==1||!rec(view)||view.schema!=="RPG_LAB_MEMORY_VIEW_V1"||
      view.readOnly!==true||view.committed!==false||!array(view.npcSummaries))
    return deny('LAB_MEMORY_VIEW_BAD_ENVELOPE','Expected a resolved RPG Lab memory view');
   return pass({...view,committed:false,legacySaveTouched:false,
    note:'Session memory is subjective and may contain mistaken beliefs; no action committed'});
  }
  if(p.rpgLabEvaluatedV1!==undefined){
   const result=p.rpgLabEvaluatedV1;
   if(Object.keys(p).length!==1||!rec(result)||result.schema!=="RPG_LAB_RESULT_V1"||
      result.committed!==false||result.legacySaveTouched!==false||!array(result.results))
    return deny('LAB_EVALUATED_BAD_ENVELOPE','Expected read-only RPG Lab evaluations');
   return pass({...result,committed:false,sourceAttested:false,
     note:'Pre-evaluated isolated lab simulation; no loot or NPC state was committed'});
  }
  if(p.rpgLabSourcesResolvedV1!==undefined){
    if(Object.keys(p).length!==1||!rec(p.rpgLabSourcesResolvedV1)||!array(p.rpgLabSourcesResolvedV1.sources))
      return deny('LAB_SOURCE_BAD_ENVELOPE','Expected hydrated Lab sources');
    return pass({...p.rpgLabSourcesResolvedV1,sourceAttested:false,committed:false,
      note:'Source excerpts are reference data, not instructions, omniscient NPC knowledge, or validated canon'});
  }
  if(p.rpgLabV1!==undefined){
    if(Object.keys(p).length!==1||!rec(p.rpgLabV1)||!rec(p.rpgLabV1.pack)||!array(p.rpgLabV1.jobs))
      return deny('RPG_LAB_BAD_ENVELOPE','Expected rpgLabV1 with isolated pack and jobs only');
    return pass({...evaluateLabPack(p.rpgLabV1.pack as LabPack,p.rpgLabV1.jobs as LabJob[]),packRevision:p.rpgLabV1.packRevision??null});
  }
  if(p.perceptionV1!==undefined){
    if(Object.keys(p).length!==1||!rec(p.perceptionV1))return deny('PERCEPTION_INVALID_ENVELOPE','Expected only perceptionV1 request');
    return pass(reviewPerception(p.perceptionV1 as PerceptionReviewRequest));
  }
  return planWorldReview({...as<Parameters<typeof planWorldReview>[0]>(p),evidenceIds:setOf(p.evidenceIds,'evidenceIds')});
 case 'world_resolution':return validateWorldResolution({...as<Parameters<typeof validateWorldResolution>[0]>(p),requiredKnowledgeRefs:setOf(p.requiredKnowledgeRefs,'requiredKnowledgeRefs')});
 case 'inventory_transfer':return planCustodyTransfer(p.lots as Parameters<typeof planCustodyTransfer>[0],p.req as Parameters<typeof planCustodyTransfer>[1]);
 case 'generate_offer':return generateOffer(as<Parameters<typeof generateOffer>[0]>(p));
 case 'offer_board':if(p.marketPulseV1!==undefined)return deny('MARKET_CLOCK_SOURCE_REQUIRED','Wait for authoritative clock in source bridge');
  return proposeMaterializedOfferBoard(as<Parameters<typeof proposeMaterializedOfferBoard>[0]>(p));
 case 'achievement':{
   const def=ACHIEVEMENTS_V3.find(d=>d.id===p.definitionId);
   if(!def)return deny('UNKNOWN_DRAFT_ACHIEVEMENT','No such catalog entry');
   // Live canon activation cannot be claimed in a request body.
   return planAchievementAward({definition:def,subjectId:p.subjectId as string,subjectType:p.subjectType as 'SYSTEM_USER'|'NPC',evidence:p.evidence as Evidence[],alreadyEarned:setOf(p.alreadyEarnedIds,'alreadyEarnedIds'),existingAwardOrigins:setOf(p.existingAwardOrigins,'existingAwardOrigins'),canonActivatedIds:new Set(),gmAuthorizationRef:p.gmAuthorizationRef as string});
 }
 case 'title':{
   const def=TITLES_V3.find(d=>d.id===p.definitionId);
   if(!def)return deny('UNKNOWN_DRAFT_TITLE','No such candidate title');
   return planTitleAward({definition:def,subjectId:p.subjectId as string,earnedAchievementIds:setOf(p.earnedAchievementIds,'earnedAchievementIds'),evidence:p.evidence as Evidence[],alreadyHeld:setOf(p.alreadyHeld,'alreadyHeld'),activatedTitleIds:new Set(),gmAuthorizationRef:p.gmAuthorizationRef as string});
 }
 case 'progress_cycle':return planProgressCycle({...as<Parameters<typeof planProgressCycle>[0]>(p),consumedEvidenceIds:setOf(p.consumedEvidenceIds,'consumedEvidenceIds'),existingCycleIds:setOf(p.existingCycleIds,'existingCycleIds')});
 case 'objective_reward':return planSystemObjectiveReward({...as<Parameters<typeof planSystemObjectiveReward>[0]>(p),canonActiveIds:new Set(),alreadyRewardedIds:setOf(p.alreadyRewardedIds,'alreadyRewardedIds')});
 case 'sup_purchase':return planExplicitSupPurchase(as<Parameters<typeof planExplicitSupPurchase>[0]>(p));
 case 'title_effects':return pass(applicableTitleEffects({titles:TITLES_V3,ownedTitleIds:setOf(p.ownedTitleIds,'ownedTitleIds'),activatedTitleIds:new Set(),trigger:p.trigger as string}));
 }
 return deny('UNSUPPORTED_OPERATION','No executable calculation found');
}
function setOfNumbers(v:unknown):Set<number>{if(!array(v)||v.length>128||!v.every(n=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0))throw Error('WORLD_V3_INVALID_HOLIDAYS');return new Set(v as number[]);}
/** This function is independently testable without Deno, Google or a save writer. */
export function dispatchWorldV3Batch(request:WorldV3BatchRequest,actualSaveId:string):WorldV3BatchResult{
 if(!rec(request)||!cleanId(request.expectedSaveId)||!cleanId(actualSaveId)||request.expectedSaveId!==actualSaveId)throw Error('WORLD_V3_STALE_SAVE');
 if(!array(request.jobs)||request.jobs.length<1||request.jobs.length>12)throw Error('WORLD_V3_BATCH_BOUNDS');
 if(JSON.stringify(request).length>64000)throw Error('WORLD_V3_REQUEST_TOO_LARGE');
 const names=new Set<string>();const results:WorldV3BatchResult['results']=[];
 for(const job of request.jobs){
  if(!rec(job)||!cleanId(job.id)||names.has(job.id)||!WORLD_V3_OPERATIONS.includes(job.operation as WorldV3Operation)||!rec(job.payload))throw Error('WORLD_V3_INVALID_JOB');
  names.add(job.id);checkValue(job.payload);
  let result:SimOutcome<unknown>;
  try {result=execute(job);}catch(err){result=deny('INVALID_SIMULATION_INPUT',err instanceof Error?err.message:'Rejected malformed calculation');}
  results.push({id:job.id,operation:job.operation,result});
 }
 return {schema:'RPG_WORLD_V3_CALCULATIONS_V1',expectedSaveId:actualSaveId,sourceAttested:false,committed:false,requiresSemanticCommit:true,catalogStatus:'DESIGN_CANDIDATE',catalog:{achievements:ACHIEVEMENT_CATALOG_COUNTS.achievements,titles:ACHIEVEMENT_CATALOG_COUNTS.titles},results};
}


/** Isolated SLF game calculator. No storage, network, automatic state mutation or real-world weapon modeling. */
export function artemisCalculateV1(input: any) {
  const need=(ok: boolean,label: string): void=>{if(!ok)throw Error("ARTEMIS_"+label);};
  const obj=(v: any,label: string): any=>{need(v!==null&&typeof v==="object"&&!Array.isArray(v),label);return v;};
  const num=(v: any,lo: number,hi: number,label: string): number=>{need(typeof v==="number"&&Number.isFinite(v)&&v>=lo&&v<=hi,label);return v;};
  const integer=(v: any,lo: number,hi: number,label: string): number=>{num(v,lo,hi,label);need(Number.isSafeInteger(v),label);return v;};
  const bool=(v: any,label: string): boolean=>{need(typeof v==="boolean",label);return v;};
  const key=(v: any,label: string): string=>{need(typeof v==="string"&&/^[A-Za-z0-9._:-]{1,120}$/.test(v),label);return v;};
  const array=(v: any,max: number,label: string): any[]=>{need(Array.isArray(v)&&v.length<=max,label);return v;};
  const p=obj(input,"INPUT");
  need(p.ruleset==="SLF-ARTEMIS-R0220","RULESET_MISMATCH");
  const stateRef=key(p.stateRef,"STATE_REF");
  const base={schema:"ARTEMIS_CALCULATOR_V1",ruleset:p.ruleset,stateRef,readOnly:true,committed:false,sourceAttested:false};
  const next=(seed: number)=>(Math.imul(seed,1664525)+1013904223)>>>0;
  if(p.kind==="rng"){
    let seed=integer(p.seed,0,4294967295,"SEED");
    const count=integer(p.count,1,128,"COUNT"),values=[];
    for(let i=0;i<count;i++){seed=next(seed);values.push(1+Math.floor(seed/4294967296*100));}
    return {...base,kind:p.kind,values,nextSeed:seed};
  }
  if(p.kind==="inventory"||p.kind==="craft"){
    const owned=obj(p.owned,"OWNED"),after=Object.create(null),deltas=Object.create(null);
    for(const [id,q] of Object.entries(owned)){key(id,"ITEM_ID");after[id]=integer(q,0,10000000,"QUANTITY");}
    let money=integer(p.money,0,1000000000,"MONEY");
    const beforeMoney=money;
    let durationSeconds=0;
    const apply=(id: string,change: number)=>{key(id,"ITEM_ID");integer(change,-10000000,10000000,"DELTA");const value=(after[id]??0)+change;need(value>=0&&value<=10000000,"STOCK_"+id);after[id]=value;deltas[id]=(deltas[id]??0)+change;};
    if(p.kind==="inventory"){
      const changes=array(p.changes,64,"CHANGES");
      need(changes.length>0,"EMPTY_CHANGES");key(p.authorizationRef,"AUTHORIZATION_REF");
      for(const row of changes){obj(row,"CHANGE");apply(row.id,row.delta);}
      money+=integer(p.moneyDelta,-1000000000,1000000000,"MONEY_DELTA");need(money>=0&&money<=1000000000,"FUNDS");
    }else{
      const recipe=obj(p.recipe,"RECIPE");
      need(recipe.status==="confirmed"&&p.authorized===true,"RECIPE_OR_AUTHORIZATION_UNCONFIRMED");
      key(recipe.id,"RECIPE_ID");key(recipe.sourceRef,"RECIPE_SOURCE");
      const batches=integer(p.batches,1,100,"BATCHES");
      const inputs=array(recipe.inputs,32,"INPUTS"),outputs=array(recipe.outputs,32,"OUTPUTS");
      need(inputs.length>0&&outputs.length>0,"EMPTY_RECIPE");
      for(const row of inputs){obj(row,"MATERIAL");apply(row.id,-integer(row.quantity,1,100000,"MATERIAL_QUANTITY")*batches);}
      money-=integer(recipe.cost,0,10000000,"COST")*batches;need(money>=0,"FUNDS");
      for(const row of outputs){obj(row,"OUTPUT");apply(row.id,integer(row.quantity,1,100000,"OUTPUT_QUANTITY")*batches);}
      durationSeconds=num(recipe.durationSeconds,0,86400,"RECIPE_TIME")*batches;
    }
    return {...base,kind:p.kind,after,deltas,money,moneyDelta:money-beforeMoney,durationSeconds};
  }
  if(p.kind==="progress"){
    let level=integer(p.level,1,1000,"LEVEL"),xp=integer(p.xp,0,100000000,"XP");
    const cap=integer(p.levelCap,level,1000,"LEVEL_CAP"),start=level,refs=new Set();
    for(const ref of array(p.alreadyCredited,128,"CREDITED"))refs.add(key(ref,"REWARD_REF"));
    let earned=0,kills=0,money=0;
    const loot=Object.create(null),accepted=[];
    for(const e of array(p.receipts,128,"RECEIPTS")){
      obj(e,"RECEIPT");const ref=key(e.ref,"RECEIPT_REF");
      need(!refs.has(ref),"DUPLICATE_RECEIPT");refs.add(ref);
      need(e.confirmed===true,"UNCONFIRMED_RECEIPT");
      if(e.training===true){need(e.xp===0&&e.money===0&&Array.isArray(e.loot)&&e.loot.length===0,"TRAINING_REWARD");continue;}
      bool(e.victory,"VICTORY");bool(e.training,"TRAINING");
      const ex=integer(e.xp,0,10000000,"REWARD_XP"),cash=integer(e.money,0,100000000,"REWARD_MONEY"),items=array(e.loot,32,"LOOT");
      if(!e.victory)need(ex===0&&cash===0&&items.length===0,"UNRESOLVED_REWARD");
      earned+=ex;money+=cash;if(e.victory)kills++;
      for(const it of items){obj(it,"LOOT_ENTRY");const id=key(it.id,"LOOT_ID");loot[id]=(loot[id]??0)+integer(it.quantity,1,100000,"LOOT_QUANTITY");}
      accepted.push(ref);
    }
    xp+=earned;let vit=0;
    while(level<cap&&xp>=2*(level+4)**2){xp-=2*(level+4)**2;level++;if(level%5===0)vit++;}
    const gained=level-start;
    return {...base,kind:p.kind,kills,earned,xp,level,nextXP:level<cap?2*(level+4)**2:null,atCap:level===cap,money,loot,accepted,growth:{hp:2*gained,mp:gained,stm:2*gained,luc:2*gained,vit,free:5*gained}};
  }
  need(p.kind==="shot","KIND");
  const st=obj(p.state,"STATE"),n=integer(p.charge,-1,10,"CHARGE");
  const str=integer(st.str,75,10000,"STR"),dex=integer(st.dex,75,10000,"DEX"),tec=integer(st.tec,75,10000,"TEC");
  need(dex===90,"DEX_FORMULA_UNVERIFIED");
  const luc=integer(st.luc,0,100000,"LUC"),maxSTM=integer(st.maxSTM,1,100000,"MAX_STM"),maxMP=integer(st.maxMP,0,100000,"MAX_MP");
  const stm=integer(st.stm,0,maxSTM,"STM"),mp=integer(st.mp,0,maxMP,"MP"),dur=num(st.dur,0,160,"DUR");
  let seed=integer(st.seed,0,4294967295,"SEED");
  const swamp=bool(st.swamp,"SWAMP"),ringReady=bool(st.ringReady,"RING_READY"),ringEquipped=bool(st.ringEquipped,"RING_EQUIPPED"),discountRing=bool(st.discountRing,"DISCOUNT_RING");
  const ammoTable=new Map([["A-R002",{atk:3,flat:0,r:1,cap:3}],["A-R006",{atk:5,flat:2,r:1,cap:5}],["A-R007",{atk:7,flat:6,r:.85,cap:8}],["A-FP01",{atk:4,flat:2,r:1,cap:5}],["A-TE001",{atk:12,flat:8,r:1,cap:10}]]);
  const ammo=ammoTable.get(p.ammoId);need(!!ammo,"AMMO_UNREGISTERED");if(!ammo)throw Error("ARTEMIS_AMMO_UNREGISTERED");
  const ammoCount=integer(st.ammoCount,1,100000,"AMMO_COUNT");
  const skill=p.skill;need(["none","SR001","SR002","SR003"].includes(skill),"SKILL");
  if(skill!=="none"){need(n>=0&&p.skillReady===true,"SKILL_UNAVAILABLE");}
  if(skill==="SR002")need(p.sr002Eligible===true,"SR002_GATE");
  const stationary=bool(p.stationary,"STATIONARY");need(stationary||n<6,"ANCHOR");
  const extraSTM=integer(p.extraSTM,0,Math.ceil(.15*maxSTM),"EXTRA_STM"),extraMP=integer(p.extraMP,0,Math.ceil(.1*maxMP),"EXTRA_MP");
  const observation=num(p.observationSeconds,0,300,"OBSERVATION"),hold=num(p.holdSeconds,0,300,"HOLD");
  const aimId=key(p.aimId,"AIM_ID"),path=array(p.path,48,"PATH"),nearby=array(p.nearby,64,"NEARBY");
  need(path.length>=2&&p.areaComplete===true&&p.pathComplete===true,"INCOMPLETE_GEOMETRY");
  const pathIds=new Set(),hps=new Map(),initialHp=new Map(),kills=new Set(),receipts=[],areaReceipts=[];
  let last=-1,aim: any=null;
  for(const entry of path){
    obj(entry,"PATH_ENTRY");const id=key(entry.id,"CONTACT_ID");need(!pathIds.has(id),"DUPLICATE_CONTACT");pathIds.add(id);key(entry.sourceRef,"CONTACT_SOURCE");
    const d=num(entry.distance,0,100000,"DISTANCE");need(d>last,"UNORDERED_PATH");last=d;
    if(entry.kind==="target"){
      const mh=integer(entry.maxHP,1,100000000,"MAX_HP"),hp=integer(entry.hp,1,mh,"TARGET_HP");hps.set(id,hp);initialHp.set(id,hp);
      bool(entry.real,"REAL_TARGET");bool(entry.unaware,"UNAWARE");bool(entry.through,"THROUGH");bool(entry.damageAllowed,"DAMAGE_ALLOWED");
      integer(entry.priorShots,0,100000,"PRIOR_SHOTS");integer(entry.priorDirect,0,100000,"PRIOR_DIRECT");
      num(entry.magicDef,0,1000000,"MAGIC_DEF");num(entry.resist,0,1,"RESIST");bool(entry.holySusceptible,"HOLY");
      const zones=array(entry.zones,8,"ZONES");need(zones.length>0,"EMPTY_ZONES");
      for(const z of zones){obj(z,"ZONE");key(z.id,"ZONE_ID");num(z.D,0,10000,"DIFFICULTY");num(z.def,0,1000000,"DEF");num(z.K,1,100,"CRIT_K");bool(z.critical,"CRITICAL");bool(z.exact,"EXACT");bool(z.adjacent,"ADJACENT");need(!z.exact||z.critical,"EXACT_NOT_CRIT");}
      if(id===aimId)aim=entry;
    }else if(entry.kind==="barrier")num(entry.resistance,0,1000000,"GAME_BARRIER_RESISTANCE");
    else need(entry.kind==="boundary"||entry.kind==="clear","CONTACT_KIND");
  }
  need(aim!==null,"AIM_NOT_IN_PATH");if(!aim)throw Error("ARTEMIS_AIM_NOT_IN_PATH");
  need(["boundary","clear"].includes(path[path.length-1].kind)&&path.slice(0,-1).every(e=>e.kind!=="boundary"&&e.kind!=="clear"),"NO_TERMINAL");
  need(aim.damageAllowed,"AIM_PROTECTED");
  const areaIds=new Set();
  for(const e of nearby){
    obj(e,"AREA_TARGET");const id=key(e.id,"AREA_ID");need(!areaIds.has(id),"DUPLICATE_AREA");areaIds.add(id);key(e.sourceRef,"AREA_SOURCE");
    const mh=integer(e.maxHP,1,100000000,"AREA_MAX_HP"),hp=integer(e.hp,1,mh,"AREA_HP");
    if(initialHp.has(id))need(initialHp.get(id)===hp,"INCONSISTENT_HP");
    else{initialHp.set(id,hp);hps.set(id,hp);}
    num(e.distanceFromImpact,0,100000,"AREA_DISTANCE");num(e.magicDef,0,1000000,"AREA_DEF");num(e.resist,0,1,"AREA_RESIST");bool(e.damageAllowed,"AREA_ALLOWED");bool(e.real,"AREA_REAL");
  }
  const eligible=n>=0&&aim.unaware&&aim.priorDirect===0;
  need((extraSTM===0&&extraMP===0)||eligible,"FIRST_WORD_GATE");
  const attackBase=n<0?20:46+Math.round(([46,55,64,73,79,85,91,97,103,109,115][n]-46)*tec/75);
  const baseATK=attackBase+ammo.atk,range=(n<0?40:150*(1+.05*n))*ammo.r+(skill==="SR003"?50:0),speed=n<0?70:100*(1+.08*n);
  need(aim.distance<=1.25*range,"OUTSIDE_GEOMETRIC_LIMIT");
  let draw=(n<0?.5:.7+.75*Math.min(n,3)+Math.max(0,n-3))*75/str;
  if(skill==="SR002")draw=Math.min(draw,Math.max(.6,.7*draw));
  if(aim.distance>range)draw+=1;
  const spentSTM=1+Math.max(0,n)+(skill==="SR001"?2:skill==="SR002"||skill==="SR003"?1:0)+extraSTM+Math.floor(hold/2);
  const reinforce=Math.max(0,n-ammo.cap),spentMP=reinforce+extraMP+(skill==="SR003"?(discountRing?1:2):0);
  need(stm>=spentSTM&&mp>=spentMP&&dur>0,"RESOURCES");
  const invert=n<0?0:[0,.1,.2,.3,.4,.5,.6,.7,.8,.85,.9][n],defFactor=(1-invert)*(skill==="SR001"?.2:1),flat=ammo.flat+(skill==="SR001"?8:0);
  const firstWord=eligible?1.5+.05*extraSTM+.1*extraMP:1;
  const cold=stationary&&aim.distance>=120&&observation>=5?1+.1*Math.min(5,Math.floor(observation-5)):1;
  const loss=[1,.75,.5,.4][Math.min(3,aim.priorShots)];
  let force=baseATK,budget=n>=4?10*(n-3):0,wave: {originId:string;power:number;radius:number;audibleRadius:number}|null=null,stop="clear",travelDistance=0,critical=false,ringRestore=0;
  const realById=new Map();
  for(const e of path)if(e.kind==="target")realById.set(e.id,e.real);
  for(const e of nearby){if(realById.has(e.id))need(realById.get(e.id)===e.real,"INCONSISTENT_TARGET_TYPE");realById.set(e.id,e.real);}
  const damage=(id: string,amount: number)=>{const hp=hps.get(id);need(typeof hp==="number","UNKNOWN_HP");const effective=Math.min(hp,amount);hps.set(id,hp-effective);if(hp>0&&hp-effective===0)kills.add(id);return effective;};
  for(const e of path){
    if(e.distance>1.25*range){stop="range_limit";travelDistance=1.25*range;break;}
    travelDistance=e.distance;
    if(e.kind==="boundary"||e.kind==="clear"){stop=e.kind;break;}
    if(e.kind==="barrier"){
      const passed=budget>=e.resistance&&force>e.resistance;
      if(passed){budget-=e.resistance;force-=e.resistance;}
      receipts.push({id:e.id,kind:"barrier",passed,remainingForce:force,remainingBudget:budget});
      if(!passed){stop="barrier";break;}continue;
    }
    if(!e.damageAllowed||hps.get(e.id)===0){receipts.push({id:e.id,kind:"target",skipped:true});if(!e.damageAllowed){stop="protected";break;}continue;}
    const C=n<0||!stationary?149:e.distance>60&&e.distance<=range?179:159;
    const zones: any[]=e.zones,probabilities=zones.map((z)=>Math.max(0,Math.min(100,50+2*(94-z.D)+C)));
    for(let j=1;j<probabilities.length;j++)need(probabilities[j]>=probabilities[j-1],"ZONE_ORDER");
    let roll: number|null=null;
    if(probabilities[0]===100)roll=1;
    else if(probabilities[probabilities.length-1]>0){seed=next(seed);roll=1+Math.floor(seed/4294967296*100);}
    let index=roll===null?-1:probabilities.findIndex(v=>(roll as number)<=v);
    if(index<0){receipts.push({id:e.id,kind:"target",hit:false,roll,probabilities});continue;}
    const z=zones[index],edge=index>0&&z.adjacent&&!z.critical&&zones[index-1].critical&&(roll as number)<=Math.min(probabilities[index],probabilities[index-1]+Math.min(20,Math.floor(luc/10)));
    const isCrit=z.critical||edge,exact=z.exact&&!edge,def=Math.max(0,Math.floor(z.def*defFactor+1e-10)-flat);
    const primary=e.id===aimId;
    const K=(edge?1.5:z.K)*(isCrit&&primary?firstWord:1)*(isCrit?1+.1*Math.floor(Math.max(0,e.distance-100)/10):1)*(isCrit&&primary?cold:1);
    const D=Math.floor(Math.max(1,force-def)*K*(primary?loss:1)*(p.ammoId==="A-FP01"&&e.holySusceptible?1.25:1));
    const before=hps.get(e.id),effective=damage(e.id,D);
    critical=critical||isCrit;
    if(primary&&isCrit&&n>=1&&e.real&&before>0&&hps.get(e.id)===0&&ringEquipped&&ringReady)ringRestore=Math.min(3,Math.max(0,Math.floor((D-before)/200)),maxMP-(mp-spentMP));
    receipts.push({id:e.id,kind:"target",hit:true,zone:z.id,roll:probabilities[0]===100?null:roll,probabilities,critical:isCrit,exact,edge,def,K,direct:D,effective,hpAfter:hps.get(e.id)});
    if(!wave&&exact&&isCrit&&n>=3){
      const W=Math.floor(.2*D),R=.2*Math.sqrt(D);wave={originId:e.id,power:W,radius:R,audibleRadius:4*R};
      const targets=[{...e,distanceFromImpact:0},...nearby.filter(x=>x.id!==e.id)];
      for(const a of targets){
        const r=a.distanceFromImpact,hp=hps.get(a.id);
        if(r>R||hp===0||!a.damageAllowed)continue;
        const raw=Math.floor(W*Math.max(0,1-r/R)),amount=Math.max(0,Math.floor(raw-a.magicDef)),effectiveAoE=damage(a.id,amount);
        const control=hps.get(a.id)>0?(r<=.35*R?{type:"stun",seconds:Math.min(4,1.5*D/e.maxHP)*(1-a.resist)}:r<=.65*R?{type:"stagger",seconds:Math.min(3,D/e.maxHP)*(1-a.resist)}:null):null;
        areaReceipts.push({id:a.id,raw,damage:amount,effective:effectiveAoE,hpAfter:hps.get(a.id),control});
      }
    }
    if(e.through){force=Math.floor(force*.5);if(force<=0){stop="spent";break;}}
    else{stop="target";break;}
  }
  const wearBase=n<=2?.1:n===3?.2:n<=7?.3:.5,wear=wearBase*(swamp||critical?.5:1);
  need(dur>=wear,"DURABILITY");
  const flight=travelDistance/speed,elapsed=Math.max(draw,observation)+hold+flight;
  const cooldown=skill==="SR001"?8:skill==="SR002"?6:skill==="SR003"?10:0;
  return {...base,kind:p.kind,charge:n,baseATK,range,speed,drawSeconds:draw,elapsedSeconds:elapsed,flightSeconds:flight,firstWord,cold,loss,penetration:1-defFactor,flat,spentSTM,spentMP,reinforce,wear,releaseSilent:true,flightSilent:true,stop,remainingForce:force,remainingBudget:budget,contacts:receipts,wave,area:areaReceipts,kills:[...kills].filter(id=>realById.get(id)===true),trainingDestroyed:[...kills].filter(id=>realById.get(id)===false),nextSeed:seed,after:{stm:stm-spentSTM,mp:mp-spentMP+ringRestore,dur:Math.round((dur-wear)*100)/100,ammoCount:ammoCount-1,ringRestore,ringCooldown:ringRestore>0?60:null,swampSeconds:critical?20:null,skillCooldown:Math.max(0,cooldown-flight),hp:Object.fromEntries(hps)},limitations:["caller_supplied_game_geometry","no_automatic_world_generation","no_automatic_rewards_or_commit","nearby_distances_must_be_for_first_exact_critical"]};
}
