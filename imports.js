/* Reads what the iPhone sends: sleep from Health Auto Export and workouts from Strong.
   The page and the "intake" function on Supabase both use this file, so both follow the same rules.
   Nothing here saves anything: each plan is a list of [kind, id, data] for the caller to save. */
globalThis.Imports=(()=>{
const num=v=>Number.isFinite(+v)?+v:0,pl=(n,w)=>n+' '+w+(n===1?'':'s'),two=n=>String(n).padStart(2,'0');
const plus=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;

/* ---- Strong: puts its workouts in lifts/<id>, and checks off each workout day since tracking began ----
   It reads the full CSV export, or the text Strong shares for one workout.
   Only exercises done in the last 3 workouts of a type (Push, Pull, Abs) get a graph. The others keep their
   history but are hidden, and come back once they are in one of the last 3 again. */
function rows(text){ // CSV or semicolon file to arrays of cells, quotes respected
  text=text.replace(/^\uFEFF/,'');const head=text.slice(0,text.indexOf('\n')),sep=head.split(';').length>head.split(',').length?';':',',out=[[]];let c='',q=false;
  for(let i=0;i<text.length;i++){const x=text[i];
    if(q){if(x!=='"')c+=x;else if(text[i+1]==='"'){c+='"';i++}else q=false}
    else if(x==='"')q=true;else if(x===sep){out.at(-1).push(c);c=''}
    else if(x==='\n'){out.at(-1).push(c);c='';out.push([])}else if(x!=='\r')c+=x}
  out.at(-1).push(c);return out.filter(r=>r.length>1);
}
// Both readers give {days, ex: {name: {sets: {date: [[weight in lb, reps]]}, in: {date: type}}}}, and one: true for shared text.
// "Abs " and "Abs (Triceps)" are both Abs. "Evening Workout" is only the name Strong gives an unnamed one, so it is no type ("").
const kind=name=>{const g=name.replace(/\(.*?\)/g,'').trim()||'Other';return/workout/i.test(g)?'':g};
const add=(f,d,workout,name,w,r)=>{const x=f.ex[name]??={sets:{},in:{}};f.days.add(d);x.in[d]||=kind(workout);(x.sets[d]??=[]).push([w,r])};
const file=one=>({days:new Set(),ex:Object.create(null),one}),LB=2.20462;
function readStrong(text){return readCsv(text)||readShared(text)}
function readCsv(text){
  const[h=[],...body]=rows(text),at=n=>h.findIndex(x=>x.trim().toLowerCase().startsWith(n)),D=at('date'),W=at('workout name'),E=at('exercise name'),O=at('set order'),K=at('weight'),R=at('reps');
  if([D,W,E,O,K,R].some(i=>i<0))return null;
  const kg=/kg/i.test(h[K]),f=file(false);
  for(const r of body){const d=(r[D]||'').slice(0,10),name=(r[E]||'').trim();
    if(/^\d{4}-\d\d-\d\d$/.test(d)&&/^\d+$/.test(r[O]||'')&&name&&r[W]!=null)add(f,d,r[W],name,num(r[K])*(kg?LB:1),num(r[R]))}
  return f.days.size?f:null;
}
// "Pull", then "Wednesday, December 30, 2026 at 9:44 PM" (or "30 December 2026"), then each exercise with its "Set 1: 130 lb × 5 reps" lines.
const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
function dated(line=''){
  const m=/\b([a-z]{3,9})\.? (\d{1,2}),? (\d{4})\b/i.exec(line),n=/\b(\d{1,2})\.? ([a-z]{3,9})\.?,? (\d{4})\b/i.exec(line);if(/^set /i.test(line))return null;
  for(const[y,mo,d]of[m&&[m[3],m[1],m[2]],n&&[n[3],n[2],n[1]]].filter(Boolean)){const i=MONTHS.indexOf(mo.slice(0,3).toLowerCase());if(i>=0&&+d>0&&+d<32)return`${y}-${two(i+1)}-${two(d)}`}
  return null;
}
function readShared(text){
  const lines=text.split('\n').map(l=>l.replace(/[\s\u00a0\u202f]+/g,' ').trim()).filter(l=>l&&!/^https?:/i.test(l)),f=file(true);let day=null,workout='',name='';
  for(let i=0;i<lines.length;i++){const l=lines[i],next=dated(lines[i+1]),set=/^set \d+ ?: ?(.*)$/i.exec(l);
    if(next){day=next;workout=l;name='';i++;continue}
    if(!set){if(!/^(set|warm|drop|fail|rest|note|[wdf]\d*)\b.*:/i.test(l))name=l;continue} // warm-up and drop sets aren't counted, as in the CSV
    if(!day||!name)continue;
    const w=/([+-]?\d+(?:[.,]\d+)?) ?(kg|lbs?)\b/i.exec(set[1]),r=/(\d+) ?reps?\b/i.exec(set[1])||/[×x*] ?(\d+)/i.exec(set[1]);
    add(f,day,workout,name,w?num(w[1].replace(',','.'))*(/kg/i.test(w[2])?LB:1):0,r?+r[1]:0)}
  return f.days.size?f:null;
}
const GRAPHS=3; // how many of a type's last workouts count
// f: readStrong's answer. lifts, ticks: what is saved. goal, task: whose workouts these are. start, today: the days that may be checked off.
// Each day in a log keeps g, the type of workout it was done in, so one workout alone is enough to tell the last 3.
function planStrong(f,{lifts,ticks,goal,task,start,today}){
  const done0={jobs:[],say:'Your lifts are already up to date'},mine=lifts.filter(x=>x.goal===goal),had=new Set(mine.flatMap(x=>x.log.map(l=>l.d))),jobs=[],r1=n=>Math.round(n*10)/10;
  const ds=[...f.days].sort(),first=ds[0],last=ds.at(-1),newest=[...had].sort().at(-1)||'',same=(a,b)=>a&&b&&Math.abs(a.w-b.w)<=.11&&Math.abs(a.r-b.r)<=.11;
  const got=Object.fromEntries(Object.entries(f.ex).map(([name,x])=>[name,Object.entries(x.sets).map(([d,s])=>({d,w:r1(mean(s.map(q=>q[0]))),r:r1(mean(s.map(q=>q[1]))),g:x.in[d]}))]));
  // Strong dates workouts by the phone's time zone. The same workout sent from another zone can be one day off, so it is already here.
  const logOf=name=>mine.find(x=>x.name===name)?.log||[];
  if(f.one)for(const d of ds){const names=Object.keys(got).filter(n=>got[n].some(l=>l.d===d));
    if(!had.has(d)&&[-1,1].some(n=>names.every(k=>same(logOf(k).find(l=>l.d===plus(d,n)),got[k].find(l=>l.d===d))))){for(const k of names)got[k]=got[k].filter(l=>l.d!==d);f.days.delete(d)}}
  if(!f.days.size)return done0;
  // The CSV holds every workout in its dates, so it replaces those. A shared workout only replaces its own day
  // (an exercise done in two workouts on one day keeps the one sent last, until the next CSV).
  const all=[...new Set([...Object.keys(got),...mine.map(x=>x.name)])].map(name=>{
    const new_=got[name],old=mine.find(l=>l.name===name),end=new_?.find(l=>l.d===last),was=(old?.log||[]).map(l=>({...l,g:l.g??old.group}));
    const keep=f.one?was.filter(l=>!new_?.some(n=>n.d===l.d)):new_?was.filter(l=>l.d<first||l.d>last&&!(l.d===plus(last,1)&&same(l,end))):was.map(l=>l.d<first||l.d>last?l:{...l,g:''}); // no longer in Strong under this name
    return{name,old,log:keep.concat(new_||[]).sort((a,b)=>a.d<b.d?-1:1)}});
  const types={};for(const x of all)for(const l of x.log)if(l.g)(types[l.g]??=new Set).add(l.d);
  const shown=Object.entries(types).map(([g,s])=>{const at=[...s].sort().slice(-GRAPHS);return{g,at:at.at(-1),days:new Set(at)}}).sort((a,b)=>a.at<b.at?1:-1);
  for(const{name,old,log}of all){if(!log.length)continue;
    const ins=shown.filter(t=>log.some(l=>l.g===t.g&&t.days.has(l.d))),n={};for(const l of log)if(l.g)n[l.g]=(n[l.g]||0)+1;
    const at=ins.sort((a,b)=>n[b.g]-n[a.g])[0]; // with the type it is done in most
    const group=at?at.g:old?.group||Object.entries(n).sort((a,b)=>b[1]-a[1])[0]?.[0]||'Other',hidden=!at;
    if(old&&old.group===group&&!!old.hidden===hidden&&old.log.length===log.length&&log.every((l,i)=>l.d===old.log[i].d&&l.g===old.log[i].g&&same(l,old.log[i])))continue;
    const id=old?.id||name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'exercise';
    jobs.push(['lifts',id,{goal,name,group,log,...(hidden?{hidden:true}:{})}])}
  const done=task?[...f.days].filter(d=>d>=start&&d<=today&&!ticks.some(x=>x.goal===goal&&x.task===task&&x.date===d)):[];
  for(const d of done)jobs.push(['ticks',`${d}~${goal}~${task}`,{goal,task,date:d}]);
  const fresh=[...f.days].filter(d=>f.one?!had.has(d):d>newest).length;
  return jobs.length?{jobs,say:`${fresh?pl(fresh,'new workout')+' added':'Lifts updated'} from Strong${done.length?`, ${done.length} checked off`:''}`}:done0;
}

/* ---- sleep: one row a night, dated by the morning you woke up ----
   Health Auto Export sends times as "2026-12-31 07:10:00 -0500", or "2026-12-31 7:10:00 AM -0500" on a phone with a
   12-hour clock, in the zone the phone is in when it sends. */
function time(s){
  const m=/^(\d{4}-\d\d-\d\d)[T ](\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)? ?([ap])?\.?(?:m\.?)? ?(?:(Z)|([+-])(\d\d):?(\d\d))$/i.exec(String(s??'').replace(/[\s\u00a0\u202f]+/g,' ').trim());if(!m)return null;
  let h=+m[2];if(m[5])h=h%12+(m[5].toLowerCase()==='p'?12:0);
  const tz=m[6]?0:(m[7]==='-'?-1:1)*(+m[8]*60+ +m[9]),at=Date.parse(`${m[1]}T${two(h)}:${m[3]}:${m[4]||'00'}Z`)-tz*6e4;return Number.isFinite(at)?{at,tz}:null}
const local=(at,tz)=>new Date(at+tz*6e4).toISOString();
const STAGE={deep:'deep',core:'core',rem:'rem',asleep:'core',unspecified:'core',awake:'awake'},HOUR=36e5,BREAK=2*HOUR; // awake for 2 hours or more ends a sleep
const slept=x=>x.deep+x.core+x.rem;
// Adds up a sleep's pieces without counting the same minutes twice.
function total(parts){
  const cut=[...new Set(parts.flatMap(p=>[p.from,p.to]))].sort((a,b)=>a-b),h={deep:0,core:0,rem:0,awake:0};
  for(let i=1;i<cut.length;i++){const on=parts.filter(p=>p.from<cut[i]&&p.to>cut[i-1]).map(p=>p.stage),k=['deep','rem','core','awake'].find(s=>on.includes(s));if(k)h[k]+=(cut[i]-cut[i-1])/HOUR}
  return h;
}
function sleeps(list){
  const out=[],by=new Map();out.unread=0;
  for(const x of list){if(!x||typeof x!=='object'){out.unread++;continue}
    if('sleepStart'in x||'totalSleep'in x||'inBedStart'in x){ // the app added the day up itself
      const a=time(x.sleepStart||x.inBedStart),b=time(x.sleepEnd||x.inBedEnd),all=num(x.totalSleep),h={deep:num(x.deep),core:num(x.core)+num(x.asleep),rem:num(x.rem),awake:num(x.awake)};
      if(all>0&&Math.abs(slept(h)-all)>.02)h.core=Math.max(0,all-h.deep-h.rem); // some versions also put the total in asleep
      if(a&&b&&b.at>a.at&&Object.values(h).every(v=>v>=0&&v<=24))out.push({...h,from:a.at,to:b.at,tz:a.tz,end:b.tz});else out.unread++;continue}
    const a=time(x.startDate??x.start),b=time(x.endDate??x.end),stage=STAGE[String(x.value).toLowerCase()];
    if(!a||!b||b.at-a.at>24*HOUR||!stage&&!/^in ?bed$/i.test(x.value)){out.unread++;continue}
    if(!stage||b.at<=a.at)continue;
    const k=String(x.source??'');if(!by.has(k))by.set(k,[]);by.get(k).push({from:a.at,to:b.at,tz:a.tz,end:b.tz,stage,plain:/^(asleep|unspecified)$/i.test(x.value)})}
  for(const parts of by.values()){ // each device on its own, so a phone and a watch don't add up
    parts.sort((a,b)=>a.from-b.from);let now=[],to=0;const flush=()=>{
      while(now.length&&now[0].stage==='awake')now.shift();while(now.length&&now.at(-1).stage==='awake')now.pop(); // lying awake before or after isn't part of it
      if(now.length){const last=now.reduce((m,p)=>p.to>m.to?p:m);out.push({...total(now),from:now[0].from,to:last.to,tz:now[0].tz,end:last.end,staged:now.some(p=>p.stage!=='awake'&&!p.plain)})}now=[]};
    for(const p of parts){if(p.stage==='awake'){now.push(p);continue}
      if(to&&p.from-to>=BREAK)flush();now.push(p);to=Math.max(to,p.to)}
    flush()}
  return out;
}
// saved: the sleep rows there are. A row typed in some other way (without by:"watch") is never touched.
function planSleep(list,saved){
  const best={},found=sleeps(list).filter(s=>slept(s)>0),unread=sleeps(list).unread;let naps=0;
  for(const s of found){
    // The same night sent again keeps its date and zone, also when the phone has moved to another zone since.
    const was=saved.find(r=>r.by==='watch'&&r.from&&Date.parse(r.from)<s.to&&Date.parse(r.to)>s.from);if(was)s.tz=s.end=num(was.tz);
    const start=local(s.from,s.tz).slice(11,16),id=was?was.id:local(s.to,s.end).slice(0,10),h=+start.slice(0,2);
    if(h>=11&&h<18||slept(s)<3&&h>=8&&h<20){naps++;continue} // naps don't count
    const o=best[id];if(!o||(s.staged?1:0)-(o.staged?1:0)>0||!!s.staged===!!o.staged&&slept(s)>slept(o))best[id]={...s,start}}
  const jobs=[];
  for(const[id,s]of Object.entries(best)){
    const old=saved.find(r=>r.id===id),r2=n=>Math.round(n*100)/100,data={start:s.start,deep:r2(s.deep),core:r2(s.core),rem:r2(s.rem),awake:r2(s.awake),by:'watch',from:new Date(s.from).toISOString(),to:new Date(s.to).toISOString(),tz:s.tz};
    // An export can hold only part of a night, so a night never gets shorter.
    if(old&&(old.by!=='watch'||slept(data)<=slept({deep:num(old.deep),core:num(old.core),rem:num(old.rem)})+.001))continue;
    jobs.push(['sleep',id,data])}
  const some=Object.keys(best).length,say=(jobs.length?`Saved ${pl(jobs.length,'night')}`:some?'Already up to date':naps?'No night':unread?`Couldn't read ${unread===1?'1 sleep entry':unread+' sleep entries'}`:'Only time in bed or awake, no sleep')+(naps?`, left out ${pl(naps,'nap')}`:'');
  return{jobs,say,unread:found.length?0:unread};
}
const sleepIn=body=>{const m=body?.data?.metrics;return(Array.isArray(m)?m:[]).filter(x=>x?.name==='sleep_analysis'&&Array.isArray(x.data)).flatMap(x=>/^min/i.test(x.units)?x.data.map(d=>({...d,...Object.fromEntries(['totalSleep','asleep','core','deep','rem','awake'].filter(k=>d?.[k]!=null).map(k=>[k,num(d[k])/60]))})):x.data).slice(0,20000)};
return{readStrong,planStrong,planSleep,sleepIn};
})();
