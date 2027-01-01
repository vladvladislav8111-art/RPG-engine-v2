/** Read-only, document-authoritative journal. No Lab KV session, no NPC action
 * generation, no automatic Google writes. A document write plan uses its CAS
 * revision and stable event ID; each record lives in the common master journal. */
import {captureEpisodeSpans,episodeExcerpts,episodeIndex,memoryMatch,validateEpisode,cueTokens,episodeCategories,type Episode,type EpisodeCategory} from "./episode.ts";
import {elapsedLabMs,parseLabClock} from "./game_clock.ts";
import {evaluateMechanicGraph,type MechanicGraph,type EquippedInstance} from "./mechanic_graph.ts";
import {inspectViews,validateStateChanges,eventViewRows,projectionPlans,verifyViewBefore,type DocStateChange} from "./document_views.ts";
import type {LabVariables} from "./formulas.ts";
export type DocumentSource={code:string;documentId:string;revision:string;revisionKind?:"google_revision"|"content_digest";tabId?:string;text:string};
export type DocRef={code:string;documentId:string};
export type DocObservation={npcId:string;fact:string;channel:"seen"|"heard"|"experienced"|"report"|"deduction";confidence:"certain"|"likely"|"uncertain"|"doubted"|"disproved";privacy:"public"|"private"|"small_group"};
export type DocLink={sourceRef:string;npcId:string;relation:"cue"|"promise"|"relationship"|"contrast"|"consequence"|"learning"};
export type DocReality={id:string;revision:number;stage:"proposed"|"preparation"|"active"|"retired";title:string;description:string;effectiveAt:string;sourceRef:string;policy?:{scope:string;ranks:string[]}};
export type DocActorChange={npcId:string;axis:"relationship"|"development"|"belief"|"mood"|"knowledge"|"schedule"|"commitment";key:string;value:string;sourceRef:string};
export type DocMechanicalChange={key:string;before:number;after:number;sourceRef:string};
export type DocRankUse={policyId:string;rank:string;requiredRank:string;allowed:boolean};
export type DocEvent={sourceRef:string;time:string;summary:string;knownBy:string[];observations:DocObservation[];episode:Episode;links?:DocLink[];realities?:DocReality[];actorChanges?:DocActorChange[];mechanicalChanges?:DocMechanicalChange[];rankUses?:DocRankUse[];stateChanges?:DocStateChange[]};
export type HistoricalRecall={code:string;hash:string;sourceRef:string;npcId:string;start:number;end:number;categories:EpisodeCategory[];importance:number;cues:string[]};
const recallMarker="RPG_RECALL_INDEX_V2 | ";
const eventMarker="RPG_EVENT_V2 | ";
const baselineMarker="RPG_WORLD_BASELINE_V2 | ";
const id=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(x)&&!["constructor","prototype","__proto__"].includes(x);
const text=(x:unknown,max:number):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=max;
function check(v:unknown,m:string):asserts v{if(!v)throw Error("LAB_DOC_"+m);}
const ids=(x:unknown,max:number):x is string[]=>Array.isArray(x)&&x.length<=max&&x.every(id)&&new Set(x).size===x.length;
const plain=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const sourceTag=/^(?:E[- ]?\d{3,5}|(?:R|GC|WR|T)\d{3,5})(?:[-/A-Z0-9.]*)\b/i;
const pointer=/^↳ REF (\d\d) \| (.+?) \| #([a-f0-9]{16}) · оригинал записи; не новое событие\.$/u;
/** Fingerprint is an address for an EXACT text, not authorization or a proof of
 * equality. Duplicate elimination always compares full normalized paragraphs. */
export function paragraphFingerprint(s:string){
 let h=14695981039346656037n;
 const t=s.trim();for(let i=0;i<t.length;i++){h^=BigInt(t.charCodeAt(i));h=BigInt.asUintN(64,h*1099511628211n);}
 return h.toString(16).padStart(16,"0");
}
export function indexDocumentSources(sources:DocumentSource[]){
 check(Array.isArray(sources)&&sources.length>=1&&sources.length<=16,"SOURCES");
 const docs=new Map<string,DocumentSource>(),records=new Map<string,{code:string;sourceRef:string;text:string;hash:string}>(),events=new Map<string,DocEvent>(),realities=new Map<string,DocReality>();
 const recallSpecs:HistoricalRecall[]=[];const missing=new Set<string>(),refs:{code:string;tag:string;hash:string}[]=[];
 let lastAnchor:{sourceRef:string;turn:number;excerpt:string;time?:string}|undefined;
 for(const d of sources){
  check(d&&/^\d\d$/.test(d.code)&&text(d.documentId,180)&&text(d.revision,256)&&typeof d.text==="string"&&d.text.length<=1500000&&!docs.has(d.code),"SOURCE");
  docs.set(d.code,d);
  for(const line of d.text.split(/\r?\n/u)){
   const s=line.trim();if(!s)continue;
   const ref=pointer.exec(s);if(ref){refs.push({code:ref[1],tag:ref[2],hash:ref[3]});continue;}
   if(s.startsWith(eventMarker)){
    check(d.code==="08","EVENT_WRONG_DOCUMENT");
    const e=JSON.parse(s.slice(eventMarker.length)) as DocEvent;validateDocEvent(e);
    check(!events.has(e.sourceRef),"DUPLICATE_EVENT:"+e.sourceRef);events.set(e.sourceRef,e);
    for(const reality of e.realities??[])applyReality(realities,reality,e.time,e.sourceRef);
    for(const use of e.rankUses??[]){const result=checkDocumentRank([...realities.values()],use);check(result.applicable&&result.allowed===use.allowed,"RANK_DECISION");}
    if(/^E\d+$/i.test(e.sourceRef))lastAnchor={sourceRef:e.sourceRef,turn:Number(e.sourceRef.slice(1)),excerpt:e.summary,time:e.time};
    continue;
   }
   if(s.startsWith(recallMarker)){
    check(d.code==="08","RECALL_WRONG_DOCUMENT");
    const r=JSON.parse(s.slice(recallMarker.length)) as HistoricalRecall;
    check(r&&/^\d\d$/.test(r.code)&&/^[a-f0-9]{16}$/.test(r.hash)&&text(r.sourceRef,80)&&id(r.npcId)&&Number.isSafeInteger(r.start)&&Number.isSafeInteger(r.end)&&r.start>=0&&r.end>r.start&&r.end-r.start<=1800&&Array.isArray(r.categories)&&r.categories.length>0&&r.categories.every(c=>episodeCategories.includes(c))&&Number.isInteger(r.importance)&&r.importance>=1&&r.importance<=10&&Array.isArray(r.cues)&&r.cues.length<=12&&r.cues.every(c=>text(c,64)),"RECALL_INDEX");
    recallSpecs.push(r);continue;
   }
   if(s.startsWith(baselineMarker)){
    check(d.code==="08","BASELINE_WRONG_DOCUMENT");
    const r=JSON.parse(s.slice(baselineMarker.length)) as DocReality;applyReality(realities,r,r.effectiveAt,r.sourceRef);continue;
   }
   const tag=s.match(sourceTag)?.[0];if(!tag)continue;
   const hash=paragraphFingerprint(s),k=d.code+"|"+hash,old=records.get(k);
   check(!old||old.text===s,"HASH_COLLISION");if(!old)records.set(k,{code:d.code,sourceRef:tag,text:s,hash});
   if(d.code==="08"){
    const turn=/\bT1\s*=\s*(\d{1,6})\b/u.exec(s);
    // Keep an explicit confirmed numerical cursor. Old headings are not proof.
    if(turn&&(!lastAnchor||Number(turn[1])>lastAnchor.turn||(Number(turn[1])===lastAnchor.turn&&(!lastAnchor.time||legacyTime(s)))))
     lastAnchor={sourceRef:"E"+turn[1],turn:Number(turn[1]),excerpt:s,...(legacyTime(s)?{time:legacyTime(s)}:{})};
   }
  }
 }
 for(const ref of refs){
  const found=records.get(ref.code+"|"+ref.hash);
  if(!found||found.sourceRef!==ref.tag)missing.add(ref.code+"|"+ref.tag+"|"+ref.hash);
 }
 const recalls=new Map<string,HistoricalRecall & {excerpt:string}>();
 for(const r of recallSpecs){
  const found=records.get(r.code+"|"+r.hash);
  if(!found||found.sourceRef!==r.sourceRef||r.end>found.text.length){missing.add("RECALL|"+r.code+"|"+r.sourceRef+"|"+r.hash);continue;}
  recalls.set(r.npcId+"|"+r.code+"|"+r.hash+"|"+r.start+"|"+r.end,{...r,excerpt:found.text.slice(r.start,r.end)});
 }
 return {docs,records,events,realities,recalls,missing:[...missing],lastAnchor};
}
function legacyTime(s:string){
 const m=/^E[- ]?\d+\s*\|\s*(?:D|Д)(\d+)\s+(\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?)(?:\s*[→–]\s*(?:(?:D|Д)(\d+)\s+)?(\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?))?/iu.exec(s);
 if(!m)return undefined;const result="D"+(m[3]??m[1])+" "+(m[4]??m[2]);return parseLabClock(result)?result:undefined;
}
function applyReality(map:Map<string,DocReality>,r:DocReality,time:string,sourceRef:string){
 check(r&&id(r.id)&&Number.isSafeInteger(r.revision)&&r.revision>=1&&["proposed","preparation","active","retired"].includes(r.stage)&&text(r.title,160)&&text(r.description,1500)&&id(r.sourceRef)&&r.sourceRef===sourceRef&&parseLabClock(r.effectiveAt),"REALITY");
 check((elapsedLabMs(r.effectiveAt,time)??-1)>=0,"REALITY_FUTURE");
 if(r.policy!==undefined)check(r.policy&&id(r.policy.scope)&&ids(r.policy.ranks,20)&&r.policy.ranks.length>0,"REALITY_POLICY");
 const previous=map.get(r.id);
 check(r.revision===(previous?.revision??0)+1,"REALITY_REVISION");
 if(previous)check((elapsedLabMs(previous.effectiveAt,r.effectiveAt)??-1)>=0,"REALITY_TIME_REGRESSION");
 map.set(r.id,r);
}
function validateDocEvent(e:DocEvent){
 check(e&&id(e.sourceRef)&&parseLabClock(e.time)&&text(e.summary,1500)&&ids(e.knownBy,32)&&Array.isArray(e.observations)&&e.observations.length<=32,"EVENT");
 check(new Set(e.observations.map(o=>o.npcId)).size===e.observations.length,"OBSERVATION_DUPLICATE");
 for(const o of e.observations)check(o&&id(o.npcId)&&text(o.fact,600)&&["seen","heard","experienced","report","deduction"].includes(o.channel)&&["certain","likely","uncertain","doubted","disproved"].includes(o.confidence)&&["public","private","small_group"].includes(o.privacy)&&(!["seen","heard","experienced"].includes(o.channel)||e.knownBy.includes(o.npcId)),"OBSERVATION");
 validateEpisode(e.episode,e.knownBy,e.observations.filter(o=>["seen","heard","experienced"].includes(o.channel)).map(o=>o.npcId));
 check(Array.isArray(e.links??[])&&(e.links??[]).length<=24&&Array.isArray(e.realities??[])&&(e.realities??[]).length<=12&&Array.isArray(e.actorChanges??[])&&(e.actorChanges??[]).length<=24,"DELTAS");
 for(const l of e.links??[])check(l&&id(l.sourceRef)&&id(l.npcId)&&e.observations.some(o=>o.npcId===l.npcId)&&["cue","promise","relationship","contrast","consequence","learning"].includes(l.relation),"LINK");
 for(const a of e.actorChanges??[])check(a&&id(a.npcId)&&id(a.key)&&text(a.value,400)&&a.sourceRef===e.sourceRef&&e.observations.some(o=>o.npcId===a.npcId)&&["relationship","development","belief","mood","knowledge","schedule","commitment"].includes(a.axis),"ACTOR_CHANGE");
 check(Array.isArray(e.mechanicalChanges??[])&&(e.mechanicalChanges??[]).length<=48&&new Set((e.mechanicalChanges??[]).map(x=>x.key)).size===(e.mechanicalChanges??[]).length,"MECHANICAL_CHANGES");
 for(const m of e.mechanicalChanges??[])check(m&&id(m.key)&&Number.isFinite(m.before)&&Number.isFinite(m.after)&&Math.abs(m.before)<=1e12&&Math.abs(m.after)<=1e12&&m.sourceRef===e.sourceRef,"MECHANICAL_CHANGE");
 check(Array.isArray(e.rankUses??[])&&(e.rankUses??[]).length<=12,"RANK_USES");
 for(const r of e.rankUses??[])check(r&&id(r.policyId)&&id(r.rank)&&id(r.requiredRank)&&typeof r.allowed==="boolean","RANK_USE");
 validateStateChanges(e.stateChanges);
 return e;
}
const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/ё/g,"е");
const words=(s:string)=>[...new Set(normalize(s).match(/[\p{L}\p{N}]+/gu)??[])].filter(x=>x.length>=4);
const chronological=(tag:string)=>Number(tag.match(/\d{3,5}/)?.[0]??0);
const legacyScore=(s:string,q:string)=>{const n=normalize(s);return words(q).reduce((a,t)=>a+(n.includes(t)?1:0),0);};
export type DocPrepareRequest={utterance:string;npcIds:string[];aliases?:Record<string,string[]>;maxPerNpc?:number;graph?:{definition?:MechanicGraph;sourceCode?:"04";base:LabVariables;equipped?:EquippedInstance[];tags?:string[]};rankCheck?:{policyId:string;rank:string;requiredRank:string}};
export function prepareDocumentTurn(sources:DocumentSource[],req:DocPrepareRequest){
 check(req&&typeof req.utterance==="string"&&req.utterance.length<=4000&&ids(req.npcIds,8),"PREPARE");
 const index=indexDocumentSources(sources),master=index.docs.get("08");check(master&&index.lastAnchor,"MASTER_ANCHOR");
 const views=inspectViews(index.docs,index.events.values(),index.lastAnchor.turn);
 const limit=req.maxPerNpc??4;check(Number.isSafeInteger(limit)&&limit>=1&&limit<=8,"MEMORY_LIMIT");
 const actors=req.npcIds.map(npcId=>{
  const own=[...index.events.values()].filter(e=>e.observations.some(o=>o.npcId===npcId));
  const owned=new Map(own.map(e=>[e.sourceRef,e]));
  const scored=own.map(e=>{const o=e.observations.find(o=>o.npcId===npcId)!;const m={sourceRef:e.sourceRef,summary:o.fact,knownBy:[npcId],episodeIndex:episodeIndex(e.episode,npcId)};return {e,score:memoryMatch(m,req.utterance)};}).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,limit);
  const related=new Map<string,DocEvent>(); // owned links only; do not jump to another person's memories
  for(const {e} of scored)for(const l of e.links??[])if(l.npcId===npcId&&owned.has(l.sourceRef))related.set(l.sourceRef,owned.get(l.sourceRef)!);
  const selected=[...new Map([...scored.map(x=>[x.e.sourceRef,x.e] as const),...related.entries()]).values()].slice(0,limit);
  const memories=selected.map(e=>({sourceRef:e.sourceRef,observation:e.observations.find(o=>o.npcId===npcId),excerpts:episodeExcerpts(e.episode,npcId)}));
  const profiles=new Map<string,DocActorChange>();for(const e of own)for(const a of e.actorChanges??[])if(a.npcId===npcId)profiles.set(a.axis+"|"+a.key,a);
  // Raw historical notes are GM source candidates, not actor-owned knowledge.
  const alias=req.aliases?.[npcId]??[];check(Array.isArray(alias)&&alias.length<=12&&alias.every(a=>text(a,80)),"ALIAS");
  const coreSource=index.docs.get("06")?.text??"";
  const coreLines=coreSource.split(/\r?\n/u);const at=coreLines.findIndex(s=>normalize(s.trim()).startsWith(normalize(npcId)+" |"));
  const coreName=at>=0?coreLines[at].split("|")[1]?.trim():undefined;
  const search=[npcId,...alias,...(coreName?[coreName,coreName.split(" ")[0]]:[])].map(normalize);
  const matchActor=(s:string)=>{const n=normalize(s);return search.some(a=>n.includes(a)||(/^[а-я]{4,}[ая]$/u.test(a)&&cueTokens(n).some(t=>t.startsWith(a.slice(0,-1)))));};
  const named=[...index.records.values()].filter(r=>["06","08","09","07","11"].includes(r.code)&&matchActor(r.text));
  const candidate=(r:typeof named[number])=>({code:r.code,sourceRef:r.sourceRef,hash:r.hash,excerpt:r.text.slice(0,1200),truncated:r.text.length>1200,unverifiedOwnership:true});
  const ranked=named.map(r=>({r,score:legacyScore(r.text,req.utterance)}));
  const legacy=ranked.filter(x=>x.score>0).sort((a,b)=>b.score-a.score||chronological(b.r.sourceRef)-chronological(a.r.sourceRef)).slice(0,limit).map(({r})=>candidate(r));
  const recent=named.filter(r=>["08","09"].includes(r.code)&&/^E[- ]?\d+$/i.test(r.sourceRef)).sort((a,b)=>chronological(b.sourceRef)-chronological(a.sourceRef)).slice(0,2).map(candidate);
  const schedule=named.filter(r=>r.code==="07").sort((a,b)=>chronological(b.sourceRef)-chronological(a.sourceRef)).slice(0,2).map(candidate);
  // Exact profile cards are in 06; return a bounded local block, not all cores.
  const core=at>=0?coreLines[at].trim().slice(0,2400):null;
  // A legacy STATE card may be hundreds of turns old. Never label it current.
  const legacyStateCandidate=coreLines.filter(s=>normalize(s.trim()).startsWith("state "+normalize(npcId)+" |")).map(s=>({text:s.trim().slice(0,1000),turn:Number(s.match(/\bT(\d+)/)?.[1]??0)})).sort((a,b)=>b.turn-a.turn).slice(0,1).map(s=>({...s,notCurrentProof:true}));
  const historicalRecall=[...index.recalls.values()].filter(r=>r.npcId===npcId).map(r=>({r,score:memoryMatch({sourceRef:r.sourceRef,summary:r.excerpt,knownBy:[npcId],episodeIndex:{categories:r.categories,importance:r.importance,tokens:[...new Set(r.cues.flatMap(cueTokens))],aliases:r.cues}},req.utterance)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score||b.r.importance-a.r.importance).slice(0,limit).map(({r})=>({...r,historicalRecord:true,notVerbatimDialogueUnlessQuoted:true}));
  const selectedHistorical=new Set(historicalRecall.map(r=>r.code+"|"+r.hash+"|"+r.start));
  const identityAnchors=[...index.recalls.values()].filter(r=>r.npcId===npcId&&!selectedHistorical.has(r.code+"|"+r.hash+"|"+r.start)).sort((a,b)=>b.importance-a.importance||chronological(b.sourceRef)-chronological(a.sourceRef)).slice(0,2).map(r=>({...r,historicalRecord:true,notVerbatimDialogueUnlessQuoted:true}));
  return {npcId,coreCandidate:core,legacyStateCandidate,memories,historicalRecall,identityAnchors,recentGmCandidates:recent,scheduleGmCandidates:schedule,actorDevelopment:[...profiles.values()].slice(-24),legacyCandidates:legacy};
 });
 const worlds=[...index.realities.values()];
 const mechanicalLatest=new Map<string,DocMechanicalChange>();
 for(const e of index.events.values())for(const change of e.mechanicalChanges??[])mechanicalLatest.set(change.key,change);
 const rank=req.rankCheck?checkDocumentRank(worlds,req.rankCheck):undefined;
 let mechanical:ReturnType<typeof evaluateMechanicGraph>|undefined;
 if(req.graph){
  let definition=req.graph.definition;
  if(req.graph.sourceCode!==undefined){
   check(req.graph.sourceCode==="04"&&!definition,"GRAPH_SOURCE_CONFLICT");
   const marker="RPG_MECHANIC_GRAPH_V1 | ";
   const rows=(index.docs.get("04")?.text??"").split(/\r?\n/u).map(s=>s.trim()).filter(s=>s.startsWith(marker));
   check(rows.length===1,"GRAPH_SOURCE_NOT_UNIQUE");
   definition=JSON.parse(rows[0].slice(marker.length)) as MechanicGraph;
  }
  check(definition,"GRAPH_DEFINITION_MISSING");
  mechanical=evaluateMechanicGraph(definition,req.graph.base,req.graph.equipped,req.graph.tags);
 }
 return {schema:"LAB_DOCUMENT_TURN_V2",readOnly:true,committed:false,gmOnly:true,notPlayerVisible:true,
  sourceMode:"GOOGLE_DOCUMENTS_ONLY",masterRevision:master.revision,masterRevisionKind:master.revisionKind??"google_revision",masterDocumentId:master.documentId,
  anchor:{...index.lastAnchor,excerpt:index.lastAnchor.excerpt.slice(-2400)},sourceRevisions:sources.map(({code,documentId,revision,revisionKind})=>({code,documentId,revision,revisionKind:revisionKind??"google_revision"})),
  actors,worldRealities:worlds,...(views?{heroPresentation:{identity:views.identity,current:[...views.effective.values()].filter(r=>r.code==="01"),gmOnly:true},documentViews:{readyForPlay:views.pending.length===0,pending:views.pending.slice(0,40).map(({code,key,sourceRef})=>({code,key,sourceRef})),pendingCount:views.pending.length,current:[...views.effective.values()].filter(r=>r.code!=="01"&&(r.code!=="06"&&r.code!=="07"||req.npcIds.some(n=>r.key.startsWith("npc."+n+".")))).slice(-30)}}:{}),recordedMechanicalChanges:[...mechanicalLatest.values()].slice(-48),unresolvedPointerCount:index.missing.length,unresolvedPointers:index.missing.slice(0,12),...(rank?{rank}:{}),...(mechanical?{mechanical}:{}),
  constraints:["Legacy source candidates are GM-only; verify ownership, chronology, and canon before narration.","Only active world realities apply. Preparation does not grant ranks, pay or access.","Core identity is not current state. Legacy state, recent and calendar candidates are GM-only historical evidence; do not make stale plans current without checking their source. Identity anchors remain in scene context even without a cue. No automatic NPC decisions."]};
}
export function checkDocumentRank(realities:DocReality[],req:{policyId:string;rank:string;requiredRank:string}){
 const r=realities.find(x=>x.id===req.policyId);
 if(!r||r.stage!=="active"||!r.policy)return {applicable:false,allowed:null,reason:"POLICY_NOT_ACTIVE"};
 const ranks=r.policy.ranks,a=ranks.indexOf(req.rank),b=ranks.indexOf(req.requiredRank);
 check(a>=0&&b>=0,"RANK_UNKNOWN");
 return {applicable:true,allowed:a>=b,policyRevision:r.revision,sourceRef:r.sourceRef};
}
/** A validated write plan only; caller applies the CAS append via native Docs.
 * Source revision and prior cursor bind the plan to the shared actual document. */
export function planDocumentTurnWrite(sources:DocumentSource[],expectedRevision:string,expectedPrevious:string,event:DocEvent,connectorRevision?:string,connectorRevisions?:Record<string,string>){
 const index=indexDocumentSources(sources),master=index.docs.get("08");
 check(master&&master.revision===expectedRevision&&index.lastAnchor?.sourceRef===expectedPrevious,"STALE_MASTER");
 const writeRevision=connectorRevision??(master.revisionKind==="content_digest"?undefined:master.revision);
 check(text(writeRevision,256)&&!writeRevision.startsWith("sha256:"),"CONNECTOR_REVISION_REQUIRED");
 validateDocEvent(event);
 const views=inspectViews(index.docs,index.events.values(),index.lastAnchor!.turn);
 check(!event.stateChanges?.length||views,"STATE_VIEWS_NOT_CONFIGURED");
 if(views){check(views.pending.length===0,"STATE_VIEWS_PENDING");verifyViewBefore(views,event);}
 const projections=views?projectionPlans(index.docs,views,eventViewRows(event),connectorRevisions):[];
 check(!index.events.has(event.sourceRef)&&!Array.from(index.records.values()).some(r=>r.sourceRef===event.sourceRef),"DUPLICATE_EVENT");
 check(event.sourceRef==="E"+(index.lastAnchor!.turn+1),"TURN_SEQUENCE");
 const previous=index.events.get(expectedPrevious);const before=previous?.time??index.lastAnchor?.time;check(before&&(elapsedLabMs(before,event.time)??-1)>=0,"CLOCK_REGRESSION_OR_UNKNOWN");
 const worlds=new Map(index.realities);
 for(const r of event.realities??[])applyReality(worlds,r,event.time,event.sourceRef);
 for(const use of event.rankUses??[]){const result=checkDocumentRank([...worlds.values()],use);check(result.applicable&&result.allowed===use.allowed,"RANK_DECISION");}
 const current=new Map<string,number>();for(const past of index.events.values())for(const delta of past.mechanicalChanges??[])current.set(delta.key,delta.after);
 for(const delta of event.mechanicalChanges??[])check(!current.has(delta.key)||current.get(delta.key)===delta.before,"MECHANICAL_BEFORE_MISMATCH:"+delta.key);
 for(const l of event.links??[]){const e=index.events.get(l.sourceRef);check(e?.observations.some(o=>o.npcId===l.npcId)||[...index.recalls.values()].some(r=>r.sourceRef===l.sourceRef&&r.npcId===l.npcId),"LINK_OWNERSHIP");}
 const line="\n"+eventMarker+JSON.stringify(event)+"\n";
 check(line.length<=16000,"EVENT_SIZE");
 const chunks:string[]=[];for(let offset=0;offset<line.length;){let end=Math.min(offset+3500,line.length);if(end<line.length&&/[\uD800-\uDBFF]/.test(line[end-1]))end--;chunks.push(line.slice(offset,end));offset=end;}
 return {schema:"LAB_DOCUMENT_WRITE_PLAN_V2",readOnly:true,committed:false,gmOnly:true,notPlayerVisible:true,
  documentId:master.documentId,sourceRef:event.sourceRef,sourceSnapshot:master.revision,connectorRevisionRequiresFreshMasterRead:connectorRevision!==undefined,writeControl:{requiredRevisionId:writeRevision},
  requests:chunks.map(text=>({insertText:{endOfSegmentLocation:master.tabId?{tabId:master.tabId}:{},text}})),...(views?{projectionPlans:projections,applyOrder:"08_FIRST_THEN_VIEWS",requiresProjectionReadback:true}:{})};
}
export function captureDocumentEpisode(source:string,selections:Parameters<typeof captureEpisodeSpans>[1],episode:Episode,knownBy:string[]){
 return validateEpisode({...episode,spans:captureEpisodeSpans(source,selections)},knownBy,knownBy);
}

/** Fetch a single original paragraph by its stable fingerprint, GM-only. */
export function lookupDocumentRecord(sources:DocumentSource[],code:string,hash:string){
 const index=indexDocumentSources(sources),r=index.records.get(code+"|"+hash);check(r,"RECORD_NOT_FOUND");
 check(r.text.length<=40000,"RECORD_TOO_LARGE");
 const parts:string[]=[];for(let i=0;i<r.text.length;){let end=Math.min(i+3500,r.text.length);if(end<r.text.length&&/[\uD800-\uDBFF]/.test(r.text[end-1]))end--;parts.push(r.text.slice(i,end));i=end;}
 return {schema:"LAB_DOCUMENT_SOURCE_V2",readOnly:true,committed:false,gmOnly:true,notPlayerVisible:true,code:r.code,sourceRef:r.sourceRef,hash:r.hash,parts,unverifiedOwnership:true};
}

/** Restore only missing current-state views after a partial multi-document save. */
export function planDocumentViewRepair(sources:DocumentSource[],expectedRevision:string,expectedPrevious:string,connectorRevisions?:Record<string,string>){
 const index=indexDocumentSources(sources),master=index.docs.get("08");
 check(master&&master.revision===expectedRevision&&index.lastAnchor?.sourceRef===expectedPrevious,"STALE_MASTER");
 const views=inspectViews(index.docs,index.events.values(),index.lastAnchor.turn);check(views,"STATE_VIEWS_NOT_CONFIGURED");
 return {schema:"LAB_DOCUMENT_VIEW_REPAIR_V1",readOnly:true,committed:false,gmOnly:true,notPlayerVisible:true,sourceRef:expectedPrevious,projectionPlans:projectionPlans(index.docs,views,views.pending,connectorRevisions),pendingCount:views.pending.length,requiresProjectionReadback:true};
}
