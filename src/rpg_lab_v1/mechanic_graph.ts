/** Pure configurable derived-stat and equipment graph. No state or authoring side effects. */
import {evaluateFormula,validateFormulaRegistry,type LabVariables,type LabFormulaRegistry} from "./formulas.ts";
export type GraphModifier={target:string;operation:"add"|"multiply";expression:string;requiresTags?:string[];uniqueGroup?:string};
export type MechanicGraph={revision:number;inputs:string[];nodes:LabFormulaRegistry;items?:Record<string,{modifiers:GraphModifier[]}>};
export type EquippedInstance={instanceId:string;itemId:string};
const key=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z_][A-Za-z0-9_.]{0,63}$/.test(x)&&!["constructor","prototype","__proto__"].includes(x)&&!x.startsWith("_effect.");
const need=(v:unknown,m:string)=>{if(!v)throw Error("LAB_GRAPH_"+m);};
const finite=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=1e12;
export function evaluateMechanicGraph(graph:MechanicGraph,base:LabVariables,equipped:EquippedInstance[]=[],tags:string[]=[]){
 need(graph&&Number.isSafeInteger(graph.revision)&&graph.revision>0&&Array.isArray(graph.inputs)&&graph.inputs.length<=48&&graph.inputs.every(key)&&new Set(graph.inputs).size===graph.inputs.length,"DEFINITION");
 validateFormulaRegistry(graph.nodes);
 need(Object.keys(graph.nodes).length>0&&Object.keys(graph.nodes).length<=64&&Object.keys(graph.nodes).every(k=>key(k)&&!graph.inputs.includes(k)),"NODES");
 need(base&&typeof base==="object"&&!Array.isArray(base)&&Object.keys(base).length===graph.inputs.length&&graph.inputs.every(k=>Object.hasOwn(base,k)&&finite(base[k])),"INPUTS");
 need(Array.isArray(tags)&&tags.length<=64&&tags.every(t=>key(t))&&Array.isArray(equipped)&&equipped.length<=32,"LOADOUT");
 const items=graph.items??{};need(items&&typeof items==="object"&&!Array.isArray(items)&&Object.keys(items).length<=256,"ITEMS");
 for(const [id,item] of Object.entries(items)){
  need(key(id)&&item&&Array.isArray(item.modifiers)&&item.modifiers.length<=16,"ITEM");
  for(const m of item.modifiers)need(m&&key(m.target)&&Object.hasOwn(graph.nodes,m.target)&&["add","multiply"].includes(m.operation)&&typeof m.expression==="string"&&m.expression.length>0&&m.expression.length<=512&&
   (m.uniqueGroup===undefined||key(m.uniqueGroup))&&(m.requiresTags===undefined||Array.isArray(m.requiresTags)&&m.requiresTags.length<=16&&m.requiresTags.every(key)),"MODIFIER");
 }
 const seen=new Set<string>(),groups=new Map<string,string>(),active:{instanceId:string;itemId:string;modifier:GraphModifier}[]=[];
 for(const eq of [...equipped].sort((a,b)=>a.instanceId.localeCompare(b.instanceId))){
  need(eq&&key(eq.instanceId)&&key(eq.itemId)&&!seen.has(eq.instanceId)&&Object.hasOwn(items,eq.itemId),"EQUIPPED");seen.add(eq.instanceId);
  for(const m of items[eq.itemId].modifiers){
   if(m.requiresTags?.some(t=>!tags.includes(t)))continue;
   if(m.uniqueGroup){
    const signature=JSON.stringify(m),prior=groups.get(m.uniqueGroup);
    need(prior===undefined||prior===signature,"GROUP_CONFLICT");if(prior!==undefined)continue;groups.set(m.uniqueGroup,signature);
   }
   active.push({instanceId:eq.instanceId,itemId:eq.itemId,modifier:m});
  }
 }
 need(active.length<=64,"EFFECT_LIMIT");
 const registry={...graph.nodes};
 const valuesByTarget=new Map<string,{add:string[];multiply:string[]}>();
 active.forEach(({modifier:m},i)=>{
  const key="_effect."+i;registry[key]=m.expression;
  const list=valuesByTarget.get(m.target)??{add:[],multiply:[]};list[m.operation].push(key);valuesByTarget.set(m.target,list);
 });
 for(const [target,list] of valuesByTarget)registry[target]="("+[graph.nodes[target],...list.add].map(v=>"("+v+")").join("+")+")"+list.multiply.map(v=>"*("+v+")").join("");
 validateFormulaRegistry(registry);
 const values=Object.fromEntries(Object.keys(graph.nodes).map(k=>[k,evaluateFormula(registry[k],base,registry,[k])]));
 return {schema:"LAB_MECHANIC_GRAPH_V1",revision:graph.revision,values,applied:active.map(({instanceId,itemId,modifier},i)=>({instanceId,itemId,target:modifier.target,operation:modifier.operation,value:evaluateFormula(registry["_effect."+i],base,registry,["_effect."+i])})),readOnly:true,committed:false};
}
