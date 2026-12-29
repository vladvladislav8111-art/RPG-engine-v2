/** Somnia's source-attested loadout and forward-only instance ledger.
 * Legacy imported totals are untouched until a new explicit action. */
import {validateBiomeRun,type BiomeRun} from "./biome_catalog.ts";
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
export const isSomnia=(p:LabPack)=>p.projectId==="somnia_orario_current"&&p.worldId==="danmachi.somnia";
export const slots=["left","right","head","body","inner","cloak","feet","wrists","belt","neck","bracelet","ring1","ring2"] as const;
export type SomniaSlot=typeof slots[number];
type Attributes=Partial<Record<"STR"|"DEX"|"VIT"|"INT"|"WIS"|"LUK",number>>;
type Gear={slots:readonly SomniaSlot[];stats:Attributes;twoHanded?:boolean};
// 13:E495 (final stats), R805-FINAL, E983; only confirmed items.
const one=(slot:SomniaSlot,stats:Attributes):Gear=>({slots:[slot],stats});
const ring=(stats:Attributes):Gear=>({slots:["ring1","ring2"],stats});
export const gear:Record<string,Gear>={
 ITEM137:one("left",{INT:30,WIS:13}),ITEM138:one("right",{INT:15,WIS:28}),
 ITEM139:one("head",{INT:20,WIS:39}),ITEM140:one("body",{INT:35,WIS:16}),
 ITEM141:one("inner",{VIT:25,WIS:34}),ITEM142:one("cloak",{VIT:35,WIS:24}),
 ITEM143:one("feet",{VIT:35,DEX:24}),ITEM144:one("wrists",{INT:35,WIS:24}),
 ITEM145:one("belt",{INT:30,VIT:29}),ITEM146:one("neck",{VIT:40,WIS:19}),
 ITEM147:one("bracelet",{VIT:35,WIS:24}),ITEM148:ring({INT:40,WIS:19}),ITEM149:ring({INT:19,WIS:40}),
 ITEM192:one("belt",{VIT:63}),ITEM193:one("feet",{VIT:63}),ITEM194:ring({STR:50,VIT:51}),
 ITEM195:one("body",{VIT:137}),ITEM196:one("wrists",{VIT:158}),
 ITEM197:{slots:["left","right"],stats:{STR:116},twoHanded:true},
 ITEM199:one("neck",{STR:126,VIT:126}),ITEM200:{slots:["left","right"],stats:{VIT:218}},
 ITEM201:{slots:["left","right"],stats:{INT:444},twoHanded:true},
 ITEM203:one("body",{DEX:73,INT:73}),ITEM209:one("head",{VIT:68}),
 ITEM210:ring({INT:68}),ITEM211:one("feet",{STR:54,DEX:54}),
 ITEM212:{slots:["left","right"],stats:{STR:62,DEX:62},twoHanded:true}
};
export const initialEquipment:Record<SomniaSlot,string|null>=Object.fromEntries(slots.map((s,i)=>[s,"ITEM"+(137+i)])) as Record<SomniaSlot,string>;
export type SomniaRift={template:string;biome?:BiomeRun;ratio:1|2|3|4;defeated:boolean;collected:boolean;encounter:number};
export type SomniaState={
 schema:"SOMNIA_FORWARD_V1";equipment:Record<SomniaSlot,string|null>;
 rifts:Record<string,SomniaRift>;activeRift:string|null;nextEncounter:number;nextBiome?:number;completedBiomes?:string[];
 parallelRemainderMs:number;hpFactor:number;barrier:{max:number;current:number}|null;barrierRemainderMs:number;
};
const finite=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x);
const safeId=(x:unknown):x is string=>typeof x==="string"&&/^rift_[A-Za-z0-9_]{1,48}$/.test(x);
export function gearTotals(e:SomniaState["equipment"]):Record<string,number>{
 const out:Record<string,number>={STR:0,DEX:0,VIT:0,INT:0,WIS:0,LUK:0};
 for(const [slot,id] of Object.entries(e)){
  if(id===null)continue;const g=gear[id];if(!Object.hasOwn(gear,id)||!g.slots.includes(slot as SomniaSlot))throw Error("SOMNIA_EQUIP_SLOT");
  if(g.twoHanded){if(e.left!==id||e.right!==id)throw Error("SOMNIA_EQUIP_TWO_HANDED");if(slot==="right")continue;}
  for(const [k,v] of Object.entries(g.stats))out[k]+=v!;
 }
 return out;
}
export function checkSomniaEquipment(e:SomniaState["equipment"],inventory:Record<string,number>){
 if(!e||Object.keys(e).length!==slots.length||slots.some(k=>!Object.hasOwn(e,k)))throw Error("SOMNIA_EQUIP_SHAPE");
 gearTotals(e);const counts:Record<string,number>={};
 for(const id of Object.values(e))if(id!==null)counts[id]=(counts[id]??0)+1;
 for(const [id,n] of Object.entries(counts))if((inventory[id]??0)<(gear[id].twoHanded?1:n))throw Error("SOMNIA_EQUIP_NOT_OWNED:"+id);
}
export function initialSomniaState(p:LabPack,s:LabSession):SomniaState{
 if(!isSomnia(p)||s.player.resources.rift_cores!==0)throw Error("SOMNIA_INITIAL_STATE_UNATTESTED");
 const {VIT,level}=s.player.stats;
 if(!finite(VIT)||!finite(level)||VIT<=0||level<1)throw Error("SOMNIA_STATS_REQUIRED");
 const result:SomniaState={schema:"SOMNIA_FORWARD_V1",equipment:{...initialEquipment},rifts:{},activeRift:null,
  nextEncounter:0,parallelRemainderMs:42965.037,barrier:null,barrierRemainderMs:16381.769,hpFactor:p.resources.hp.max/(10*VIT+5*(level-1))};
 checkSomniaEquipment(result.equipment,s.player.inventory);
 return result;
}
export function validateSomniaState(p:LabPack,s:LabSession){
 const state=s.player.somnia;if(state===undefined)return;
 if(!isSomnia(p)||state.schema!=="SOMNIA_FORWARD_V1"||!state.rifts||typeof state.rifts!=="object"||Array.isArray(state.rifts)||
  Object.keys(state.rifts).length>3||Object.keys(state.rifts).length!==s.player.resources.rift_cores||
  (state.completedBiomes!==undefined&&(!Array.isArray(state.completedBiomes)||state.completedBiomes.length>1024||new Set(state.completedBiomes).size!==state.completedBiomes.length||state.completedBiomes.some(x=>typeof x!=="string"||!/^([A-Za-z][A-Za-z0-9_.-]{0,63})$/.test(x))))||
  (state.nextBiome!==undefined&&(!Number.isSafeInteger(state.nextBiome)||state.nextBiome<0||state.nextBiome>1e9))||
  !Number.isSafeInteger(state.nextEncounter)||state.nextEncounter<0||state.nextEncounter>1e9||
  !finite(state.parallelRemainderMs)||state.parallelRemainderMs<0||state.parallelRemainderMs>=60000||
  !finite(state.hpFactor)||state.hpFactor<1||state.hpFactor>10||
  !finite(state.barrierRemainderMs)||state.barrierRemainderMs<0||state.barrierRemainderMs>=30000||
  (state.barrier!==null&&(!state.barrier||!finite(state.barrier.max)||state.barrier.max<=0||
   !finite(state.barrier.current)||state.barrier.current<=0||state.barrier.current>state.barrier.max))||
  !["STR","DEX","VIT","INT","WIS","LUK","level"].every(k=>finite(s.player.stats[k])&&s.player.stats[k]>=0)||
  (state.activeRift!==null&&(!safeId(state.activeRift)||!Object.hasOwn(state.rifts,state.activeRift))))throw Error("SOMNIA_STATE_INVALID");
 checkSomniaEquipment(state.equipment,s.player.inventory);
 for(const [id,r] of Object.entries(state.rifts))if(!safeId(id)||!(r.template==="grove"||r.template==="goliath"||(/^([A-Za-z][A-Za-z0-9_.-]{0,63})$/.test(r.template)&&!!r.biome))||![1,2,3,4].includes(r.ratio)||
  !Number.isSafeInteger(r.encounter)||r.encounter<0||r.encounter>state.nextEncounter||typeof r.defeated!=="boolean"||typeof r.collected!=="boolean"||(r.collected&&!r.defeated)||(r.template==="grove"&&(r.defeated||r.collected)))throw Error("SOMNIA_RIFT_STATE");
 for(const r of Object.values(state.rifts)){
  if(r.biome){if(r.template==="grove"||r.template==="goliath"||r.defeated||r.collected||r.encounter!==0)throw Error("SOMNIA_BIOME_STATE");validateBiomeRun(r.biome);}
 }
}
export function somniaLimits(p:LabPack,s:LabSession){
 const st=s.player.somnia;if(!st||!isSomnia(p))return {hp:p.resources.hp?.max??0,mp:p.resources.mp?.max??0};
 const q=s.player.stats,has=(id:string)=>Object.values(st.equipment).includes(id);
 return {hp:(10*q.VIT+5*(q.level-1))*st.hpFactor,mp:(10*q.INT+5*(q.level-1))*(1.05+(has("ITEM140") ? .25 : 0))};
}
export function somniaRegenPerSecond(p:LabPack,s:LabSession){
 const m=somniaLimits(p,s).mp;
 return (m*(.01+s.player.stats.WIS/1000)*1.1+6.25)/60;
}
export function effectiveSomniaPack(p:LabPack,s:LabSession):LabPack{
 if(!isSomnia(p)||!s.player.somnia)return p;
 const {hp,mp}=somniaLimits(p,s);
 return {...p,resources:{...p.resources,hp:{...p.resources.hp,max:hp},mp:{...p.resources.mp,max:mp}},
  continuousRules:{...p.continuousRules,passiveMana:{resourceRatesPerHour:{mp:somniaRegenPerSecond(p,s)*3600}}}};
}
export function originalLoadout(s:LabSession){
 return !s.player.somnia||slots.every(k=>s.player.somnia!.equipment[k]===initialEquipment[k]);
}
