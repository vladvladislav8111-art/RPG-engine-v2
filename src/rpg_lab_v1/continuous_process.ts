/** Deterministic background production and regeneration, driven by exact
 * elapsed game time. Coupled rates stop together at a stock or capacity
 * boundary. No real-time worker and no unapproved production. */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import type {LabTurnWithPlan} from "./turn_guard.ts";
import {elapsedLabMs} from "./game_clock.ts";
export type LabContinuousRule={
 activeResource?:string; // set to exactly 1 by an approved engine action
 resourceRatesPerHour:Record<string,number>;
 locationIds?:string[];
};
export type ContinuousReceipt={ruleId:string;elapsedSeconds:number;workedSeconds:number;deltas:Record<string,number>};
export function validateLabContinuousRules(rules:Record<string,LabContinuousRule>,pack:LabPack){
 if(!rules||typeof rules!=="object"||Array.isArray(rules)||Object.keys(rules).length>64)throw Error("LAB_CONTINUOUS_RULES_INVALID");
 const gates=new Set<string>();
 for(const [id,r] of Object.entries(rules)){
  if(!/^[A-Za-z_][A-Za-z0-9_.:-]{0,79}$/.test(id)||["constructor","prototype","__proto__"].includes(id)||!r||
   !r.resourceRatesPerHour||typeof r.resourceRatesPerHour!=="object"||Array.isArray(r.resourceRatesPerHour)||
   Object.keys(r.resourceRatesPerHour).length<1||Object.keys(r.resourceRatesPerHour).length>24||
   (r.activeResource!==undefined&&(!Object.hasOwn(pack.resources,r.activeResource)||pack.resources[r.activeResource].min!==0||pack.resources[r.activeResource].max!==1))||
   (r.locationIds!==undefined&&(!Array.isArray(r.locationIds)||!r.locationIds.length||r.locationIds.some(id=>!Object.hasOwn(pack.locations,id)))))
   throw Error("LAB_CONTINUOUS_RULE_INVALID:"+id);
  if(r.activeResource)gates.add(r.activeResource);
  for(const [k,v] of Object.entries(r.resourceRatesPerHour)){
   if(!Object.hasOwn(pack.resources,k)||typeof v!=="number"||!Number.isFinite(v)||v===0||Math.abs(v)>1e8)
    throw Error("LAB_CONTINUOUS_RATE_INVALID:"+id+":"+k);
  }
 }
 for(const r of Object.values(rules))if(Object.keys(r.resourceRatesPerHour).some(k=>gates.has(k)))throw Error("LAB_CONTINUOUS_GATE_MUTATION");
}
// Only the confirmed, ungated single-resource rule of the Somnia import is
// eligible for interleaving. Other campaigns retain their start-of-turn semantics.
export function somniaPassiveManaRate(pack:LabPack):number{
 const r=pack.continuousRules?.passiveMana;
 if(pack.projectId!=="somnia_orario_current"||pack.worldId!=="danmachi.somnia"||
  !r||r.activeResource!==undefined||r.locationIds!==undefined||
  Object.keys(r.resourceRatesPerHour).length!==1)return 0;
 const rate=r.resourceRatesPerHour.mp;
 return Number.isFinite(rate)&&rate>0?rate:0;
}
export function resolveLabContinuousProcesses(pack:LabPack,session:LabSession,event:LabTurnWithPlan,engineCalculated=false,
 interleaved?:ContinuousReceipt){

 const receipt:ContinuousReceipt[]=[];
 if(!pack.continuousRules||event.kind!=="player_turn")return {event,receipt};
 if(event.playerSystem||event.linos)throw Error("LAB_CONTINUOUS_BESPOKE_SYSTEM_CONFLICT");
 const elapsed=elapsedLabMs(session.gameClock,event.time);
 if(elapsed===null||elapsed<0||elapsed>7*86400000)throw Error("LAB_CONTINUOUS_CLOCK_INVALID");
 const original=session.player.resources,resources={...original};
 for(const [key,delta] of Object.entries(event.effects?.resources??{})){
  if(!engineCalculated&&Object.values(pack.continuousRules).some(r=>Object.hasOwn(r.resourceRatesPerHour,key)||r.activeResource===key))
   throw Error("LAB_CONTINUOUS_MANUAL_DELTA_FORBIDDEN");
  const def=pack.resources[key];const value=(resources[key]??0)+delta;
  if(!def||value<def.min||value>def.max)throw Error("LAB_CONTINUOUS_PRE_EFFECT_INVALID");
  resources[key]=value;
 }
 for(const [ruleId,rule] of Object.entries(pack.continuousRules).sort(([a],[b])=>a.localeCompare(b))){
  // Start-of-turn gate and location determine whether the process ran during
  // this interval. A new activation is effective on the NEXT interval.
  if(rule.activeResource!==undefined&&original[rule.activeResource]!==1)continue;
  if(rule.locationIds&&(!rule.locationIds.includes(session.player.locationId??"")||
    (event.playerLocationId!==undefined&&event.playerLocationId!==session.player.locationId)))continue;
  const prior=ruleId==="passiveMana"&&somniaPassiveManaRate(pack)>0&&engineCalculated?interleaved:undefined;
  let hours=Math.max(0,elapsed/3600000-(prior?.elapsedSeconds??0)/3600);
  for(const [key,rate] of Object.entries(rule.resourceRatesPerHour)){
   const d=pack.resources[key],value=resources[key]??d.min;
   hours=Math.max(0,Math.min(hours,rate>0?(d.max-value)/rate:(value-d.min)/-rate));
  }
  if(hours<=0){if(prior&&prior.workedSeconds>0)receipt.push({...prior,elapsedSeconds:elapsed/1000});continue;}
  const deltas:Record<string,number>={};
  for(const [key,rate] of Object.entries(rule.resourceRatesPerHour)){
   const d=pack.resources[key],old=resources[key]??d.min;
   if(!Object.hasOwn(original,key))throw Error("LAB_CONTINUOUS_RESOURCE_UNINITIALIZED:"+key);
   const v=Math.max(d.min,Math.min(d.max,old+rate*hours));
   resources[key]=v;deltas[key]=v-old;
  }
  if(prior)deltas.mp=(deltas.mp??0)+(prior.deltas.mp??0);
  receipt.push({ruleId,elapsedSeconds:elapsed/1000,workedSeconds:hours*3600+(prior?.workedSeconds??0),deltas});
 }
 if(!receipt.length)return {event,receipt};
 const deltas=Object.fromEntries(Object.entries(resources).map(([k,v])=>[k,v-(original[k]??0)]).filter(([,v])=>v!==0));
 return {event:{...event,effects:{...event.effects,resources:deltas}},receipt};
}
