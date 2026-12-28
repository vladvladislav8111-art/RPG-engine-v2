/** Exact campaign time. Parsed integer milliseconds are used for durations.
 * Minute-only legacy systems retain their integer calendar cursors.
 * Stella dates are year + ordinal day; a year boundary needs an explicit
 * calendar migration rather than an invented leap-day rule. */
type Clock={domain:"day"|"ordinal-year";year?:number;ms:number};
export function parseLabClock(value:string):Clock|null {
 if(typeof value!=="string")return null;
 const daily=/^(?:D\s*|Д\s*|Day\s+|День\s+)(\d+)\s*,?\s+(\d\d):(\d\d)(?::(\d\d)(?:[.,](\d{1,3}))?)?$/iu.exec(value);
 const orbital=/^(\d{1,4})\.(\d{3})\s*(\d\d):(\d\d)(?::(\d\d)(?:[.,](\d{1,3}))?)?$/u.exec(value);
 if(!daily&&!orbital)return null;
 const year=orbital?Number(orbital[1]):undefined;
 const day=Number(daily?daily[1]:orbital![2]);
 const hour=Number(daily?daily[2]:orbital![3]),minute=Number(daily?daily[3]:orbital![4]);
 const second=Number((daily?daily[4]:orbital![5])??0);
 const fraction=(daily?daily[5]:orbital![6])??"";
 if(!Number.isSafeInteger(day)||day<0||day>100000||hour>23||minute>59||second>59||
  (year!==undefined&&(year<1||year>1800||day<1||day>366)))return null;
 const ordinal=year===undefined?day:year*366+day;
 const ms=((ordinal*24+hour)*60+minute)*60000+second*1000+Number(fraction.padEnd(3,"0"));
 return {domain:year===undefined?"day":"ordinal-year",...(year===undefined?{}:{year}),ms};
}
export function elapsedLabMs(before:string,after:string):number|null{
 const a=parseLabClock(before),b=parseLabClock(after);
 if(!a||!b)return null;
 if(a.domain!==b.domain||a.year!==b.year)throw Error("LAB_CLOCK_CALENDAR_BOUNDARY_UNCONFIGURED");
 return b.ms-a.ms;
}
export function labClockMinute(value:string):number|null{
 const parsed=parseLabClock(value);
 return parsed?Math.floor(parsed.ms/60000):null;
}
/** Format an internal world tick in the source calendar, preserving exact
 * milliseconds and never inventing a year-boundary rule. */
export function labClockAt(template:string,ms:number):string{
 const c=parseLabClock(template);
 if(!c||!Number.isSafeInteger(ms)||ms<0)throw Error("LAB_CLOCK_FORMAT_INVALID");
 const ordinal=Math.floor(ms/86400000),within=ms%86400000;
 const h=Math.floor(within/3600000),m=Math.floor(within/60000)%60,s=Math.floor(within/1000)%60,frac=within%1000;
 const two=(v:number)=>String(v).padStart(2,"0");
 const time=two(h)+":"+two(m)+":"+two(s)+(frac?("."+String(frac).padStart(3,"0")):"");
 if(c.domain==="day")return "D"+ordinal+" "+time;
 const d=ordinal-c.year!*366;
 if(d<1||d>366)throw Error("LAB_CLOCK_CALENDAR_BOUNDARY_UNCONFIGURED");
 return c.year+"."+String(d).padStart(3,"0")+" "+time;
}
