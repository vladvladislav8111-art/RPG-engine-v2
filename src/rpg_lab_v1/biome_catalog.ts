/** World-independent, bounded, deterministic procedural biome catalog. No I/O. */
export type BiomeCreature={id:string;name:string;hp:number;res:number;xp:number;loot:string};
export type BiomeResource={id:string;name:string;min:number;max:number;seconds:number;power:number};
export type BiomeProfile={name:string;level:number;minSkill:number;rooms:number;span:number;environments:string[];creatures:BiomeCreature[];resources:BiomeResource[];cacheItems:string[];baseMana:number;boss?:BiomeCreature;entryEnvironment?:string;requires?:string[]};
export type BiomeCatalog=Record<string,BiomeProfile>;
export type BiomeVariants=Record<string,{profileId:string;name:string;requires?:string[]}>;
const id=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(s)&&!["constructor","prototype","__proto__"].includes(s);
const int=(n:unknown,a:number,b:number):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=a&&n<=b;
const item=(s:unknown):s is string=>id(s)&&s.startsWith("biome.");
const label=(s:unknown):s is string=>typeof s==="string"&&s.trim().length>0&&s.length<=100;
function check(ok:unknown,reason:string):asserts ok {if(!ok)throw Error("BIOME_"+reason);}
const unique=(xs:string[])=>new Set(xs).size===xs.length;
export function validateBiomeCatalog(c:BiomeCatalog){
 check(c&&typeof c==="object"&&!Array.isArray(c)&&Object.keys(c).length<=1024,"CATALOG_LIMIT");
 for(const [key,p] of Object.entries(c)){
  check(id(key)&&!["grove","goliath"].includes(key)&&p&&label(p.name)&&int(p.level,1,1000)&&int(p.minSkill,1,100)&&int(p.rooms,3,12)&&int(p.span,20,500)&&int(p.baseMana,1,10000),"PROFILE");
  check(p.requires===undefined||(Array.isArray(p.requires)&&p.requires.length<=8&&p.requires.every(id)&&unique(p.requires)&&!p.requires.includes(key)),"PREREQUISITES");
  check(Array.isArray(p.environments)&&p.environments.length>=1&&p.environments.length<=8&&p.environments.every(label),"ENVIRONMENTS");
  check(p.entryEnvironment===undefined||(label(p.entryEnvironment)&&p.environments.includes(p.entryEnvironment)),"ENTRY_ENVIRONMENT");
  check(Array.isArray(p.creatures)&&p.creatures.length<=6&&p.creatures.every(m=>m&&id(m.id)&&label(m.name)&&int(m.hp,1,1e8)&&int(m.res,0,1e7)&&int(m.xp,0,1e7)&&item(m.loot))&&unique(p.creatures.map(m=>m.id)),"CREATURES");
  check(p.boss===undefined||(p.boss&&id(p.boss.id)&&label(p.boss.name)&&int(p.boss.hp,1,1e8)&&int(p.boss.res,0,1e7)&&int(p.boss.xp,0,1e7)&&item(p.boss.loot)&&!p.creatures.some(m=>m.id===p.boss!.id)),"BOSS");
  check(Array.isArray(p.resources)&&p.resources.length<=6&&p.resources.every(n=>n&&item(n.id)&&label(n.name)&&int(n.min,1,100)&&int(n.max,n.min,100)&&int(n.seconds,1,600)&&int(n.power,0,100))&&unique(p.resources.map(n=>n.id)),"RESOURCES");
  check(Array.isArray(p.cacheItems)&&p.cacheItems.length<=8&&p.cacheItems.every(item)&&unique(p.cacheItems),"CACHE");
 }
 return c;
}
// A004 is the next already agreed campaign stage. Its detailed numeric balance
// is a new GM calibration, not an external game's copied level or assets.
export const somniaBiomes:BiomeCatalog={a004:{name:"Гранитные и мраморные пещеры",level:12,minSkill:25,rooms:9,span:85,baseMana:22,requires:["a003"],
 environments:["Гранитная галерея","Мраморная зала","Изломанная шахта","Глубокая каменная полость"],
 creatures:[{id:"granite_sentinel",name:"Гранитный голем",hp:1500,res:75,xp:240,loot:"biome.granite_fragment"},{id:"marble_spearman",name:"Мраморный копейщик",hp:900,res:45,xp:160,loot:"biome.marble_fragment"},{id:"granite_spirit",name:"Гранитный элементаль",hp:500,res:25,xp:90,loot:"biome.granite_fragment"}],
 resources:[{id:"biome.granite",name:"Гранит",min:8,max:24,seconds:30,power:15},{id:"biome.marble",name:"Мрамор",min:8,max:24,seconds:30,power:15},{id:"biome.sapphire",name:"Сапфир",min:2,max:6,seconds:60,power:35},{id:"biome.iron_ore",name:"Железная руда",min:3,max:9,seconds:55,power:25}],cacheItems:["biome.silver_ingot","biome.sapphire","biome.healing_potion"]},
 a005:{name:"Король слизней",level:36,minSkill:25,rooms:3,span:70,baseMana:92,requires:["a004"],environments:["Травянистая низина","Влажная роща","Каменная чаша"],creatures:[{id:"green_slime",name:"Зелёный слизень",hp:40,res:4,xp:10,loot:"biome.slime_gel"},{id:"blue_slime",name:"Синий слизень",hp:70,res:6,xp:20,loot:"biome.slime_gel"}],boss:{id:"slime_sovereign",name:"Король слизней",hp:7000,res:210,xp:2820,loot:"biome.slime_sovereign_core"},resources:[],cacheItems:[]},
 a006:{name:"Пустыня и подземная пустыня",level:18,minSkill:25,rooms:10,span:130,baseMana:32,requires:["a005"],entryEnvironment:"Песчаные дюны",environments:["Песчаные дюны","Оазис","Песчаниковый свод","Окаменевшие туннели","Глубокая пустынная полость"],
 creatures:[{id:"vulture",name:"Стервятник",hp:280,res:18,xp:65,loot:"biome.feather"},{id:"antlion",name:"Муравьиный лев",hp:640,res:30,xp:120,loot:"biome.antlion_mandible"},{id:"giant_antlion",name:"Гигантский муравьиный лев",hp:1700,res:65,xp:220,loot:"biome.antlion_mandible"},{id:"tomb_crawler",name:"Могильный ползун",hp:2200,res:80,xp:270,loot:"biome.desert_carapace"},{id:"amber_crawler",name:"Янтарный ползун",hp:960,res:55,xp:160,loot:"biome.amber_fragment"}],
 resources:[{id:"biome.sandstone",name:"Песчаник",min:8,max:28,seconds:30,power:15},{id:"biome.desert_fossil",name:"Окаменелость",min:3,max:12,seconds:45,power:35},{id:"biome.amber",name:"Янтарь",min:1,max:4,seconds:60,power:35},{id:"biome.cactus",name:"Кактус",min:2,max:8,seconds:10,power:0},{id:"biome.waterleaf",name:"Воднолист",min:1,max:5,seconds:10,power:0}],cacheItems:["biome.amber","biome.healing_potion","biome.desert_fossil"]}};
validateBiomeCatalog(somniaBiomes);
export function resolvedBiomes(worldId:string,custom?:BiomeCatalog,variants?:BiomeVariants):BiomeCatalog{
 if(custom!==undefined)validateBiomeCatalog(custom);
 const catalog:BiomeCatalog={...(worldId==="danmachi.somnia"?somniaBiomes:{}),...custom};
 if(variants!==undefined){
  check(variants&&typeof variants==="object"&&!Array.isArray(variants)&&Object.keys(variants).length<=1024,"VARIANT_LIMIT");
  const base={...catalog};
  for(const [k,v] of Object.entries(variants)){
   check(id(k)&&!["grove","goliath"].includes(k)&&!Object.hasOwn(base,k)&&v&&id(v.profileId)&&Object.hasOwn(base,v.profileId)&&label(v.name),"VARIANT");
   catalog[k]={...base[v.profileId],name:v.name,...(v.requires===undefined?{}:{requires:v.requires})};
  }
 }
 return validateBiomeCatalog(catalog);
}
export function biomeProfile(worldId:string,custom:BiomeCatalog|undefined,key:string,variants?:BiomeVariants):BiomeProfile|undefined{
 if(!id(key))return undefined;const catalog=resolvedBiomes(worldId,custom,variants);return Object.hasOwn(catalog,key)?catalog[key]:undefined;
}
export function biomeSeed(scope:string,sequence:number,template:string){let h=2166136261;for(const ch of scope+"|"+sequence+"|"+template)h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;return h;}
function random(seed:number){let x=seed>>>0;return (n:number)=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return Math.floor(x/4294967296*n);};}
export type BiomeRoom={id:number;environment:string;edges:{to:number;meters:number}[];creatures:{id:string;species:number}[];nodes:{id:string;resource:number;stock:number}[];cache:null|{item:string;quantity:number}};
export type BiomeRun={version:1;seed:number;profile:BiomeProfile;room:number;visited:number[];elapsedMs:number;dead:string[];claimed:string[];harvested:Record<string,number>;opened:number[]};
// Static layout is derived from immutable seed + snapshot; only bounded deltas persist.
export function biomeLayout(run:BiomeRun):BiomeRoom[]{
 const p=run.profile,r=random(run.seed),rooms:BiomeRoom[]=[];
 for(let i=0;i<p.rooms;i++){
  const generated=p.environments[(i+r(p.environments.length))%p.environments.length];
  const environment=i===0&&p.entryEnvironment?p.entryEnvironment:generated;
  const creatures=p.boss&&i===p.rooms-1?[{id:`m${i}_boss`,species:p.creatures.length}]:i===0||!p.creatures.length?[]:Array.from({length:1+r(3)},(_,j)=>({id:`m${i}_${j}`,species:r(p.creatures.length)}));
  const nodes=Array.from({length:Math.min(p.resources.length,1+r(3))},(_,j)=>{const resource=(i+j+r(p.resources.length))%p.resources.length,n=p.resources[resource];return {id:`n${i}_${j}`,resource,stock:n.min+r(n.max-n.min+1)};});
  rooms.push({id:i,environment,edges:[],creatures,nodes,cache:i>0&&p.cacheItems.length&&(i===p.rooms-1||r(4)===0)?{item:p.cacheItems[r(p.cacheItems.length)],quantity:1+r(3)}:null});
  if(i){const parent=i===1?0:r(i),meters=Math.floor(p.span/2)+r(p.span);rooms[parent].edges.push({to:i,meters});rooms[i].edges.push({to:parent,meters});}
 }
 return rooms;
}
export function createBiomeRun(profile:BiomeProfile,seed:number):BiomeRun{
 validateBiomeCatalog({generated:profile});check(int(seed,0,0xffffffff),"SEED");
 return {version:1,seed,profile:structuredClone(profile),room:0,visited:[0],elapsedMs:0,dead:[],claimed:[],harvested:{},opened:[]};
}
export function validateBiomeRun(run:BiomeRun){
 check(run&&run.version===1&&int(run.seed,0,0xffffffff)&&int(run.elapsedMs,0,1e12),"RUN");validateBiomeCatalog({generated:run.profile});
 const layout=biomeLayout(run),m=new Set(layout.flatMap(r=>r.creatures.map(x=>x.id))),nodes=new Map(layout.flatMap(r=>r.nodes.map(x=>[x.id,x.stock] as const)));
 check(int(run.room,0,layout.length-1)&&Array.isArray(run.visited)&&run.visited.length<=layout.length&&new Set(run.visited).size===run.visited.length&&run.visited.includes(0)&&run.visited.includes(run.room)&&run.visited.every(x=>int(x,0,layout.length-1)),"ROOM");
 check(Array.isArray(run.dead)&&run.dead.length<=m.size&&unique(run.dead)&&run.dead.every(x=>m.has(x))&&Array.isArray(run.claimed)&&unique(run.claimed)&&run.claimed.every(x=>run.dead.includes(x)),"KILLS");
 check(run.harvested&&typeof run.harvested==="object"&&!Array.isArray(run.harvested)&&Object.keys(run.harvested).length<=nodes.size&&Object.entries(run.harvested).every(([k,n])=>nodes.has(k)&&int(n,1,nodes.get(k)!)),"STOCK");
 check(Array.isArray(run.opened)&&new Set(run.opened).size===run.opened.length&&run.opened.every(i=>int(i,0,layout.length-1)&&!!layout[i].cache),"CACHE_STATE");
}
export function biomeCompleted(run:BiomeRun){return run.profile.boss?run.dead.includes(`m${run.profile.rooms-1}_boss`):run.visited.length===run.profile.rooms&&run.dead.length===biomeLayout(run).reduce((n,r)=>n+r.creatures.length,0);}
const speciesAt=(p:BiomeProfile,n:number)=>n===p.creatures.length&&p.boss?p.boss:p.creatures[n];
export function biomeView(run:BiomeRun){const room=biomeLayout(run)[run.room];return {name:run.profile.name,room:room.id,environment:room.environment,exits:room.edges,visited:run.visited.length,totalRooms:run.profile.rooms,complete:biomeCompleted(run),elapsedSeconds:run.elapsedMs/1000,creatures:room.creatures.map(m=>({...speciesAt(run.profile,m.species),speciesId:speciesAt(run.profile,m.species).id,id:m.id,dead:run.dead.includes(m.id),claimed:run.claimed.includes(m.id)})),nodes:room.nodes.map(n=>({id:n.id,resource:run.profile.resources[n.resource],remaining:n.stock-(run.harvested[n.id]??0)})),cachePresent:!!room.cache&&!run.opened.includes(room.id)};}
export function biomeMove(run:BiomeRun,to:number){const edge=biomeLayout(run)[run.room].edges.find(e=>e.to===to);check(edge,"NO_ROUTE");run.room=to;if(!run.visited.includes(to))run.visited.push(to);return edge.meters;}
export function biomeTarget(run:BiomeRun,target:string){const m=biomeLayout(run)[run.room].creatures.find(m=>m.id===target);check(m&&!run.dead.includes(target),"TARGET_UNAVAILABLE");return speciesAt(run.profile,m.species);}
export function biomeKill(run:BiomeRun,target:string){biomeTarget(run,target);run.dead.push(target);}
export function biomeClaim(run:BiomeRun,target:string){const m=biomeLayout(run)[run.room].creatures.find(m=>m.id===target);check(m&&run.dead.includes(target)&&!run.claimed.includes(target),"CLAIM_UNAVAILABLE");run.claimed.push(target);return {item:speciesAt(run.profile,m.species).loot,quantity:1};}
export function biomeHarvest(run:BiomeRun,node:string,count:number,toolPower:number){const n=biomeLayout(run)[run.room].nodes.find(n=>n.id===node);check(n,"NODE_UNAVAILABLE");const res=run.profile.resources[n.resource];check(int(count,1,100)&&count<=n.stock-(run.harvested[node]??0)&&int(toolPower,0,100)&&toolPower>=res.power,"HARVEST_UNAVAILABLE");run.harvested[node]=(run.harvested[node]??0)+count;return {item:res.id,quantity:count,seconds:res.seconds*count};}
export function biomeOpenCache(run:BiomeRun){const room=biomeLayout(run)[run.room];check(room.cache&&!run.opened.includes(room.id),"CACHE_UNAVAILABLE");run.opened.push(room.id);return {...room.cache};}

/** One family supplies any number of reproducible instances, not one row per floor.
 * Species/resources are curated; scaling and room size are generated within bounds. */
export type BiomeFamily={profileId:string;level:[number,number];rooms:[number,number];span:[number,number];variancePercent:number};
export type BiomeFamilies=Record<string,BiomeFamily>;
export function validateBiomeFamilies(families:BiomeFamilies,catalog:BiomeCatalog){
 check(families&&typeof families==="object"&&!Array.isArray(families)&&Object.keys(families).length<=128,"FAMILIES");
 const range=(x:unknown,a:number,b:number):x is [number,number]=>Array.isArray(x)&&x.length===2&&int(x[0],a,b)&&int(x[1],x[0],b);
 for(const [k,f] of Object.entries(families))check(id(k)&&f&&id(f.profileId)&&Object.hasOwn(catalog,f.profileId)&&range(f.level,1,1000)&&range(f.rooms,3,12)&&range(f.span,20,500)&&int(f.variancePercent,0,50),"FAMILY");
 return families;
}
export function generateBiome(catalog:BiomeCatalog,families:BiomeFamilies,family:string,level:number,seed:number){
 validateBiomeFamilies(families,catalog);check(Object.hasOwn(families,family)&&int(seed,0,0xffffffff),"FAMILY_UNKNOWN");
 const f=families[family];check(int(level,...f.level),"FAMILY_LEVEL");
 const base=catalog[f.profileId],r=random(seed),pick=(lo:number,hi:number)=>lo+r(hi-lo+1);
 const scale=level/base.level;
 const stat=(value:number,max:number,min:number)=>Math.max(min,Math.min(max,Math.round(value*scale*(100+pick(-f.variancePercent,f.variancePercent))/100)));
 const creature=(m:BiomeCreature)=>({...m,hp:stat(m.hp,1e8,1),res:stat(m.res,1e7,0),xp:stat(m.xp,1e7,0)});
 const profile:BiomeProfile={...structuredClone(base),name:base.name+" · "+level,level,
  rooms:pick(...f.rooms),span:pick(...f.span),baseMana:stat(base.baseMana,10000,1),
  creatures:base.creatures.map(creature),...(base.boss?{boss:creature(base.boss)}:{})};
 validateBiomeCatalog({generated:profile});return profile;
}
