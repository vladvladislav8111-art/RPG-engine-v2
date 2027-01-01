/** Compact source-linked episodic memory. Verbatim excerpts live ONLY in the
 * event receipt; the NPC ledger carries a bounded owner-specific search index. */
export const episodeCategories=["B","C","R","P","W","S","M","D","F","E","K","T","A","H","Q","I","X","N"] as const;
export type EpisodeCategory=typeof episodeCategories[number];
export type EpisodeSpan={text:string;knownBy:string[];context?:string;cues?:string[]};
export type Episode={categories:EpisodeCategory[];importance:number;personalImportance?:Record<string,number>;aliases?:string[];spans?:EpisodeSpan[]};
export type EpisodeIndex={categories:EpisodeCategory[];importance:number;tokens:string[];aliases:string[]};
const okay=(v:unknown,m:string)=>{if(!v)throw Error("LAB_EPISODE_"+m);};
const rating=(x:unknown)=>typeof x==="number"&&Number.isInteger(x)&&x>=1&&x<=10;
const str=(x:unknown,n:number):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=n;
const arr=(x:unknown,n:number):x is unknown[]=>Array.isArray(x)&&x.length<=n;
const distinct=(x:unknown[])=>new Set(x).size===x.length;
const categories=(x:unknown):x is EpisodeCategory[]=>arr(x,18)&&x.length>0&&distinct(x)&&x.every(k=>episodeCategories.includes(k as EpisodeCategory));
const norm=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/ё/g,"е");
export const cueTokens=(s:string)=>[...new Set(norm(s).match(/[\p{L}\p{N}]+/gu)??[])].filter(x=>x.length>=2&&x.length<=64);
export function validateEpisode(e:Episode,knownBy:string[],directWitnesses:string[]){
 okay(e&&typeof e==="object"&&!Array.isArray(e)&&Object.keys(e).every(k=>["categories","importance","personalImportance","aliases","spans"].includes(k))&&categories(e.categories)&&rating(e.importance),"META");
 const aliases=e.aliases??[],personal=e.personalImportance??{},spans=e.spans??[];
 okay(arr(aliases,8)&&distinct(aliases)&&aliases.every(x=>str(x,80)),"ALIASES");
 okay(personal&&typeof personal==="object"&&!Array.isArray(personal)&&Object.entries(personal).every(([k,v])=>knownBy.includes(k)&&rating(v)),"PERSONAL");
 okay(arr(spans,12),"SPANS");
 let size=0;
 for(const s of spans){
  okay(s&&Object.keys(s).every(k=>["text","knownBy","context","cues"].includes(k))&&str(s.text,1800)&&arr(s.knownBy,32)&&s.knownBy.length>0&&distinct(s.knownBy)&&s.knownBy.every(id=>knownBy.includes(id)&&directWitnesses.includes(id)),"WITNESS");
  okay(s.context===undefined||str(s.context,400),"CONTEXT");
  okay(s.cues===undefined||(arr(s.cues,12)&&s.cues.every(x=>str(x,64))),"CUES");
  size+=s.text.length+(s.context?.length??0)+(s.cues??[]).join("").length;
 }
 okay(size<=7200,"SIZE");
 return e;
}
export function episodeIndex(e:Episode,npcId:string):EpisodeIndex{
 const spans=(e.spans??[]).filter(s=>s.knownBy.includes(npcId));
 // Every explicit cue is retained before general tokens; the excerpt is
 // retrieved intact from its sourceRef, not reconstructed from these keys.
 const explicit=spans.flatMap(s=>s.cues??[]).flatMap(cueTokens);
 const tokens=[...new Set([...explicit,...spans.flatMap(s=>cueTokens(s.text+" "+(s.context??"")))])].slice(0,160);
 return {categories:[...e.categories],importance:e.personalImportance?.[npcId]??e.importance,tokens,aliases:[...(e.aliases??[])]};
}
export function validateEpisodeIndex(i:EpisodeIndex){
 okay(i&&categories(i.categories)&&rating(i.importance)&&arr(i.tokens,160)&&distinct(i.tokens)&&i.tokens.every(x=>str(x,64))&&arr(i.aliases,8)&&i.aliases.every(x=>str(x,80)),"INDEX");
}
export function episodeExcerpts(e:Episode,npcId:string){
 return (e.spans??[]).filter(s=>s.knownBy.includes(npcId)).map(s=>({text:s.text,...(s.context?{context:s.context}:{})}));
}
export type SearchableMemory={sourceRef:string;summary:string;knownBy:string[];perceivedFact?:string;privacy?:string;salience?:string;episodeIndex?:EpisodeIndex;sourceActor?:string;locationId?:string};
const stop=new Set(["это","как","что","для","мне","тебе","его","она","они","так","уже","или","нет","был","будет","просто","когда","если","там","вот","the","and","you"]);
export function memoryMatch(m:SearchableMemory,query:string){
 const q=norm(query).trim();if(!q)return 0;
 const source=[m.summary,m.perceivedFact??"",m.sourceRef,m.sourceActor??"",m.locationId??"",...(m.episodeIndex?.aliases??[])].map(norm);
 if(m.episodeIndex?.tokens.includes(q)&&!stop.has(q))return 120;
 if(source.some(s=>s.includes(q)))return 100;
 const tokens=cueTokens(q).filter(s=>!stop.has(s)),index=new Set([...source.flatMap(cueTokens),...(m.episodeIndex?.tokens??[])]);
 let score=0;for(const t of tokens){if(index.has(t))score+=20;else if(t.length>=5&&[...index].some(x=>x.length>=5&&(x.startsWith(t.slice(0,-2))||t.startsWith(x.slice(0,-2)))))score+=3;}
 if(m.episodeIndex?.categories.includes(query.toUpperCase() as EpisodeCategory)&&query.length===1)score+=20;
 return score;
}
export function rankMemories<T extends SearchableMemory>(memories:T[],npcId:string,query:string,limit:number,includePrivate:boolean){
 const unique=[...new Map(memories.filter(m=>m.knownBy.includes(npcId)&&(includePrivate||m.privacy==="public")).map(m=>[m.sourceRef,m])).values()];
 const salience=(m:T)=>m.episodeIndex?.importance??(m.salience==="life_defining"?10:m.salience==="important"?7:m.salience==="ordinary"?4:1);
 return unique.map((m,i)=>({m,i,score:memoryMatch(m,query)})).filter(x=>!query.trim()||x.score>0)
  .sort((a,b)=>b.score-a.score||salience(b.m)-salience(a.m)||b.i-a.i).slice(0,limit);
}

/** Capture exact ranges from a source draft without storing the entire draft.
 * Offsets are UTF-16 (the same indexing convention as String.slice). */
export function captureEpisodeSpans(source:string,selections:{start:number;end:number;knownBy:string[];context?:string;cues?:string[]}[]):EpisodeSpan[]{
 okay(typeof source==="string"&&source.length<=60000&&arr(selections,12),"CAPTURE");
 let previous=0;
 return selections.map(s=>{
  okay(s&&Number.isSafeInteger(s.start)&&Number.isSafeInteger(s.end)&&s.start>=previous&&s.end>s.start&&s.end<=source.length&&s.end-s.start<=1800,"RANGE");
  previous=s.end;return {text:source.slice(s.start,s.end),knownBy:s.knownBy,...(s.context?{context:s.context}:{}),...(s.cues?{cues:s.cues}:{})};
 });
}
