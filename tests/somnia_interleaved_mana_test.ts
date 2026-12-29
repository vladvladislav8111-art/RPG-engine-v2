import assert from "node:assert/strict";
import {resolveLabMechanicalActions} from "../src/rpg_lab_v1/mechanical_actions.ts";
import {resolveLabContinuousProcesses} from "../src/rpg_lab_v1/continuous_process.ts";
import type {LabPack} from "../src/rpg_lab_v1/engine.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
import type {LabTurnWithPlan} from "../src/rpg_lab_v1/turn_guard.ts";
const pack:LabPack={
 schema:"RPG_LAB_PACK_V1",projectId:"somnia_orario_current",worldId:"danmachi.somnia",
 formulas:{cost_clean:"-252",cost_volley1:"-ceil((10+(arrow_count-1)*arrow_extra)*0.8055)",
 cost_volley8:"-ceil((10+(arrow_count-1)*arrow_extra+arrow_count*70)*0.8055)",arrow_count:"10",arrow_extra:"3",xp:"6.5"},
 resources:{mp:{min:0,max:4530.5},xp:{min:0,max:10000}},lootTables:{},prices:{},economy:{taxRate:0},
 locations:{room:{name:"Room",kind:"room",neighbors:{}}},npcProfiles:{},progression:{},
 actionRules:{
 "somnia.clean.two_hands":{maxCount:15,secondsPerUse:60,resourceFormulas:{mp:"cost_clean"}},
 "somnia.volley.q1":{maxCount:120,secondsPerUse:3.2,resourceFormulas:{mp:"cost_volley1",xp:"xp"}},
 "somnia.volley.q8":{maxCount:7,secondsPerUse:14.4,resourceFormulas:{mp:"cost_volley8",xp:"xp"}}},
 continuousRules:{passiveMana:{resourceRatesPerHour:{mp:90078.9}}}
};
const setup=(mp:number):LabSession=>({schema:"RPG_LAB_SESSION_V1",projectId:pack.projectId,sessionId:"isolated",
 gameClock:"D1 00:00",player:{resources:{mp,xp:0},stats:{},inventory:{},locationId:"room"},discovered:["room"],npcs:{},events:[],worldEvents:[]});
const event=(ruleId:string,count:number,time:string):LabTurnWithPlan=>({sourceRef:"preview",kind:"player_turn",summary:"Isolated test",knownBy:[],gmConfirmed:true,time,engineActions:[{ruleId,count}]});
function run(s:LabSession,e:LabTurnWithPlan,p=pack){
 const original=JSON.stringify(s);
 const m=resolveLabMechanicalActions(p,s,e);
 const result=resolveLabContinuousProcesses(p,s,m.event,true,m.interleaved);
 assert.equal(JSON.stringify(s),original);
 return {m,result};
}
Deno.test("Somnia: pay six cleaning cycles separately, no double regeneration, no mutation",()=>{
 const e=event("somnia.clean.two_hands",1,"D1 00:01");
 const {result}=run(setup(42),e);
 assert.ok(Math.abs(result.event.effects!.resources!.mp-(90078.9/60-252))<1e-8);
 assert.ok(Math.abs(result.receipt[0].deltas.mp-90078.9/60)<1e-8);
 assert.throws(()=>run(setup(41),e),/LAB_ENGINE_RESOURCE_INSUFFICIENT:mp/);
 const capped=run(setup(4530.5),e).result;
 assert.equal(capped.event.effects!.resources!.mp,undefined);
 assert.ok(Math.abs(capped.receipt[0].deltas.mp-252)<1e-8);
 const other={...pack,projectId:"other"};
 assert.throws(()=>run(setup(42),e,other),/LAB_ENGINE_RESOURCE_INSUFFICIENT:mp/);
});
Deno.test("Somnia: all eight charge variants, individual spend and timing, residual regeneration",()=>{
 const costs=[30,111,191,272,353,433,514,594];
 for(let q=1;q<=8;q++){
  const t=(4+2*(q-1))/1.25,clock="D1 00:00:"+t.toFixed(3).padStart(6,"0");
  const e=event("somnia.volley.q"+q,1,clock);
  const c=run(setup(costs[q-1]),e).result;
  assert.ok(Math.abs((c.event.effects!.resources!.mp??0)-(90078.9*t/3600-costs[q-1]))<1e-8);
  assert.equal(c.event.effects!.resources!.xp,6.5);
  assert.throws(()=>run(setup(costs[q-1]-1),e),/LAB_ENGINE_RESOURCE_INSUFFICIENT:mp/);
 }
 const c=run(setup(30),event("somnia.volley.q1",2,"D1 00:00:10")).result;
 assert.ok(Math.abs(c.event.effects!.resources!.mp-(90078.9/360-60))<1e-8);
 assert.ok(Math.abs(c.receipt[0].deltas.mp-90078.9/360)<1e-8);
});
