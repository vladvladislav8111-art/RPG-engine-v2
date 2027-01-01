import {volleyValues,runRule} from "./rulebook.ts";
import {generateBiome,resolvedBiomes,biomeProfile,biomeSeed,createBiomeRun,biomeView,biomeMove,biomeTarget,biomeKill,biomeClaim,biomeHarvest,biomeOpenCache,biomeCompleted} from "./biome_catalog.ts";
/** Source-backed forward actions for the Somnia campaign, never mutate inputs.
 * No inferred historical stock, arbitrary hit probabilities or generated items. */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
import {elapsedLabMs} from "./game_clock.ts";
import {isSomnia,initialSomniaState,gearTotals,checkSomniaEquipment,somniaLimits,somniaRegenPerSecond,slots,equipmentCatalog,gearModifiers,type SomniaSlot,type SomniaState} from "./somnia_state.ts";
export type SomniaOperation=
 {kind:"allocateLuck";points:number}|{kind:"restoreImportedPickaxes"}|
 {kind:"openRift";id:string;template:string;ratio:number;procedural?:{family:string;level:number}}|
 {kind:"enterRift"|"exitRift"|"closeRift"|"collect";id:string}|
 {kind:"volley";charge:number;streams:1|2|3;target:"practice"|"goliath"|"biome";targetId?:string;clearLineConfirmed?:true;distanceMeters?:number;approach?:number[]}|
 {kind:"biomeMove";to:number;clearRouteConfirmed:true}|{kind:"biomeClaim";targetId:string}|{kind:"biomeHarvest";nodeId:string;count:number;toolId?:string}|{kind:"biomeCache"}|{kind:"biomeSurvey"}|
 {kind:"practiceSkill";skillId:string;count:number;charge:number}|
 {kind:"craft";recipe:"training_set_25"|"training_set_8";count:number}|
 {kind:"equip";equipment:Record<SomniaSlot,string|null>}|
 {kind:"meditate"|"wait";seconds:number}|{kind:"rest";seconds:number;safeConfirmed:true}|
 {kind:"hands";hands:1|2|3;cycles:number;complex:boolean}|{kind:"clean";minutes:number}|{kind:"heal";count:number}|
 {kind:"barrier";mode:"activate"|"deactivate";formationSeconds?:number}|{kind:"barrierImpact";damage:number;directMagic:boolean;reflect:boolean;confirmedHit:true};
export type SomniaPlanEvent={kind:string;time:string;somniaPlan?:SomniaOperation[];effects?:unknown;engineActions?:unknown;linos?:unknown;playerSystem?:unknown;playerLocationId?:string};
type Receipt={kind:string;externalSeconds:number;internalSeconds:number;mpSpent:number;detail:Record<string,unknown>};
const num=(n:unknown,lo:number,hi:number)=>typeof n==="number"&&Number.isFinite(n)&&n>=lo&&n<=hi;
const whole=(n:unknown,lo:number,hi:number)=>num(n,lo,hi)&&Number.isSafeInteger(n);
const require=(ok:unknown,reason:string)=>{if(!ok)throw Error("SOMNIA_"+reason);};
const threshold=(l:number)=>50+10*(l-1)+5*(l-1)**2;
const bounded=(n:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,n));
export function somniaSkillGain(player:LabSession["player"],id:string,amount:number,pack?:LabPack){
 const next=(level:number)=>{
  const book=pack?.rulebook,key=book?.["somnia.progression."+id]?"somnia.progression."+id:"somnia.skill_progression";
  const value=book?.[key]?runRule(book,key,{level}).outputs.threshold:threshold(level);
  require(num(value,1,1e9),"SKILL_THRESHOLD");return value;
 };
 const r=Object.hasOwn(player.resources,id+"_level")?player.resources:player.stats;
 let lv=r[id+"_level"],xp=r[id+"_xp"];
 require(whole(lv,1,100)&&num(xp,0,1e9)&&num(amount,0,1e9),"SKILL_STATE:"+id);
 xp+=amount;
 while(lv<100&&xp>=next(lv)){xp-=next(lv);lv++;}
 r[id+"_level"]=lv;r[id+"_xp"]=lv===100?0:xp;
 if(r===player.stats)r[id+"_threshold"]=next(lv);
}
function charGain(p:LabSession["player"],amount:number,pack:LabPack){
 const cap=pack.somniaConfig?.characterCap??40;
 const st=p.stats;let lv=st.level,xp=st.xp;
 require(whole(lv,21,cap)&&num(xp,0,1e9)&&num(st.free_stats,0,1e9),"CHARACTER_STATE");
 xp+=amount;
 const progression=(level:number)=>{
  const result=pack.rulebook?.["somnia.character_progression"]?runRule(pack.rulebook,"somnia.character_progression",{level}).outputs:{threshold:100+25*(level-1)+5*(level-1)**2,points:5};
  require(num(result.threshold,1,1e9)&&whole(result.points,0,10000),"CHARACTER_PROGRESSION");return result;
 };
 const next=(level:number)=>progression(level).threshold;
 while(lv<cap&&xp>=next(lv)){xp-=next(lv);lv++;st.free_stats+=progression(lv-1).points;}
 st.level=lv;st.xp_threshold=next(lv);st.xp=Math.min(next(lv),xp);
 // Gate040 already confirmed; no hidden unlock or duplicate XP.
}
function rng(seed:number){let x=seed>>>0;return ()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return 1+Math.floor(x/4294967296*10000);};}
function seedFor(id:string,n:number){let h=2166136261;for(const c of id+"|"+n)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;return h;}
/** Independent registered boss slots. No real Dungeon stone; B1 is exactly one book.
 * Physical loot keys track forward receipts only, never re-award historical stock. */
export function somniaGoliathLoot(sessionId:string,encounter:number){
 const roll=rng(seedFor(sessionId,encounter)),drops:Record<string,number>={ITEM192:1,ITEM193:1,ITEM194:1,ITEM195:1},rolls:Record<string,number>={};
 for(const [k,chance,item] of [["S1",1225,"ITEM196"],["S2",735,"ITEM197"],["S3",88,"ITEM199"],["S8",100,"ITEM200"],["S9",10,"ITEM201"],
  ["P1",5500,"somnia.material.goliath_fang"],["P2",3300,"somnia.material.goliath_skin"],["P3",1375,"somnia.material.goliath_hair"]] as const){
  const n=roll();rolls[k]=n;if(n<=chance)drops[item]=1;
 }
 const b=roll();rolls.B1=b;
 drops[b<=2500?"ITEM198":b<=5000?"ITEM204":b<=7000?"ITEM205":b<=8500?"ITEM206":b<=9500?"ITEM207":"ITEM208"]=1;
 return {drops,rolls,magicStones:0};
}
export function resolveSomniaPlan(pack:LabPack,session:LabSession,event:SomniaPlanEvent){
 const plan=event.somniaPlan;
 require(isSomnia(pack)&&session.projectId===pack.projectId&&event.kind==="player_turn"&&Array.isArray(plan)&&plan.length>=1&&plan.length<=32&&
  event.effects===undefined&&event.engineActions===undefined&&event.linos===undefined&&event.playerSystem===undefined,"PLAN_CONFLICT");
 const elapsed=elapsedLabMs(session.gameClock,event.time);
 require(elapsed!==null&&num(elapsed,0,7*86400000),"CLOCK");
 const copy=structuredClone(session),p=copy.player;
 const st:SomniaState=p.somnia??initialSomniaState(pack,session);p.somnia=st;
 const receipt:Receipt[]=[];let used=0,spent=0;
 const gear=equipmentCatalog(pack);
 const ratio=()=>st.activeRift?st.rifts[st.activeRift].ratio:1;
 const has=(id:string)=>Object.values(st.equipment).includes(id);
 const cap=()=>somniaLimits(pack,copy);
 const pay=(mp:number)=>{require(num(mp,0,1e9)&&p.resources.mp+1e-8>=mp,"MP_INSUFFICIENT");p.resources.mp=Math.max(0,p.resources.mp-mp);spent+=mp;};
 /** Upkeep is charged per external second, regen per physical second. */
 const advance=(physicalSeconds:number,externalSeconds=physicalSeconds/ratio(),meditate=false)=>{
  require(num(physicalSeconds,0,7*86400*(pack.somniaConfig?.maxRiftRatio??4))&&num(externalSeconds,0,7*86400),"DURATION");
  used+=externalSeconds*1000;require(used<=(elapsed!)+.500001,"TIME_INSUFFICIENT");
  for(const r of Object.values(st.rifts))if(r.biome)r.biome.elapsedMs+=Math.round(externalSeconds*r.ratio*1000);
  let upkeep=Object.values(st.rifts).reduce((n,r)=>n+(r.ratio-1)*.5/60,0)*externalSeconds;
  if(st.barrier){
   upkeep+=(has("ITEM145")?11.25:15)*physicalSeconds;
   const recovered=Math.min(st.barrier.max-st.barrier.current,st.barrier.max*.10*physicalSeconds);
   upkeep+=20*recovered/st.barrier.max;
   st.barrier.current+=recovered;
   st.barrierRemainderMs+=externalSeconds*1000;
   const n=Math.floor(st.barrierRemainderMs/30000);st.barrierRemainderMs-=n*30000;
   somniaSkillGain(p,"SK047",n*6.5,pack);
   const l=p.stats.SK047_level;
   st.barrier.max=(2*p.stats.INT+p.stats.VIT)*(1+.05*(l-1)+.001*(l-1)**2);
  }
  const base=somniaRegenPerSecond(pack,copy);
  const regen=(base+(meditate?(base-6.25/60)*.05*p.resources.SK011_level*(has("ITEM141")?1.5:1):0))*physicalSeconds;
  require(p.resources.mp+regen+1e-8>=upkeep,"RIFT_UPKEEP_REQUIRES_RESOLUTION");
  p.resources.mp=bounded(p.resources.mp+regen-upkeep,0,cap().mp);spent+=upkeep;
 };
 const getRift=(id:string)=>{require(typeof id==="string"&&Object.hasOwn(st.rifts,id),"RIFT_UNKNOWN");return st.rifts[id];};
 const currentBiome=()=>{require(st.activeRift!==null,"BIOME_NOT_INSIDE");const r=getRift(st.activeRift!);require(r.biome!==undefined,"BIOME_NOT_ACTIVE");return r.biome!;};
 const gain=(id:string,x:number)=>somniaSkillGain(p,id,x,pack);
 const add=(id:string,n:number)=>{const v=(p.inventory[id]??0)+n;require(whole(v,0,1e12),"INVENTORY:"+id);p.inventory[id]=v;};
 for(const op of plan!){
  require(op&&typeof op==="object"&&!Array.isArray(op),"ACTION");
  let detail:Record<string,unknown>={},start=used,beforeSpent=spent,physical=0;
  switch(op.kind){
   // E400-R1 / source14: two already-owned ITEM118 pickaxes omitted by the partial checkpoint import.
   // Explicit, one-use scoped reconciliation; no implicit grant to another save.
   case "restoreImportedPickaxes":{
    require(session.projectId==="somnia_orario_current"&&session.sessionId==="somnia_main"&&session.gameClock==="D12 14:18:19.382"&&st.activeRift==="rift_A004_001"&&st.rifts[st.activeRift]?.biome?.dead.length===0&&!Object.hasOwn(p.inventory,"ITEM118"),"IMPORT_RECONCILIATION_SCOPE");
    add("ITEM118",2);detail={item:"ITEM118",quantity:2,source:"E400-R1/source14",reconciliation:true};break;
   }
   case "allocateLuck":{require(whole(op.points,1,100000)&&whole(p.stats.free_stats,op.points,1e9)&&num(p.stats.LUK,0,1e9-op.points),"STAT_POINTS");const before=p.stats.LUK;p.stats.LUK+=op.points;p.stats.free_stats-=op.points;detail={stat:"LUK",before,after:p.stats.LUK,points:op.points,free:p.stats.free_stats};break;}
   case "openRift":{
    const seq=(st.nextBiome??0)+1;
    const profileSeed=biomeSeed(pack.projectId+"|"+session.sessionId,seq,op.template);
    require(!op.procedural||(!["grove","goliath"].includes(op.template)&&/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(op.template)),"BIOME_PROCEDURAL_ID");
    const profile=op.procedural?generateBiome(resolvedBiomes(pack.worldId,pack.biomeCatalog,pack.biomeVariants),pack.biomeFamilies??{},op.procedural.family,op.procedural.level,profileSeed):
     biomeProfile(pack.worldId,pack.biomeCatalog,op.template,pack.biomeVariants);
    require(!st.activeRift&&typeof op.id==="string"&&/^rift_[A-Za-z0-9_]{1,48}$/.test(op.id)&&!Object.hasOwn(st.rifts,op.id)&&
     (["grove","goliath"].includes(op.template)||!!profile)&&whole(op.ratio,1,pack.somniaConfig?.maxRiftRatio??4),"RIFT_OPEN_INVALID");
    const l=p.stats.SK007_level;
    require(whole(l,25,100)&&Object.keys(st.rifts).length<(pack.somniaConfig?.maxRiftCores??3)&&p.resources.rift_cores<(pack.somniaConfig?.maxRiftCores??3),"RIFT_CORE_LIMIT");
    // 05: E925 ordinary 10 MP; E970 387 at Lv42, 4:1, 65-level copy.
    const mp=op.template==="grove"?(op.ratio===1?10:Math.ceil(10*Math.max(.5,1-.005*(l-1)))*op.ratio):
     Math.ceil(Math.ceil(150*Math.max(.5,1-.005*(l-1)))*op.ratio*.8055);
    const biomeMp=profile?Math.ceil(profile.baseMana*Math.max(.5,1-.005*(l-1)))*op.ratio:mp;
    if(profile){require(l>=profile.minSkill,"BIOME_SKILL_GATE");require((profile.requires??[]).every(k=>(st.completedBiomes??["a001","a002","a003"]).includes(k)),"BIOME_PREREQUISITES");}
    pay(biomeMp);physical=10/(1+.05*(l-1));advance(physical,physical);
    const encounter=op.template==="goliath"?++st.nextEncounter:0;
    st.rifts[op.id]={template:op.template,ratio:op.ratio,defeated:false,collected:false,encounter};
    if(profile){st.nextBiome=seq;st.rifts[op.id].biome=createBiomeRun(profile,profileSeed);}
    p.resources.rift_cores++;gain("SK007",6.5);detail={id:op.id,ratio:op.ratio,encounter,...(profile?{biome:profile.name}: {})};break;
   }
   case "enterRift":{
    getRift(op.id);require(!st.activeRift,"RIFT_ALREADY_INSIDE");physical=10;advance(10,10);st.activeRift=op.id;const biome=getRift(op.id).biome;detail={id:op.id,...(biome?{view:biomeView(biome)}:{})};break;
   }
   case "exitRift":{
    getRift(op.id);require(st.activeRift===op.id,"RIFT_NOT_INSIDE");physical=10;advance(10,10);st.activeRift=null;detail={id:op.id};break;
   }
   case "closeRift":{
    const r=getRift(op.id);require(st.activeRift!==op.id,"RIFT_EXIT_FIRST");physical=5;advance(5,5);
    const completed=!!r.biome&&biomeCompleted(r.biome);
    const firstCompletion=completed&&!(st.completedBiomes??["a001","a002","a003"]).includes(r.template);
    if(firstCompletion)st.completedBiomes=[...(st.completedBiomes??["a001","a002","a003"]),r.template];
    delete st.rifts[op.id];p.resources.rift_cores--;detail={id:op.id,uncollectedLootLost:r.defeated&&!r.collected,...(r.biome?{completed,firstCompletion}: {})};break;
   }
   case "volley":{
    const l=p.resources.SK021_level,pl=p.resources.SK014_level;
    require(whole(l,1,100)&&whole(pl,1,100)&&whole(op.streams,1,3)&&["practice","goliath","biome"].includes(op.target),"VOLLEY_INVALID");
    const tier=l>=100?4:l>=75?3:l>=50?2:l>=25?1:0;
    const maxStreams=pl>=25?3:pl>=10?2:1;
    require(whole(op.charge,1,1000),"VOLLEY_CAP");
    const modifiers=gearModifiers(st.equipment,pack);
    const computed=volleyValues(pack.rulebook,{level:l,INT:p.stats.INT,WIS:p.stats.WIS,charge:op.charge,
     costMultiplier:.8055,chargeBonus:(has("ITEM144")?2:0)+modifiers.chargeBonus,castMultiplier:(has("ITEM148")?1.25:1)*modifiers.castMultiplier,
     damageMultiplier:(has("ITEM137")?1.3:has("ITEM201")?2:1)*modifiers.damageMultiplier});
    const {count:n,maxCharge:maxQ,mana:per,seconds:main,distance,damage:raw}=computed.values;
    require(whole(op.charge,1,maxQ)&&op.streams<=maxStreams,"VOLLEY_CAP");
    const bonus=pl>=100 ? .30:pl>=75 ? .25+(pl-75)*.05/25:pl>=50 ? .20+(pl-50)*.05/25:pl>=25 ? .15+(pl-25)*.05/25:.10+(pl-1)*.05/24;
    const efficiency=Math.min(1,.20+.008*(pl-1)+(has("ITEM139") ? .15 : 0)+modifiers.parallelEfficiency+((op.target==="goliath"||op.target==="biome")?bonus:0));
    // E970: all completed casts held until simultaneous release.
    physical=op.streams===1?main:main/efficiency;
    const formationSeconds=physical;
    let approachMeters=0;
    if(op.approach!==undefined){
     require(op.target==="biome"&&op.clearLineConfirmed===true&&Array.isArray(op.approach)&&op.approach.length>=1&&op.approach.length<=11,"BIOME_APPROACH_INVALID");
     const b=currentBiome();for(const to of op.approach){require(whole(to,0,11),"BIOME_ROUTE_CONFIRMATION");approachMeters+=biomeMove(b,to);}
     physical=Math.max(formationSeconds,approachMeters/5);
    }
    pay(per*op.streams);advance(physical);
    let impact=0;
    if(op.target==="goliath"){
     require(op.clearLineConfirmed===true&&num(op.distanceMeters,0,distance)&&st.activeRift!==null,"COMBAT_REQUIRES_CONFIRMED_LINE");
     const r=getRift(st.activeRift!);require(r.template==="goliath"&&!r.defeated,"COMBAT_TARGET_UNAVAILABLE");
     const xs=[1,25,50,75,100],ys=[.25,.35,.45,.60,.75];
     const pierce=tier===4?ys[4]:ys[tier]+(ys[tier+1]-ys[tier])*(l-xs[tier])/(xs[tier+1]-xs[tier]);
     impact=Math.max(0,raw-420*(1-pierce));
     // This registered clear-line burst only resolves a guaranteed one-burst kill.
     // Other exchanges need a separately adjudicated encounter, never invent a counterattack.
     require(impact*n*op.streams>=240000,"COMBAT_REQUIRES_ADJUDICATION");
     advance(1);physical+=1;r.defeated=true;
     const oldXp=p.stats.xp,oldLv=p.stats.level;
     charGain(p,5905,pack);
     detail={target:"goliath",rawPerArrow:raw,damagePerHit:impact,hitCount:Math.ceil(240000/impact),unusedArrows:n*op.streams-Math.ceil(240000/impact),
      hpRemoved:240000,xpNominal:5905,xpBefore:oldXp,xpAfter:p.stats.xp,levelBefore:oldLv,levelAfter:p.stats.level,lootPending:true};
    }
    if(op.target==="biome"){
     require(op.clearLineConfirmed===true&&num(op.distanceMeters,0,distance)&&typeof op.targetId==="string","COMBAT_REQUIRES_CONFIRMED_LINE");
     const b=currentBiome(),target=biomeTarget(b,op.targetId!);
     const xs=[1,25,50,75,100],ys=[.25,.35,.45,.60,.75];
     const pierce=tier===4?ys[4]:ys[tier]+(ys[tier+1]-ys[tier])*(l-xs[tier])/(xs[tier+1]-xs[tier]);
     impact=Math.max(0,raw-target.res*(1-pierce));
     require(impact*n*op.streams>=target.hp,"COMBAT_REQUIRES_ADJUDICATION");
     advance(1);physical+=1;biomeKill(b,op.targetId!);charGain(p,target.xp,pack);
     detail={target:op.targetId,damagePerHit:impact,hitCount:Math.ceil(target.hp/impact),unusedArrows:n*op.streams-Math.ceil(target.hp/impact),hpRemoved:target.hp,xpNominal:target.xp,lootPending:true};
    }
    const gainXp=op.streams===1?6.5:13;gain("SK021",gainXp*op.streams);
    if(op.streams>1){st.parallelRemainderMs+=1000*(main/efficiency);const minutes=Math.floor(st.parallelRemainderMs/60000);
     st.parallelRemainderMs-=minutes*60000;gain("SK014",5*minutes);}
    detail={...detail,...(pack.rulebook?.["somnia.volley"]?{ruleRevision:computed.revision}:{}),streams:op.streams,arrows:n*op.streams,charge:op.charge,costPerVolley:per,formationSeconds,...(op.approach?{approachMeters,approachSeconds:approachMeters/5,heldSeconds:Math.max(0,approachMeters/5-formationSeconds)}:{})};break;
   }
   case "collect":{
    const r=getRift(op.id);require(st.activeRift===op.id&&r.template==="goliath"&&r.defeated&&!r.collected,"LOOT_NOT_AVAILABLE");
    physical=5;advance(physical);require(p.stats.LUK===10,"LOOT_LUCK_CALIBRATION_REQUIRED");const loot=somniaGoliathLoot(session.sessionId,r.encounter);
    for(const [id,n] of Object.entries(loot.drops))add(id,n);r.collected=true;detail=loot;break;
   }
   case "biomeSurvey":{const b=currentBiome();physical=5;advance(physical);detail={view:biomeView(b)};break;}
   case "biomeMove":{const b=currentBiome();require(op.clearRouteConfirmed===true&&whole(op.to,0,11),"BIOME_ROUTE_CONFIRMATION");const meters=biomeMove(b,op.to);physical=meters/5;advance(physical);detail={meters,view:biomeView(b)};break;}
   case "biomeClaim":{const b=currentBiome();const loot=biomeClaim(b,op.targetId);physical=5;advance(physical);add(loot.item,loot.quantity);detail=loot;break;}
   case "biomeCache":{const b=currentBiome();const loot=biomeOpenCache(b);physical=10;advance(physical);add(loot.item,loot.quantity);detail=loot;break;}
   case "biomeHarvest":{
    const b=currentBiome();const tools:Record<string,{power:number;speed:number}>={ITEM102:{power:35,speed:1.25},ITEM118:{power:50,speed:1.70*1.26}};
    const tool=op.toolId&&Object.hasOwn(tools,op.toolId)&&(p.inventory[op.toolId]??0)>0?tools[op.toolId]:null;
    require(op.toolId===undefined||!!tool,"BIOME_TOOL_NOT_OWNED");
    const harvest=biomeHarvest(b,op.nodeId,op.count,tool?.power??0);
    // Actual portable equipment and finite physical stock, never automatic mass mining.
    physical=harvest.seconds/((tool?.speed??1)*(op.toolId==="ITEM118"&&harvest.item.endsWith("_ore")?1.2:1));advance(physical);add(harvest.item,harvest.quantity);detail={...harvest,physicalSeconds:physical};break;
   }
   case "practiceSkill":{
    require(typeof op.skillId==="string"&&/^SK[0-9]{3,6}$/.test(op.skillId)&&whole(op.count,1,300)&&whole(op.charge,1,1000),"PRACTICE_SKILL");
    const id="somnia.skill."+op.skillId,book=pack.rulebook;
    require(book&&Object.hasOwn(book,id),"SKILL_RULE_UNKNOWN");
    const ledger=Object.hasOwn(p.resources,op.skillId+"_level")?p.resources:p.stats;
    let gained=0;physical=0;
    for(let i=0;i<op.count;i++){
     const level=ledger[op.skillId+"_level"];
     require(whole(level,1,100),"SKILL_STATE");
     const result=runRule(book!,id,{level,INT:p.stats.INT,WIS:p.stats.WIS,STR:p.stats.STR,DEX:p.stats.DEX,VIT:p.stats.VIT,LUK:p.stats.LUK,charge:op.charge});
     const {mana,seconds,xp,chargeCap}=result.outputs;
     require(num(mana,0,1e9)&&num(seconds,.001,86400)&&num(xp,0,1e9)&&whole(chargeCap,1,1000)&&op.charge<=chargeCap,"PRACTICE_OUTPUT");
     pay(mana);advance(seconds);physical+=seconds;gain(op.skillId,xp);gained+=xp;
    }
    detail={skillId:op.skillId,ruleRevision:book![id].revision,count:op.count,xpNominal:gained};break;
   }
   case "craft":{
    require(["training_set_25","training_set_8"].includes(op.recipe)&&whole(op.count,1,20)&&whole(p.stats.SK039_level,1,100),"CRAFT_RECIPE");
    const n=op.recipe==="training_set_25"?25:8,wood=op.recipe==="training_set_25"?48:12;
    require((p.inventory["RES-017"]??0)>=wood*op.count,"CRAFT_MATERIAL_INSUFFICIENT");
    // E981/E982 approved aggregate recipes; a set is one ledger unit, not an ITEM-id collision.
    add("RES-017",-wood*op.count);physical=n*5*op.count;
    let qualityMin=Infinity,qualityMax=0;
    for(let i=0;i<n*op.count;i++){
     const quality=100+p.stats.SK039_level;
     qualityMin=Math.min(qualityMin,quality);qualityMax=Math.max(qualityMax,quality);
     pay(2);advance(5);gain("SK039",6.5);
    }
    add("somnia.craft."+op.recipe,op.count);detail={recipe:op.recipe,sets:op.count,items:n*op.count,wood:wood*op.count,qualityMin,qualityMax};break;
   }
   case "equip":{
    require(!st.activeRift&&!st.barrier,"EQUIP_OUTSIDE_RIFT_AND_BARRIER_OFF_REQUIRED");
    checkSomniaEquipment(op.equipment,p.inventory,gear);
    const previous=gearTotals(st.equipment,gear),next=gearTotals(op.equipment,gear);
    // E987: regenerate before each five-second slot transition. Treat a two-hand pair atomically.
    const changed=slots.filter(k=>st.equipment[k]!==op.equipment[k]);
    physical=5*changed.length;
    const swap=(keys:SomniaSlot[])=>{
     advance(5*keys.length,5*keys.length);
     const old=gearTotals(st.equipment,gear);
     for(const key of keys)st.equipment[key]=op.equipment[key];
     const now=gearTotals(st.equipment,gear);
     for(const k of Object.keys(old))p.stats[k]+=now[k]-old[k];
     const caps=cap();p.resources.hp=Math.min(p.resources.hp,caps.hp);p.resources.mp=Math.min(p.resources.mp,caps.mp);
    };
    const pair=([st.equipment.left,st.equipment.right,op.equipment.left,op.equipment.right].some(id=>id&&gear[id]?.twoHanded));
    for(const slot of changed.filter(k=>k!=="left"&&k!=="right"&&k!=="ring1"&&k!=="ring2"))swap([slot]);
    const rings=changed.filter(k=>k==="ring1"||k==="ring2");if(rings.length)swap(rings);
    const hands=changed.filter(k=>k==="left"||k==="right");
    if(pair&&hands.length)swap(hands);else for(const hand of hands)swap([hand]);
    require(Object.keys(previous).every(k=>Number.isFinite(next[k])),"EQUIP_STATS");
    const maxima=cap();
    detail={changedSlots:changed,hpMax:maxima.hp,mpMax:maxima.mp};break;
   }
   case "barrier":{
    require(["activate","deactivate"].includes(op.mode),"BARRIER_MODE");
    if(op.mode==="activate"){
     require(!st.barrier&&has("ITEM138")&&whole(p.stats.SK047_level,1,100)&&num(op.formationSeconds,.001,60),"BARRIER_ACTIVATION");
     pay(13);physical=op.formationSeconds!;advance(physical);gain("SK047",6.5);
     const l=p.stats.SK047_level,k=1+.05*(l-1)+.001*(l-1)**2;
     const max=(2*p.stats.INT+p.stats.VIT)*k;
     // Source fixes the casting price; GM confirms the unspecified formation duration.
     st.barrier={max,current:max};detail={max,current:max};
    }else{
     require(st.barrier!==null,"BARRIER_NOT_ACTIVE");st.barrier=null;detail={deactivated:true};
    }
    break;
   }
   case "barrierImpact":{
    require(st.barrier&&op.confirmedHit===true&&num(op.damage,0.000001,1e9)&&typeof op.directMagic==="boolean"&&typeof op.reflect==="boolean","BARRIER_IMPACT");
    const l=p.stats.SK047_level,levels=[1,25,50,75,100],values=[2,1.75,1.5,1.4,1.25];
    const i=l>=100?4:l>=75?3:l>=50?2:l>=25?1:0;
    const mult=i===4?values[4]:values[i]+(values[i+1]-values[i])*(l-levels[i])/(levels[i+1]-levels[i]);
    const reflect=op.reflect&&op.directMagic&&st.barrier!.current>=op.damage*mult;
    const cost=reflect?op.damage*mult:op.damage;
    require(st.barrier!.current>=cost,"BARRIER_DAMAGE_SPILLOVER_REQUIRES_ADJUDICATION");
    st.barrier!.current-=cost;
    detail={absorbed:op.damage,reflected:reflect?op.damage:0,remaining:st.barrier!.current};
    if(st.barrier!.current===0)st.barrier=null;
    break;
   }
   case "hands":case "clean":{
    const h=op.kind==="clean"?2:op.hands,cycles=op.kind==="clean"?op.minutes*6:op.cycles;
    require(whole(h,1,3)&&whole(cycles,1,300)&&p.resources.SK020_level>=(h===3?50:h===2?25:1),"HANDS_LIMIT");
    if(op.kind==="clean")require(whole(op.minutes,1,50),"CLEAN_MINUTES");
    else require(typeof op.complex==="boolean","HANDS_COMPLEX");
    physical=cycles*10;
    for(let i=0;i<cycles;i++){pay(21*h);advance(10);gain("SK020",h*(op.kind==="hands"&&op.complex?13:6.5));}
    if(h>1){st.parallelRemainderMs+=physical*1000;const m=Math.floor(st.parallelRemainderMs/60000);
     st.parallelRemainderMs-=m*60000;gain("SK014",5*m);}
    if(op.kind==="clean")gain("SK043",5*op.minutes);
    detail={hands:h,cycles};break;
   }
   case "heal":{
    require(whole(op.count,1,200),"HEAL_COUNT");physical=op.count*3;
    for(let i=0;i<op.count;i++){pay(17);advance(3);p.resources.hp=Math.min(cap().hp,p.resources.hp+Math.floor(.5*(p.stats.INT+p.stats.WIS)*(1+.02*(p.resources.SK055_level-1))));gain("SK055",6.5);}
    detail={count:op.count};break;
   }
   case "meditate":case "wait":case "rest":{
    require(whole(op.seconds,1,86400),"WAIT_DURATION");physical=op.seconds;
    if(op.kind==="meditate"){
     require(op.seconds%60===0,"MEDITATION_FULL_MINUTES");
     for(let i=0;i<op.seconds/60;i++){advance(60,60/ratio(),true);gain("SK011",6.5);}
    }else if(op.kind==="rest"){
     require(op.seconds%60===0&&st.activeRift===null&&op.safeConfirmed===true,"REST_SAFE_MINUTES");
     for(let i=0;i<op.seconds/60;i++){advance(60);p.resources.hp=Math.min(cap().hp,p.resources.hp+p.stats.VIT/10);}
    }else advance(physical);
    detail={physicalSeconds:physical};break;
   }
   default:throw Error("SOMNIA_ACTION_UNKNOWN");
  }
  receipt.push({kind:op.kind,externalSeconds:(used-start)/1000,internalSeconds:physical,mpSpent:spent-beforeSpent,detail});
 }
 require(used<=(elapsed!)+.500001,"TIME_INSUFFICIENT");
 const remainder=Math.max(0,(elapsed!-used)/1000);
 if(remainder>0)advance(remainder*ratio(),remainder);
 if(Object.keys(st.rifts).length)require(event.playerLocationId===undefined||event.playerLocationId===session.player.locationId,"RIFT_LOCATION_CONFLICT");
 p.stats.mp_regen_per_min=somniaRegenPerSecond(pack,copy)*60;
 p.stats.meditation_regen_per_min=p.stats.mp_regen_per_min+(p.stats.mp_regen_per_min-6.25)*.05*p.resources.SK011_level*(has("ITEM141")?1.5:1);
 p.stats.barrier_regen_per_min=p.stats.mp_regen_per_min-(has("ITEM145")?675:900);
 p.stats.barrier_meditation_regen_per_min=p.stats.meditation_regen_per_min-(has("ITEM145")?675:900);
 // A negative net rate is not representable in the legacy nonnegative stat map.
 p.stats.barrier_regen_per_min=Math.max(0,p.stats.barrier_regen_per_min);
 p.stats.barrier_meditation_regen_per_min=Math.max(0,p.stats.barrier_meditation_regen_per_min);
 return {player:p,receipt,externalSeconds:elapsed!/1000,spent};
}
