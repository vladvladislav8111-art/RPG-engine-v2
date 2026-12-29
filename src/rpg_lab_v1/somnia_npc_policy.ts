import {buildDanmachiCanonCast} from "./danmachi_cast.ts";
/** Distinct actor objectives, sources and proportionate administrative reactions.
 * Scope: the Somnia pack only; never grant omniscience or forced outcomes. */
import type {LabPack,LabNpc} from "./engine.ts";
import type {LabSession,LabMemory} from "./session.ts";
import type {LabWorldEvidence} from "./world_evidence.ts";
import type {LabNpcDecisionStance} from "./living_world.ts";
import {labClockMinute} from "./game_clock.ts";
import {isSomnia} from "./somnia_state.ts";
type Role={faction:string;goal:string;terms:RegExp;action:string;outcome:string;stance:LabNpcDecisionStance};
const equipment=/снаряж|артефакт|кузне|ремесл|книг|катализатор|предмет|изготов|материал/i;
const power=/маг|ман[аыоуе]|песноп|фальн|разлом|пространств|голиаф|джаггернаут|оруж|длан|бой|спарринг|этаж|камн|монстр|подземел/i;
const threat=/подземел|этаж|голиаф|джаггернаут|монстр|разлом|пространств|камн|фальн|угроз|песноп|маг|уничтож|бой|опасн|добыч/i;
const all=new RegExp(equipment.source+"|"+power.source,"i");
const roles:Record<string,Role>={
 "NPC-LOKI":{faction:"Семья Локи",goal:"Защищать детей и интересы Семьи, оценивать исключительные возможности и сохранять собственное любопытство.",terms:all,action:"Сопоставить последствия для Семьи",outcome:"Локи определяет, что следует обсудить с руководством семьи и что хочется проверить лично; не обещает вступления, сделки или раскрытия секретов.",stance:"approach"},
 "NPC-FINN":{faction:"Семья Локи",goal:"Оценивать стратегический риск, возможности добровольного сотрудничества и безопасность семьи.",terms:all,action:"Оценить стратегическое значение",outcome:"Финн сопоставляет потенциал, риски и независимые источники; намечает закрытое обсуждение, без решения за Сомнию.",stance:"defer"},
 "NPC-RIVERIA":{faction:"Семья Локи",goal:"Исследовать принципы неизвестной магии, соблюдая безопасность и самостоятельность.",terms:power,action:"Систематизировать магические наблюдения",outcome:"Риверия выделяет наблюдаемые различия в магии и вопросы для добровольной проверки; скрытые параметры остаются неизвестны.",stance:"approach"},
 "NPC-GARETH":{faction:"Семья Локи",goal:"Обеспечивать безопасность детей семьи, проверять практическую надёжность техники и снаряжения.",terms:all,action:"Оценить практический риск",outcome:"Гарет формирует перечень условий безопасного испытания и применения; активный эффект или победа без проверки не утверждаются.",stance:"defer"},
 "NPC-EINA":{faction:"Гильдия",goal:"Защищать авантюристов, проверять риски и передавать сведения по служебным правилам.",terms:threat,action:"Сверить регистрационные и безопасностные вопросы",outcome:"Эйна отделяет доступные служебные сведения от приватной информации и готовит вопросы; не выдаёт чужое досье.",stance:"defer"},
 "NPC-MISHA":{faction:"Гильдия",goal:"Вести работу Гильдии, помогать коллегам, не нарушая служебную конфиденциальность.",terms:threat,action:"Выделить служебные вопросы",outcome:"Миша отмечает доступные вопросы для Гильдии; не разглашает личные данные.",stance:"defer"},
 "NPC-OURANOS":{faction:"Гильдия",goal:"Защищать устойчивость Орарио и Подземелья, разрешая исключительные угрозы через доверенных посредников.",terms:threat,action:"Оценить риск для стабильности города",outcome:"Уран определяет необходимость конфиденциальной проверки и контакта через доверенный канал; не утверждает катастрофу и не покидает святилище автоматически.",stance:"defer"},
 "NPC-FELS":{faction:"Гильдия",goal:"Проверять реальные аномалии Подземелья, изучать неизвестные эффекты и охранять тайные операции.",terms:all,action:"Сопоставить данные об аномалии",outcome:"Фелс определяет вопросы для проверки и сопоставления рапорта; не считает слух доказанным эффектом.",stance:"defer"},
 "NPC-FREYA":{faction:"Семья Фреи",goal:"Искать интересные души, оценивать независимые возможности и действовать исходя из собственных желаний.",terms:all,action:"Оценить значимость необычного авантюриста",outcome:"Фрея отделяет лично известные впечатления от донесений и определяет, что хотела бы выяснить; не получает чужие тайны или автоматическую власть над героем.",stance:"approach"},
 "NPC-OTTAR":{faction:"Семья Фреи",goal:"Защищать Фрею и интересы семьи, давать взвешенную оценку силы и угроз.",terms:threat,action:"Оценить боевой риск",outcome:"Оттар выделяет реально наблюдавшиеся возможности и неизвестные условия; не объявляет исход боя заранее.",stance:"defer"},
 "NPC-HEPHAESTUS":{faction:"Семья Гефест",goal:"Поддерживать достоинство мастеров, изучать редкие технологии и оценивать реальные изделия.",terms:equipment,action:"Оценить необычное изделие",outcome:"Гефест выделяет вопросы технологии и качества, ищет законный добровольный способ осмотра; не присваивает рецепт или изделие.",stance:"approach"},
 "NPC-TSUBAKI":{faction:"Семья Гефест",goal:"Испытывать и совершенствовать ремесленные технологии и изделия.",terms:equipment,action:"Подготовить вопросы для ремесленного испытания",outcome:"Цубаки составляет перечень практических проверок и ограничений; не заявляет результат без работы.",stance:"approach"},
 "NPC-HERMES":{faction:"Семья Гермеса",goal:"Собирать и сопоставлять доступные сведения, оценивать возможности и риски для собственных планов.",terms:all,action:"Сопоставить доступные сообщения",outcome:"Гермес решает, какие открытые сведения требуют проверки и через кого можно предложить контакт; не получает приватные сведения автоматически.",stance:"approach"},
 "NPC-ASFI":{faction:"Семья Гермеса",goal:"Защищать команду, проверять технические и практические последствия поручений.",terms:all,action:"Оценить осуществимость и безопасность",outcome:"Асфи выделяет проверяемые условия и возможные риски; не выполняет чужое поручение без основания.",stance:"defer"},
 "NPC-GANESHA":{faction:"Семья Ганеши",goal:"Поддерживать общественный порядок и беречь жителей Орарио.",terms:threat,action:"Оценить последствия для общественного порядка",outcome:"Ганеша выделяет вопросы безопасности жителей, не объявляя непроверенные слухи чрезвычайной ситуацией.",stance:"defer"},
 "NPC-SHAKTI":{faction:"Семья Ганеши",goal:"Защищать население, обеспечивать порядок и безопасность подчинённых.",terms:threat,action:"Определить требования безопасности",outcome:"Шакти отделяет реальный риск от сообщений и составляет вопросы для проверки; не начинает неподтверждённое преследование.",stance:"defer"}
};
// Imported fallback profiles whose source descriptions are authoritative
// but whose "goals" field was accidentally populated with a GM limitation.
const sourceGoals:Record<string,string[]>={
 "NPC-BELL":["Стать героем, развиваться как авантюрист и помогать людям."],
 "NPC-FILVIS":["Сохранять самостоятельность и личные границы, справляться с пережитой травмой и обязательствами."],
 "NPC-HARUHIME":["Обрести достоинство и свободу, сохранить свои мечты и человечность."],
 "NPC-LILI":["Обрести безопасность и свободу, не позволять использовать себя, сохранять самостоятельность."],
 "NPC-NARVI":["Участвовать в экспедициях и сохранять безопасность товарищей."],
 "NPC-ELFY":["Развивать магию, поддерживать товарищей семьи и собственные занятия."],
 "NPC-CRUZ":["Выполнять задачи отряда Рауля и заботиться о безопасности группы."],
 "NPC-CHANDRA":["Сохранять самостоятельность и действовать практично в условиях Семьи Сомы."],
 "NPC-ROYMANN":["Сохранять положение в Гильдии и административный контроль."],
 "NPC-BORS":["Сохранять порядок и прибыль Ривиры, вести подземную торговлю."],
 "NPC-LUVIS":["Развиваться как авантюрист, отстаивать достоинство и добиваться внимания Эйны."],
 "NPC-DORMUL":["Выполнять задания авантюриста, развивать силу и добиваться внимания Эйны."],
 "NPC-ALFRIK":["Поддерживать слаженность братьев и выполнять поручения Фреи."],
 "NPC-GOIBNIU":["Поддерживать мастерскую, качество изделий и удовлетворять обоснованные запросы клиентов."],
 "NPC-LULUNE":["Выполнять задания семьи, составлять карты, заботиться о собственной выгоде и безопасности."],
 "NPC-FALGAR":["Выполнять задачи Семьи Гермеса и поддерживать безопасность товарищей."],
 "NPC-AMID":["Лечить пациентов, защищать их жизнь и работать профессионально."],
 "NPC-LENA":["Самостоятельно развиваться как амазонка, поддерживать Айшу и отстаивать собственные желания."],
 "NPC-SAMIRA":["Сохранять свои позиции в Семье Иштар и выполнять боевые обязанности."],
 "NPC-TAMMUZ":["Выполнять собственные обязанности и учитывать зависимость от Иштар."],
 "NPC-HASHANA":["Выполнять обязанности авантюриста Семьи Ганеши."],
 "NPC-NJORD":["Поддерживать рыболовство и морские промыслы, интересы своей семьи."],
 "NPC-DEMETER":["Заботиться о земле, урожае, снабжении и благополучии своей семьи."],
 "NPC-GRAN":["Преследовать интересы своей семьи в пределах подтверждённых поручений."],
 "NPC-VALLETTA":["Преследовать собственные интересы и личные счёты."],
 "NPC-REVISS":["Сохранять собственную силу и действовать исходя из личных интересов."],
 "NPC-THANATOS":["Действовать исходя из собственных интересов и отношения к жизни и смерти."],
 "NPC-BARCA":["Сохранять собственные интересы, связанные с наследием Дедала."],
 "NPC-MARIE":["Беречь собственную безопасность и искать доброжелательное общение."],
 "NPC-ASTREA":["Следовать справедливости и защищать право людей на собственный выбор."],
 "NPC-ZEUS":["Интересоваться судьбами героев и сохранять собственную свободу действий."],
 "NPC-HERA":["Сохранять достоинство и собственные интересы, связанные с прошлым великой семьи."],
 "NPC-ARES":["Преследовать военные и политические интересы Ракии."],
 "NPC-OC-001":["Поддерживать порядок и безопасность прохода через городские ворота."],
 "NPC-OC-002":["Сохранять порядок и тишину в доме, надёжные отношения с арендаторами и своевременную оплату."],
 "NPC-OC-003":["Развиваться в швейном ремесле и изучать красивые необычные вещи."],
 "NPC-OC-004":["Вести работу приёмной Гильдии, следить за порядком и безопасными исключениями."],
 "NPC-OC-005":["Развивать ремесло, выполнять реальные заказы и обеспечивать качество и разумную стоимость."],
};
let canonCast:Record<string,LabNpc>|undefined;
export function somniaHasDedicatedRole(pack:LabPack,id:string){return isSomnia(pack)&&Object.hasOwn(roles,id);}
export function somniaIdentity(pack:LabPack,id:string):LabNpc{
 const base=pack.npcProfiles[id],r=roles[id];if(!isSomnia(pack)||!base)return base;
 // Reuse existing canon-informed GM guidance, never early-era events,
 // secret facts, arc state, faction membership or another campaign's memory.
 canonCast??=buildDanmachiCanonCast();
 const aliases:Record<string,string>={"NPC-AIZ":"npc.ais","NPC-NAAZA":"npc.nahza","NPC-IKELOS":"npc.ikeros","NPC-RAY":"npc.rei"};
 const matched=canonCast[aliases[id]??id.toLowerCase().replace(/^npc-/,"npc.")];
 const enriched=matched?{...base,goals:matched.goals,
  voice:base.voice??matched.voice,habitualLogic:base.habitualLogic??matched.habitualLogic,
  deepCore:base.deepCore??matched.deepCore,responsePatterns:base.responsePatterns??matched.responsePatterns}:base;
 if(r)return {...enriched,goals:[r.goal],faction:r.faction};
 return Object.hasOwn(sourceGoals,id)?{...enriched,goals:[...sourceGoals[id]]}:enriched;
}
export function somniaAssessment(pack:LabPack,session:LabSession,id:string,facts:LabWorldEvidence[],memories:LabMemory[],to:number){
 const r=roles[id],state=session.npcs[id];if(!isSomnia(pack)||!r||!state)return null;
 const last=state.decisions?.["policy.assess"]?.madeAtMinute??-1,latestImport=session.profilePolicyEpochMinute??-1;
 const obsolete=new Set(facts.flatMap(f=>f.supersedesFactId?[f.supersedesFactId]:[]));
 const signals=new Map<string,{ref:string;learned:number;score:number;direct:boolean}>();
 for(const f of facts){
  if(obsolete.has(f.factId)||f.level!=="established"||f.significance==="routine"||!r.terms.test(f.statement))continue;
  for(const m of memories){
   if((m.originSourceRef??m.relayedSourceRef??m.sourceRef)!==f.sourceRef||!m.knownBy.includes(id)||
    ["disproved","doubted"].includes(m.confidence??"")||!r.terms.test(m.perceivedFact??m.summary))continue;
   const learned=labClockMinute(m.learnedAt);if(learned===null||learned+1>to)continue;
   const direct=f.observedBy.includes(id)&&["seen","heard","experienced"].includes(m.channel??"");
   const score=f.significance==="transformative"?(direct?3:2):1;
   const prior=signals.get(f.sourceRef);if(!prior||prior.score<score)signals.set(f.sourceRef,{ref:m.sourceRef,learned,score,direct});
  }
 }
 const sorted=[...signals.entries()].sort((a,b)=>b[1].score-a[1].score||a[0].localeCompare(b[0])).slice(0,12);
 const score=sorted.reduce((n,[,v])=>n+v.score,0);
 if(score<2||!sorted.some(([,v])=>v.learned>last))return null;
 // Imported active faction projects already represent earlier information.
 // Do not generate a redundant assessment of that same historical situation.
 if(Object.values(session.worldProjects??{}).some(p=>p.ownerNpcId===id&&!p.stage.startsWith("policy.")&&["active","accepted","blocked"].includes(p.status))&&
  !sorted.some(([,v])=>v.learned>Math.max(last,latestImport)))return null;
 const direct=sorted.some(([,v])=>v.direct),priority=score>=6?"Высокий приоритет: ":score>=3?"Существенный повод: ":"Предварительная проверка: ";
 let h=2166136261;for(const c of id+"|"+sorted.map(([o])=>o).sort().join("|"))h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
 return {id:"policy.case.somnia."+h.toString(16),stance:direct?r.stance:"defer" as const,
  evidenceRefs:[...new Set(sorted.map(([,v])=>v.ref))],action:r.action,outcome:priority+r.outcome+(direct?"":" Сведения остаются сообщениями, а не лично установленным фактом."),
  title:r.action,reviewMinutes:score>=6?10:score>=3?30:60};
}
