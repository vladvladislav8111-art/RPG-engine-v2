/** CHRONOS: private GM prompts, not scheduled events or player knowledge.
 * Calendar dates are a baseline for the canonical opening, never an outcome.
 * No timers, automatic flags, NPC knowledge, forced encounters or state writes. */
import type {LabPack} from "./engine.ts";
import type {LabSession} from "./session.ts";
const DAY=1440;
type Anchor={id:string;arcId:string;day:number;leadDays:number;owners:string[];
 preparation:string;publicCues:string;privateHinge:string;completionFlags?:string[];
 previous?:string[]};
const opening:Anchor[]=[
 {id:"hestia_weapon",arcId:"silverback",day:2,leadDays:1,owners:["npc.hestia","npc.hephaestus","npc.bell"],
  preparation:"Check Bell's actual progress and Hestia's motive to ask Hephaestus for equipment.",
  publicCues:"Hestia's absence or changed routine only if actually observed.",
  privateHinge:"Request, acceptance and manufacture require separate causal decisions; no automatic weapon or debt.",
  completionFlags:["chronos.hestia_weapon.resolved"]},
 {id:"monsterphilia",arcId:"silverback",day:5,leadDays:4,owners:["npc.ganesha","npc.loki","npc.freya"],
  preparation:"Ganesha Familia, handlers, arena, containment, transport, guards and city announcements; establish actual preparations.",
  publicCues:"Posters, street stalls, rumors of the festival, visible transport or patrols only when witnessed.",
  privateHinge:"Confirm opening independently of player presence. Freya's plans and any escape depend on current motives and security; do not force them.",
  completionFlags:["monsterphilia.started"]},
 {id:"silverback_crisis",arcId:"silverback",day:5,leadDays:1,owners:["npc.ganesha","npc.freya","npc.bell","npc.hestia"],
  preparation:"Review containment, motives, location and available responders. Keep private intentions separate.",
  publicCues:"Only actual disturbances, calls for help or visible danger.",
  privateHinge:"If the festival opens, resolve any escape or its prevention and Bell's actual choices. No guaranteed victory, injury or XP.",
  completionFlags:["bell.won_silverback","silverback.saved_by_player"],previous:["monsterphilia.started"]},
 {id:"festival_violas",arcId:"sword.oratoria",day:5,leadDays:2,owners:["npc.loki","npc.ais","npc.tiona","npc.tione","npc.lefiya"],
  preparation:"Check Loki Familia movements, festival duty and the independent plant-monster threat.",
  publicCues:"Only observable crowd movement, reports or actual incidents.",
  privateHinge:"Parallel Sword Oratoria thread. The threat may change or be prevented; no forced encounter.",
  previous:["monsterphilia.started"]},
 {id:"ais_weapon_retrieval",arcId:"sword.oratoria",day:6,leadDays:2,owners:["npc.ais"],
  preparation:"Review Ais's weapon condition, commission and actual availability.",
  publicCues:"Travel to a workshop or ordinary plans if shared.",
  privateHinge:"Retrieval is conditional on the real state of the weapon and commission."},
 {id:"rivira_investigation",arcId:"sword.oratoria",day:7,leadDays:2,owners:["npc.finn","npc.riveria","npc.ais"],
  preparation:"Check Familia resources, expedition plans and whether any Rivira incident actually occurred.",
  publicCues:"Expedition preparations and source-traced reports.",
  privateHinge:"Hashana/Revis and subsequent investigations are causal threads, not mandatory events."},
 {id:"lili_contact",arcId:"lili.and.soma",day:10,leadDays:3,owners:["npc.bell","npc.eina","npc.lili"],
  preparation:"Review Bell's actual route, equipment and need for a supporter; Lili has her own plans.",
  publicCues:"Supporter activity, shop visits or witnessed meetings.",
  privateHinge:"Do not force meeting, theft, loyalty or rescue.",completionFlags:["bell.met_lili"]},
 {id:"grimoire",arcId:"freya.goddess",day:17,leadDays:3,owners:["npc.freya","npc.bell","npc.syr"],
  preparation:"Check whether the underlying motive and opportunity for a grimoire still exist.",
  publicCues:"A book only if genuinely placed and discovered.",
  privateHinge:"No automatic spell acquisition or divine interest."},
 {id:"ais_rank_and_24f",arcId:"sword.oratoria",day:19,leadDays:5,owners:["npc.ais","npc.riveria","npc.fels","npc.hermes"],
  preparation:"Track Ais's expedition, actual excelia and the independent 24th-floor threat.",
  publicCues:"Confirmed return, rank notice or mission only via actual channels.",
  privateHinge:"Rank up and expedition outcome require earned progress and confirmed decisions."},
 {id:"bell_training",arcId:"bell.minotaur",day:23,leadDays:3,owners:["npc.bell","npc.ais"],
  preparation:"Review actual friendship, training request, availability and consent.",
  publicCues:"Training only if agreed and witnessed.",
  privateHinge:"Do not grant a mentor, technique or Falna progress automatically."},
 {id:"minotaur_and_expedition",arcId:"bell.minotaur",day:30,leadDays:5,owners:["npc.bell","npc.finn","npc.ais","npc.ottar"],
  preparation:"Review Bell's progression and the independent Loki/Hephaestus expedition preparations.",
  publicCues:"Departure preparations, equipment and confirmed reports.",
  privateHinge:"Approximate original milestone; actual readiness and antagonist decisions govern the encounter."},
];
const minute=(s:string):number|null=>{
 const m=/^(?:D\s*|Day\s+|День\s+)(\d+)\s*,?\s+(\d\d):(\d\d)$/iu.exec(s);
 if(!m)return null;
 const d=Number(m[1]),h=Number(m[2]),n=Number(m[3]);
 return Number.isSafeInteger(d)&&d>=0&&d<=100000&&h<24&&n<60?d*DAY+h*60+n:null;
};
export function previewLabPlotReminders(pack:LabPack,session:LabSession,toMinute?:number){
 const now=minute(session.gameClock);
 const end=toMinute??now;
 const flags=session.storyState?.flags??{},arcs=session.storyState?.arcs??{};
 const isDanmachi=pack.worldId==="danmachi.orario";
 const explicit=flags["chronos.anchor.first_minotaur"]??flags["bell.first_minotaur"];
 const observedAnchor=explicit?.value===true?minute(explicit.at):null;
 const baselineAnchor=pack.storyArcs?.["orario.arrival"]?.canonAnchor.includes("день 0")?0:null;
 const anchor=observedAnchor!==null?Math.floor(observedAnchor/DAY)*DAY:baselineAnchor;
 const usable=isDanmachi&&anchor!==null&&now!==null&&end!==null&&Number.isSafeInteger(end)&&end>=now;
 const reminders=usable?opening.flatMap(a=>{
  if(!pack.storyArcs?.[a.arcId])return [];
  const f=(suffix:string)=>flags["chronos."+a.id+"."+suffix]?.value===true;
  if(f("resolved")||f("cancelled")||f("deferred")||
   (a.completionFlags??[]).some(id=>flags[id]?.value===true)||
   ["resolved","diverged"].includes(arcs[a.arcId]?.phase??""))return [];
  const target=anchor+a.day*DAY,prepare=target-a.leadDays*DAY;
  if(end<prepare)return [];
  const missing=(a.previous??[]).filter(id=>flags[id]?.value!==true);
  const phase=end>=target?(end>=target+DAY?"overdue_review":"due_review"):"preparation";
  return [{...a,targetDay:Math.floor(target/DAY),prepareDay:Math.floor(prepare/DAY),
   phase,alreadyPrepared:f("prepared"),crossedTarget:now<target&&end>=target,
   missingPrerequisites:missing,canResolveOnlyAfterPrerequisites:missing.length>0,
   ownerNpcIdsPresent:a.owners.filter(id=>Object.prototype.hasOwnProperty.call(pack.npcProfiles,id)),
   gmOnly:true,confirmedEvent:false,source:"DanMachi DM1–3 / SO1–4 relative chronology (secondary reference)"}];
 }):[];
 // Conditional long-term engines: review only an activated arc or one with
 // an actually confirmed prerequisite, not all distant canon on every turn.
 const conditional=Object.entries(pack.storyArcs??{}).flatMap(([id,def])=>{
  if(!arcs[id]&&!def.beats.some(b=>(b.requiresFlags??[]).some(f=>flags[f]?.value===true)))return [];
  if(["resolved","diverged"].includes(arcs[id]?.phase??""))return [];
  const completed=new Set(arcs[id]?.completedBeats??[]);
  return def.beats.filter(b=>!completed.has(b.beatId)&&
   !(b.blocksFlags??[]).some(f=>flags[f]?.value===true)).map(b=>({
    arcId:id,beatId:b.beatId,question:b.dramaticQuestion,
    missingPrerequisites:(b.requiresFlags??[]).filter(f=>flags[f]?.value!==true),
    requiredTechnique:b.requiresTechnique??null,gmOnly:true,confirmedEvent:false}));
 });
 return {schema:"RPG_LAB_CHRONOS_V1",projectId:session.projectId,sessionId:session.sessionId,
  gmOnly:true,notPlayerVisible:true,readOnly:true,committed:false,automaticEvents:false,
  anchorSource:observedAnchor!==null?"confirmed_first_minotaur_flag":baselineAnchor===0?"canonical_D0_baseline_unverified":"unknown",
  fromMinute:now,toMinute:end,calendarReminders:reminders,conditionalReminders:conditional,
  instruction:"Review every game post and crossed game-time interval, independently of player location. Use confirmed story flags/events and actual NPC decisions; schedule/defer/cancel only with causal evidence. No forced canon, no retrospective invented witnesses."};
}
