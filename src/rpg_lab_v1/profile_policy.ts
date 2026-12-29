import {somniaIdentity,somniaAssessment} from "./somnia_npc_policy.ts";
import {isSomnia} from "./somnia_state.ts";
/** Versioned, generic NPC policy. Only source-grounded administrative work
 * is authorized by default; no new powers, successful attacks, knowledge,
 * romance or invented physical outcomes. World packs may add bespoke rules.
 */
import type {LabPack,LabNpc} from "./engine.ts";
import type {LabSession,LabMemory} from "./session.ts";
import type {LabWorldEvidence} from "./world_evidence.ts";
import type {LabProjectStatus,LabNpcDecisionStance} from "./living_world.ts";
import {memoryOrigin} from "./npc_memory_archive.ts";
import {labClockMinute} from "./game_clock.ts";
export const PROFILE_POLICY_VERSION="profile_v1";
export const PROFILE_REPORT_DELAY=15;
const words=(s:string)=>new Set((s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu)??[]).map(x=>x.slice(0,5)));
const hash=(s:string)=>{let a=2166136261,b=3812015801;for(let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619)>>>0;b=Math.imul(b^s.charCodeAt(i),2246822519)>>>0;}return a.toString(16).padStart(8,"0")+b.toString(16).padStart(8,"0");};
export function profileReportId(speaker:string,listener:string){return "policy.report."+hash(speaker+"|"+listener);}
export function configuredProfileReport(pack:LabPack,speaker:string,listener:string,routeId:string){
 const a=somniaIdentity(pack,speaker),b=somniaIdentity(pack,listener);
 return pack.autonomyRules?.profilePolicy===PROFILE_POLICY_VERSION&&speaker!==listener&&!!a?.faction&&a.faction===b?.faction&&routeId===profileReportId(speaker,listener);
}
export function profileInterest(profile:LabNpc,fact:LabWorldEvidence,memory:LabMemory){
 const perceived=memory.perceivedFact??memory.summary;
 const intent=words([...profile.goals,...(profile.habitualLogic?.priorities??[])].join(" "));
 // Both the actor's actual perception and ledger must support the topic.
 const subject=words(fact.statement+" "+fact.scope),known=words(perceived);
 return [...intent].some(w=>subject.has(w)&&known.has(w));
}
export function profileStance(profile:LabNpc,reported:boolean):LabNpcDecisionStance{
 const traits=[...profile.traits,...(profile.habitualLogic?.priorities??[])].join(" ").toLowerCase();
 if(reported||/cautio|skeptic|осторож|расчёт|скепти/.test(traits))return "defer";
 if(/confront|aggress|challenge|агресс|решитель|вызов/.test(traits))return "challenge";
 return "approach";
}
export function profileAssessment(pack:LabPack,session:LabSession,npcId:string,facts:LabWorldEvidence[],memories:LabMemory[],to:number){
 const profile=somniaIdentity(pack,npcId),state=session.npcs[npcId];
 const custom=somniaAssessment(pack,session,npcId,facts,memories,to);if(custom)return custom;
 if(isSomnia(pack)&&profile!==pack.npcProfiles[npcId])return null;
 if(!profile?.goals.length||!state)return null;
 const last=state.decisions?.["policy.assess"]?.madeAtMinute??-1;
 const obsolete=new Set(facts.flatMap(f=>f.supersedesFactId?[f.supersedesFactId]:[]));
 const signals=new Map<string,{memory:LabMemory;fact:LabWorldEvidence;score:number}>();
 for(const fact of facts){
  if(obsolete.has(fact.factId)||fact.level!=="established"||fact.significance==="routine")continue;
  const memory=memories.find(m=>memoryOrigin(m)===fact.sourceRef&&m.knownBy.includes(npcId)&&
   !["disproved","doubted"].includes(m.confidence??"")&&profileInterest(profile,fact,m));
  if(!memory)continue;
  const learned=labClockMinute(memory.learnedAt);
  if(learned===null||learned<=last||learned+1>to)continue;
  const score=fact.significance==="transformative"?3:1;
  if((signals.get(fact.sourceRef)?.score??0)<score)signals.set(fact.sourceRef,{memory,fact,score});
 }
 const selected=[...signals.values()].sort((a,b)=>b.score-a.score||a.fact.factId.localeCompare(b.fact.factId)).slice(0,12);
 if(selected.reduce((n,x)=>n+x.score,0)<3)return null;
 const origin=selected.map(x=>x.fact.sourceRef).sort().join("|");
 const reported=selected.some(x=>["report","rumor","deduction"].includes(x.memory.channel??""));
 return {id:"policy.case."+hash(npcId+"|"+origin),stance:profileStance(profile,reported),
  evidenceRefs:[...new Set(selected.map(x=>x.memory.sourceRef))],
  title:"Source-grounded assessment",reviewMinutes:30,action:"Open source-grounded assessment",outcome:reported?"An assessment docket was opened. Reports remain unverified.":"An assessment docket was opened from personally observed evidence."};
}
export function profileProjectRule(projectId:string,stage:string,status:LabProjectStatus){
 if(!projectId.startsWith("policy.case."))return undefined;
 if(stage==="policy.opened"&&status==="accepted")return {projectId,fromStage:stage,toStage:"policy.reviewed",status:"active" as const,
  action:"Review attributed evidence",outcome:"The actor reviewed the recorded sources and separated observations from unverified reports.",nextReviewMinutes:60};
 if(stage==="policy.reviewed"&&status==="active")return {projectId,fromStage:stage,toStage:"policy.closed",status:"completed" as const,
  action:"File assessment",outcome:"The source-bound assessment was filed. No new external facts or successful physical outcome were asserted."};
 return undefined;
}
/** Administrative routine is actually recorded, not silently 'assumed'.
 * A long jump coalesces due reviews into a single auditable interval. */
export function profileRoutine(pack:LabPack,session:LabSession,npcId:string,to:number){
 const p=somniaIdentity(pack,npcId);if(!p?.goals.length)return null;
 const previous=labClockMinute(session.gameClock);if(previous===null)return null;
 const prior=session.npcs[npcId]?.decisions?.["policy.routine"]?.madeAtMinute??session.profilePolicyEpochMinute??previous;
 const offset=480+(parseInt(hash(npcId).slice(0,8),16)%480);
 const lastDay=Math.floor((prior-offset)/1440),day=Math.floor((to-offset)/1440);
 if(day<=lastDay)return null;
 const goal=(session.npcs[npcId]?.currentGoal??p.goals[day%p.goals.length]).slice(0,240);
 return {count:day-lastDay,goal,day};
}
