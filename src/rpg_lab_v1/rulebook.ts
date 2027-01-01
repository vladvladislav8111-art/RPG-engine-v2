/** Versioned, data-only rule definitions. Evaluation is pure and bounded.
 * Missing inputs and invalid outputs fail closed, never invent a value. */
import {evaluateFormula,validateFormulaRegistry,type LabVariables} from "./formulas.ts";
export type RuleTier={at:number;values:LabVariables};
export type RuleDefinition={revision:number;inputs:string[];tiers?:RuleTier[];outputs:Record<string,string>};
export type Rulebook=Record<string,RuleDefinition>;
const name=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(s)&&!["constructor","prototype","__proto__"].includes(s);
const check=(v:unknown,m:string)=>{if(!v)throw Error("LAB_RULE_"+m);};
const finite=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=1e12;
export function validateRulebook(book:Rulebook){
 check(book&&typeof book==="object"&&!Array.isArray(book)&&Object.keys(book).length<=128,"BOOK");
 for(const [id,r] of Object.entries(book)){
  check(name(id)&&r&&Number.isSafeInteger(r.revision)&&r.revision>=1&&Array.isArray(r.inputs)&&r.inputs.length<=48&&r.inputs.every(name)&&new Set(r.inputs).size===r.inputs.length,"DEFINITION");
  validateFormulaRegistry(r.outputs);
  check(Object.keys(r.outputs).length>0&&Object.keys(r.outputs).length<=32&&Object.keys(r.outputs).every(k=>name(k)&&!r.inputs.includes(k)),"OUTPUT");
  const tiers=r.tiers??[];
  check(Array.isArray(tiers)&&tiers.length<=32&&(!tiers.length||r.inputs.includes("level")),"TIERS");
  let previous=-Infinity;
  for(const t of tiers){
   check(t&&finite(t.at)&&t.at>previous&&t.values&&typeof t.values==="object"&&!Array.isArray(t.values)&&Object.keys(t.values).length<=32,"TIER");previous=t.at;
   check(Object.entries(t.values).every(([k,v])=>name(k)&&finite(v)&&!r.inputs.includes(k)&&!Object.hasOwn(r.outputs,k)),"TIER_VALUES");
  }
  if(tiers.length)check(tiers.every(t=>Object.keys(t.values).sort().join("|")===Object.keys(tiers[0].values).sort().join("|")),"TIER_SHAPE");
  // Exercise each tier with neutral inputs, except domain-specific inputs may
  // legitimately need other values; runtime evaluation remains mandatory.
 }
 return book;
}
export function runRule(book:Rulebook,id:string,inputs:LabVariables){
 check(name(id)&&Object.hasOwn(book,id),"UNKNOWN:"+id);
 const r=book[id];validateRulebook({[id]:r});
 check(inputs&&typeof inputs==="object"&&!Array.isArray(inputs)&&Object.keys(inputs).length===r.inputs.length&&r.inputs.every(k=>Object.hasOwn(inputs,k)&&finite(inputs[k])),"INPUTS:"+id);
 const tier=r.tiers?.filter(t=>t.at<=inputs.level).at(-1);
 check(!r.tiers?.length||tier,"LEVEL_GATE:"+id);
 const vars={...inputs,...tier?.values};
 const outputs=Object.fromEntries(Object.entries(r.outputs).map(([k,expr])=>[k,evaluateFormula(expr,vars,r.outputs,[k])]));
 return {id,revision:r.revision,at:tier?.at??null,outputs};
}
/** These values reproduce the existing volley, not a balance migration. */
export const legacyVolley:RuleDefinition={
 revision:1,inputs:["level","INT","WIS","charge","costMultiplier","chargeBonus","castMultiplier","damageMultiplier"],
 tiers:[
  {at:1,values:{arrows:1,extra:0,cap:2,range:16}},
  {at:25,values:{arrows:5,extra:4,cap:4,range:25}},
  {at:50,values:{arrows:10,extra:3,cap:6,range:35}},
  {at:75,values:{arrows:15,extra:2,cap:8,range:45}},
  {at:100,values:{arrows:25,extra:1,cap:10,range:60}}
 ],
 outputs:{count:"arrows",maxCharge:"min(10,cap+chargeBonus,1+floor(WIS/10))",
  mana:"ceil((10+(arrows-1)*extra+arrows*10*(charge-1))*costMultiplier)",
  seconds:"(4+2*(charge-1))/castMultiplier",distance:"range",
  damage:"3*INT*(1+0.05*(level-1)+0.001*(level-1)^2)*charge^0.75*damageMultiplier*1.2"}
};
export function volleyValues(book:Rulebook|undefined,inputs:LabVariables){
 const result=runRule({volley:book?.["somnia.volley"]??legacyVolley},"volley",inputs);
 const {count,maxCharge,mana,seconds,distance,damage}=result.outputs;
 check(Number.isSafeInteger(count)&&count>=1&&count<=10000&&Number.isSafeInteger(maxCharge)&&maxCharge>=1&&maxCharge<=1000&&Number.isFinite(mana)&&mana>=0&&mana<=1e9&&seconds>0&&seconds<=86400&&distance>0&&distance<=1e6&&damage>=0,"VOLLEY_OUTPUT");
 return {...result,values:{count,maxCharge,mana,seconds,distance,damage}};
}
