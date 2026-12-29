/** Declarative authoritative actions for worlds without a bespoke character
 * system. Only pack-approved formulas may produce effects. No caller-supplied
 * deltas or random seeds; resource bounds are checked after each action. */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import {elapsedLabMs} from "./game_clock.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
import {evaluateFormula} from "./formulas.ts";
import {somniaPassiveManaRate,type ContinuousReceipt} from "./continuous_process.ts";
const ID=/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/;
const good=(x:unknown):x is string=>typeof x==="string"&&ID.test(x)&&!["constructor","prototype","__proto__"].includes(x);
export type LabActionRule={maxCount:number;minutesPerUse?:number;secondsPerUse?:number;
 resourceFormulas?:Record<string,string>;inventoryFormulas?:Record<string,string>;
 locationIds?:string[]};
export type LabEngineAction={ruleId:string;count:number};
export function validateLabActionRules(rules:Record<string,LabActionRule>,pack:LabPack){
 if(!rules||typeof rules!=="object"||Array.isArray(rules)||Object.keys(rules).length>128)throw Error("LAB_ACTION_RULES_INVALID");
 for(const [id,r] of Object.entries(rules)){
  if(!good(id)||!r||!Number.isInteger(r.maxCount)||r.maxCount<1||r.maxCount>10000||
   ((r.minutesPerUse===undefined)===(r.secondsPerUse===undefined))||
   (r.minutesPerUse!==undefined&&(!Number.isInteger(r.minutesPerUse)||r.minutesPerUse<0||r.minutesPerUse>10080))||
   (r.secondsPerUse!==undefined&&(!Number.isFinite(r.secondsPerUse)||r.secondsPerUse<0||r.secondsPerUse>604800||
     Math.abs(r.secondsPerUse*1000-Math.round(r.secondsPerUse*1000))>1e-6))||
   (r.locationIds!==undefined&&(!Array.isArray(r.locationIds)||r.locationIds.some(x=>!pack.locations[x]))))
   throw Error("LAB_ACTION_RULE_INVALID:"+id);
  for(const [kind,defs] of [["resource",r.resourceFormulas],["inventory",r.inventoryFormulas]] as const){
   if(defs===undefined)continue;
   if(!defs||typeof defs!=="object"||Array.isArray(defs)||Object.keys(defs).length>32)throw Error("LAB_ACTION_EFFECTS_INVALID");
   for(const [k,f] of Object.entries(defs)){
    if(!good(k)||!good(f)||!Object.hasOwn(pack.formulas,f)||(kind==="resource"&&!Object.hasOwn(pack.resources,k)))
     throw Error("LAB_ACTION_FORMULA_UNKNOWN:"+id);
   }
  }
 }
}
export function resolveLabMechanicalActions(pack:LabPack,session:LabSession,event:LabTurnWithPlan){
 if(pack.worldId==="danmachi.somnia"&&pack.projectId==="somnia_orario_current"&&event.engineActions){
  // SK021: interpolate only the missing charge steps of the imported loadout.
  const base=pack.actionRules?.["somnia.volley.q1"];
  if(base&&pack.formulas.cost_volley8==="-ceil((10+(arrow_count-1)*arrow_extra+arrow_count*70)*0.8055)"&&
     base.secondsPerUse===3.2&&pack.actionRules?.["somnia.volley.q8"]?.secondsPerUse===14.4){
   const formulas={...pack.formulas},rules={...pack.actionRules};
   for(let q=2;q<8;q++){
    const id="somnia.volley.q"+q,key="cost_volley"+q;
    if(Object.hasOwn(rules,id)||Object.hasOwn(formulas,key))continue;
    formulas[key]=pack.formulas.cost_volley8.replace("*70)","*"+(10*(q-1))+")");
    rules[id]={...base,secondsPerUse:(4+2*(q-1))/1.25,resourceFormulas:{...base.resourceFormulas,mp:key}};
   }
   pack={...pack,formulas,actionRules:rules};
  }
 }
 if(event.engineActions===undefined){
  if(pack.actionRules&&event.effects&&event.kind==="player_turn")
   throw Error("LAB_ENGINE_ACTION_REQUIRED_NO_MANUAL_DELTA");
  return {event,receipt:[] as {ruleId:string;count:number;minutes:number}[],interleaved:undefined};
 }
 if(!pack.actionRules||!Array.isArray(event.engineActions)||event.engineActions.length<1||event.engineActions.length>32||
  event.effects||event.linos||event.playerSystem||event.kind!=="player_turn")throw Error("LAB_ENGINE_ACTION_CONFLICT");
 const elapsed=elapsedLabMs(session.gameClock,event.time);
 if(elapsed===null||elapsed<0)throw Error("LAB_ENGINE_ACTION_CLOCK_INVALID");
 const resources={...session.player.resources},inventory={...session.player.inventory};
 const receipt=[];let totalMs=0,totalUses=0;
 const rate=somniaPassiveManaRate(pack);
 const interleaved:ContinuousReceipt|undefined=rate>0?
  {ruleId:"passiveMana",elapsedSeconds:0,workedSeconds:0,deltas:{mp:0}}:undefined;
 const regenerate=(seconds:number)=>{
  if(!interleaved)return;
  const old=resources.mp;
  if(!Number.isFinite(old))throw Error("LAB_CONTINUOUS_RESOURCE_UNINITIALIZED:mp");
  const actual=Math.min(seconds,Math.max(0,(pack.resources.mp.max-old)*3600/rate));
  const next=Math.min(pack.resources.mp.max,old+rate*actual/3600);
  resources.mp=next;
  interleaved.elapsedSeconds+=seconds;interleaved.workedSeconds+=actual;
  interleaved.deltas.mp+=next-old;
 };
 for(const a of event.engineActions){
  if(!a||!good(a.ruleId)||!Object.hasOwn(pack.actionRules,a.ruleId))throw Error("LAB_ENGINE_ACTION_UNKNOWN");
  const rule=pack.actionRules[a.ruleId];
  if(!Number.isInteger(a.count)||a.count<1||a.count>rule.maxCount||
    (rule.locationIds&&!rule.locationIds.includes(session.player.locationId??""))||
    (rule.locationIds&&event.playerLocationId!==undefined&&event.playerLocationId!==session.player.locationId))
   throw Error("LAB_ENGINE_ACTION_BOUNDS");
  totalUses+=a.count;if(totalUses>10000)throw Error("LAB_ENGINE_ACTION_BATCH_LIMIT");
  const ms=rule.minutesPerUse!==undefined?rule.minutesPerUse*60000:Math.round(rule.secondsPerUse!*1000);
  const minutes=ms*a.count/60000;
  totalMs+=ms*a.count;if(totalMs>elapsed)throw Error("LAB_ENGINE_ACTION_TIME_INSUFFICIENT");
  // Count is evaluated one use at a time: an action cannot spend resources
  // gained only later, and multiple casts cannot bypass a resource floor.
  for(let i=0;i<a.count;i++){
   const env:Record<string,number>={count:1,minutes:ms/60000,seconds:ms/1000};
   for(const [k,v] of Object.entries(session.player.stats))if(/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))env["stat_"+k]=v;
   for(const [k,v] of Object.entries(resources))if(/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))env["resource_"+k]=v;
   const pendingResources:Record<string,number>={},pendingInventory:Record<string,number>={};
   // Cleaning is six 10-second two-hand maintenance cycles, not a
   // single 252 MP payment. Other effects are awarded once per full minute.
   const cleanCycle=!!interleaved&&a.ruleId==="somnia.clean.two_hands"&&ms===60000&&
    rule.resourceFormulas?.mp==="cost_clean"&&pack.formulas.cost_clean==="-252";
   for(const [k,f] of Object.entries(rule.resourceFormulas??{})){
    const def=pack.resources[k],current=resources[k]??def.min;
    const delta=evaluateFormula(pack.formulas[f],env,pack.formulas,[f]);
    if(cleanCycle&&k==="mp")continue;
    const next=current+delta;if(next<def.min-1e-8)throw Error("LAB_ENGINE_RESOURCE_INSUFFICIENT:"+k);
    pendingResources[k]=Math.max(def.min,Math.min(def.max,next));
   }
   for(const [k,f] of Object.entries(rule.inventoryFormulas??{})){
    const delta=evaluateFormula(pack.formulas[f],env,pack.formulas,[f]);
    const next=(inventory[k]??0)+delta;
    if(!Number.isSafeInteger(next)||next<0||next>1e12)throw Error("LAB_ENGINE_INVENTORY_INSUFFICIENT:"+k);
    pendingInventory[k]=next;
   }
   if(cleanCycle){
    for(let j=0;j<6;j++){
     if(resources.mp<pack.resources.mp.min+42-1e-8)throw Error("LAB_ENGINE_RESOURCE_INSUFFICIENT:mp");
     resources.mp=Math.max(pack.resources.mp.min,resources.mp-42);
     regenerate(10);
    }
   }
   Object.assign(resources,pendingResources);Object.assign(inventory,pendingInventory);
   if(!cleanCycle)regenerate(ms/1000);
  }
  receipt.push({ruleId:a.ruleId,count:a.count,minutes});
 }
 const deltas=(before:Record<string,number>,after:Record<string,number>)=>Object.fromEntries(
  Object.entries(after).map(([k,v])=>[k,v-(before[k]??0)]).filter(([,v])=>v!==0));
 return {event:{...event,effects:{resources:deltas(session.player.resources,resources),
  inventory:deltas(session.player.inventory,inventory)}},receipt,interleaved};
}
