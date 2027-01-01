/** Current-state materializations in existing campaign documents. The master
 * journal is the single event record; a view stores only a field's latest value
 * and its originating turn. Google cannot atomically write multiple documents:
 * the master is written first, then each CAS-protected view. Missing views are
 * deterministically repairable from the committed journal without replaying XP. */
import type {DocEvent,DocumentSource} from "./document_journal.ts";
export const viewCodes=["01","02","03","04","05","06","07","10","11","12","13","14"] as const;
export type ViewCode=typeof viewCodes[number];
export type ViewValue=string|number|boolean|null;
export type DocStateChange={code:ViewCode;key:string;value:ViewValue;before?:ViewValue};
export type ViewRow={code:ViewCode;key:string;value:ViewValue;sourceRef:string};
const marker="RPG_STATE_VIEW_V1 | ";
const enable="RPG_MULTIDOC_V1 | ";
const heroMarker="RPG_HERO_PRESENTATION_V1 | ";
const key=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z][A-Za-z0-9_.:-]{0,179}$/.test(s)&&!["constructor","prototype","__proto__"].includes(s);
const val=(v:unknown):v is ViewValue=>v===null||typeof v==="boolean"||typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e12||typeof v==="string"&&v.length>0&&v.length<=1200;
function need(v:unknown,m:string):asserts v{if(!v)throw Error("LAB_DOC_VIEW_"+m);}
const address=(r:{code:string;key:string})=>r.code+"|"+r.key;
const rows=(d:DocumentSource,tag:string)=>d.text.split(/\r?\n/u).map(s=>s.trim()).filter(s=>s.startsWith(tag));
const isCode=(s:unknown):s is ViewCode=>viewCodes.includes(s as ViewCode);
export function validateStateChanges(changes:DocStateChange[]|undefined){
 const c=changes??[];need(Array.isArray(c)&&c.length<=32,"DELTAS");
 const seen=new Set<string>();for(const x of c){need(x&&isCode(x.code)&&key(x.key)&&val(x.value)&&(x.before===undefined||val(x.before))&&!seen.has(address(x)),"DELTA");seen.add(address(x));}
}
function mechanicCode(k:string):ViewCode{
 if(/^(skill|skills)\./i.test(k))return "04";
 if(/^(item|inventory|equipment)\./i.test(k))return "14";
 if(/^(rift|id|dungeonInstance)\./i.test(k))return "05";
 if(/^(finance|money|balance)\./i.test(k))return "10";
 return "02";
}
export function eventViewRows(event:DocEvent):ViewRow[]{
 const list:ViewRow[]=[];const add=(code:ViewCode,key:string,value:ViewValue)=>list.push({code,key,value,sourceRef:event.sourceRef});
 for(const o of event.observations)add("06","npc."+o.npcId+".lastObservation",event.sourceRef);
 for(const a of event.actorChanges??[])add(["schedule","commitment"].includes(a.axis)?"07":"06","npc."+a.npcId+"."+a.axis+"."+a.key,a.value);
 for(const m of event.mechanicalChanges??[])add(mechanicCode(m.key),m.key,m.after);
 for(const r of event.realities??[])add("11","reality."+r.id+".stage",r.stage);
 for(const c of event.stateChanges??[])add(c.code,c.key,c.value);
 const unique=new Set<string>();for(const r of list){need(key(r.key)&&val(r.value)&&!unique.has(address(r)),"OUTPUT_KEY_COLLISION:"+address(r));unique.add(address(r));}
 return list;
}
export function inspectViews(docs:Map<string,DocumentSource>,events:Iterable<DocEvent>,anchorTurn:number){
 const master=docs.get("08");if(!master)return null;
 const config=rows(master,enable);if(!config.length)return null;
 need(config.length===1,"CONFIG_DUPLICATE");const cfg=JSON.parse(config[0].slice(enable.length));
 need(cfg?.version===1&&Array.isArray(cfg.requiredSources)&&cfg.requiredSources.length===15&&new Set(cfg.requiredSources).size===15&&cfg.requiredSources.every((code:unknown)=>typeof code==="string"&&/^(0[0-9]|1[0-4])$/.test(code)),"CONFIG");
 for(const code of cfg.requiredSources)need(docs.has(code),"SOURCE_REQUIRED:"+code);
 const hero=docs.get("01")!,profile=rows(hero,heroMarker);need(profile.length===1,"HERO_PRESENTATION_REQUIRED");
 const identity=JSON.parse(profile[0].slice(heroMarker.length));need(identity&&typeof identity==="object"&&!Array.isArray(identity)&&Object.keys(identity).length<=12&&Object.entries(identity).every(([k,v])=>key(k)&&typeof v==="string"&&val(v)),"HERO_PRESENTATION");
 const current=new Map<string,{row:ViewRow;raw:string}>();
 for(const [code,d] of docs){
  for(const raw of rows(d,marker)){
   need(isCode(code),"WRONG_DOCUMENT");const v=JSON.parse(raw.slice(marker.length));
   need(v&&key(v.key)&&val(v.value)&&key(v.sourceRef)&&/^E\d+$/i.test(v.sourceRef)&&Number(v.sourceRef.slice(1))<=anchorTurn,"ROW");
   const row={...v,code} as ViewRow;need(!current.has(address(row)),"DUPLICATE:"+address(row));current.set(address(row),{row,raw});
  }
 }
 const expected=new Map<string,ViewRow>();
 for(const e of events)for(const r of eventViewRows(e))expected.set(address(r),r);
 // A view whose latest committed update has been missed is visibly stale.
 const pending:ViewRow[]=[];for(const [k,r] of expected){const actual=current.get(k)?.row;if(actual)need(Number(actual.sourceRef.slice(1))<=Number(r.sourceRef.slice(1)),"NEWER_VIEW_CONFLICT:"+k);if(!actual||actual.value!==r.value||actual.sourceRef!==r.sourceRef)pending.push(r);}
 const heroKeys=["hero.form","hero.equipmentVisibility","hero.auraMode","hero.posture","hero.location","hero.activeContact"];
 for(const k of heroKeys)need(current.has("01|"+k)||expected.has("01|"+k),"HERO_FIELD_REQUIRED:"+k);
 const effective=new Map([...current].map(([k,v])=>[k,v.row]));for(const [k,r] of expected)effective.set(k,r);
 return {identity,current,expected,effective,pending};
}
export function projectionPlans(docs:Map<string,DocumentSource>,views:NonNullable<ReturnType<typeof inspectViews>>,changes:ViewRow[],connectorRevisions:Record<string,string>={}){
 const byCode=new Map<string,ViewRow[]>();for(const r of changes){const x=byCode.get(r.code)??[];x.push(r);byCode.set(r.code,x);}
 return [...byCode].map(([code,updates])=>{
  const d=docs.get(code);need(d,"SOURCE_REQUIRED:"+code);
  const revision=connectorRevisions[code]??(d.revisionKind==="content_digest"?undefined:d.revision);
  need(typeof revision==="string"&&revision.length>0&&revision.length<=256&&!revision.startsWith("sha256:"),"CONNECTOR_REVISION_REQUIRED:"+code);
  const requests=updates.map(r=>{
   const old=views.current.get(address(r));
   const replacement=marker+JSON.stringify({key:r.key,value:r.value,sourceRef:r.sourceRef});
   return old?{replaceAllText:{containsText:{text:old.raw,matchCase:true},replaceText:replacement,...(d.tabId?{tabsCriteria:{tabIds:[d.tabId]}}:{})}}:{insertText:{endOfSegmentLocation:d.tabId?{tabId:d.tabId}:{},text:"\n"+replacement+"\n"}};
  });
  return {code,documentId:d.documentId,sourceSnapshot:d.revision,writeControl:{requiredRevisionId:revision},requests,verify:updates.map(({key,sourceRef})=>({key,sourceRef}))};
 });
}
export function verifyViewBefore(views:NonNullable<ReturnType<typeof inspectViews>>,event:DocEvent){
 for(const c of event.stateChanges??[]){
  const old=views.effective.get(address(c));
  if(old)need(c.before!==undefined&&c.before===old.value,"BEFORE_MISMATCH:"+address(c));
  else need(c.before===undefined,"UNESTABLISHED_BEFORE:"+address(c));
 }
}
