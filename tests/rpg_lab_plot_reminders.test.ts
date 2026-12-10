import test from "node:test";
import assert from "node:assert/strict";
import {buildDanmachiStoryArcs} from "../src/rpg_lab_v1/danmachi_story_arcs.ts";
import {previewLabPlotReminders} from "../src/rpg_lab_v1/plot_reminders.ts";
import {previewLabStoryPaths} from "../src/rpg_lab_v1/story_consequences.ts";
import type {LabPack} from "../src/rpg_lab_v1/engine.ts";
import type {LabSession} from "../src/rpg_lab_v1/session.ts";
const pack:LabPack={schema:"RPG_LAB_PACK_V1",projectId:"chronos_test",worldId:"danmachi.orario",
 formulas:{},resources:{},lootTables:{},prices:{},economy:{taxRate:0},locations:{},npcProfiles:{},
 progression:{},storyArcs:buildDanmachiStoryArcs()};
const fresh=():LabSession=>({schema:"RPG_LAB_SESSION_V1",projectId:pack.projectId,sessionId:"test_chronos",
 gameClock:"D1 20:09",player:{resources:{},stats:{},inventory:{}},discovered:[],npcs:{},events:[]});
const flag=(at="D1 20:09")=>({value:true,sourceRef:"confirmed",at,revision:1});
test("festival preparation is visible to GM on D1; not a committed event",()=>{
 const s=fresh(),before=structuredClone(s);
 const p=previewLabPlotReminders(pack,s);
 assert.equal(p.gmOnly,true);
 assert.equal(p.committed,false);
 assert.equal(p.calendarReminders.find(x=>x.id==="monsterphilia")?.phase,"preparation");
 assert.equal(p.calendarReminders.find(x=>x.id==="monsterphilia")?.targetDay,5);
 assert.equal(p.calendarReminders.find(x=>x.id==="hestia_weapon")?.targetDay,2);
 assert.equal(p.calendarReminders.some(x=>x.id==="lili_contact"),false);
 assert.deepEqual(s,before);
 assert.equal(previewLabStoryPaths(pack,s).plotReminders.schema,"RPG_LAB_CHRONOS_V1");
});
test("time skips, causal blocks and cancelled routes",()=>{
 const s=fresh();
 let p=previewLabPlotReminders(pack,s,7*1440);
 assert.equal(p.calendarReminders.find(x=>x.id==="monsterphilia")?.crossedTarget,true);
 assert.deepEqual(p.calendarReminders.find(x=>x.id==="silverback_crisis")?.missingPrerequisites,["monsterphilia.started"]);
 s.storyState={flags:{"monsterphilia.started":flag("D5 09:00"),"chronos.festival_violas.cancelled":flag()},arcs:{},techniques:{}};
 p=previewLabPlotReminders(pack,s,7*1440);
 assert.equal(p.calendarReminders.some(x=>x.id==="monsterphilia"||x.id==="festival_violas"),false);
 assert.equal(p.calendarReminders.find(x=>x.id==="silverback_crisis")?.missingPrerequisites.length,0);
 assert.equal(p.calendarReminders.find(x=>x.id==="silverback_crisis")?.phase,"overdue_review");
});
test("explicit clock anchor and unrelated world isolation",()=>{
 const s=fresh();s.gameClock="D11 08:00";
 s.storyState={flags:{"chronos.anchor.first_minotaur":flag("D10 09:00")},arcs:{},techniques:{}};
 assert.equal(previewLabPlotReminders(pack,s).calendarReminders.find(x=>x.id==="monsterphilia")?.targetDay,15);
 assert.equal(previewLabPlotReminders({...pack,worldId:"other"},s).calendarReminders.length,0);
 assert.equal(previewLabPlotReminders(pack,{...s,gameClock:"unknown"}).calendarReminders.length,0);
});
