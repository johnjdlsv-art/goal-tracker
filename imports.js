/* Reads what the iPhone sends: sleep from Health Auto Export and workouts from Strong.
   The page and the "intake" function on Supabase both use this file, so both follow the same rules.
   Nothing here saves anything: each plan is a list of [kind, id, data] for the caller to save. */
globalThis.Imports=(()=>{
const num=v=>Number.isFinite(+v)?+v:0,pl=(n,w)=>n+' '+w+(n===1?'':'s'),two=n=>String(n).padStart(2,'0');
const plus=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;

/* ---- Strong: puts its workouts in lifts/<id>, and checks off each workout day since tracking began ----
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
function readStrong(text){
  const[h=[],...body]=rows(text),at=n=>h.findIndex(x=>x.trim().toLowerCase().startsWith(n)),D=at('date'),W=at('workout name'),E=at('exercise name'),O=at('set order'),K=at('weight'),R=at('reps');
  if([D,W,E,O,K,R].some(i=>i<0))return null;
  const kg=/kg/i.test(h[K]),ex=Object.create(null),days=new Set(),latest=Object.create(null);
  for(const r of body){const d=(r[D]||'').slice(0,10);if(!/^\d{4}-\d\d-\d\d$/.test(d)||!/^\d+$/.test(r[O]||'')||!r[E]||r[W]==null)continue;days.add(d);
    const name=r[E].trim(),x=ex[name]??={sets:{},groups:{}},g=r[W].replace(/\(.*?\)/g,'').trim()||'Other',auto=/workout/i.test(g);x.groups[g]=(x.groups[g]||0)+(auto?.001:1);
    // "Abs " and "Abs (Triceps)" are both Abs. "Evening Workout" is only the name Strong gives an unnamed one.
    if(!auto)((latest[g]??={})[r[D]]??=new Set).add(name);
    (x.sets[d]??=[]).push([num(r[K])*(kg?2.20462:1),num(r[R])])}
  return days.size?{days,ex,latest}:null;
}
const GRAPHS=3; // how many of a type's last workouts count
// f: readStrong's answer. lifts, ticks: what is saved. goal, task: whose workouts these are. start, today: the days that may be checked off.
function planStrong(f,{lifts,ticks,goal,task,start,today}){
  const mine=lifts.filter(x=>x.goal===goal),had=new Set(mine.flatMap(x=>x.log.map(l=>l.d))),jobs=[],r1=n=>Math.round(n*10)/10;
  const ds=[...f.days].sort(),first=ds[0],last=ds.at(-1),newest=[...had].sort().at(-1)||'',same=(a,b)=>a&&b&&Math.abs(a.w-b.w)<=.11&&Math.abs(a.r-b.r)<=.11;
  const shown=Object.entries(f.latest).map(([g,by])=>{const at=Object.keys(by).sort().slice(-GRAPHS);return{g,at:at.at(-1),names:new Set(at.flatMap(d=>[...by[d]]))}}).sort((a,b)=>a.at<b.at?1:-1),rule=shown.length&&plus(last,1)>=newest; // an older file changes no graphs
  for(const name of new Set([...Object.keys(f.ex),...mine.map(x=>x.name)])){
    const x=f.ex[name],old=mine.find(l=>l.name===name),got=Object.entries(x?.sets||{}).map(([d,s])=>({d,w:r1(mean(s.map(q=>q[0]))),r:r1(mean(s.map(q=>q[1])))}));
    // The file holds every workout in its dates, so it replaces those. Strong dates workouts by the phone's time zone,
    // and an export from another zone can put the same workout one day off.
    const end=got.find(l=>l.d===last),keep=(old?.log||[]).filter(l=>!x||l.d<first||l.d>last&&!(l.d===plus(last,1)&&same(l,end)));
    const log=keep.concat(got).sort((a,b)=>a.d<b.d?-1:1),ins=shown.filter(l=>l.names.has(name)),at=ins.find(l=>l.g===old?.group)||ins[0]; // stays with its type while it can
    const group=rule&&at?at.g:old?.group||Object.entries(x.groups).sort((a,b)=>b[1]-a[1])[0][0],hidden=rule?!at:!!old?.hidden;
    if(old&&old.group===group&&!!old.hidden===hidden&&old.log.length===log.length&&log.every((l,i)=>l.d===old.log[i].d&&same(l,old.log[i])))continue;
    const id=old?.id||name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'exercise';
    jobs.push(['lifts',id,{goal,name,group,log,...(hidden?{hidden:true}:{})}])}
  const done=task?[...f.days].filter(d=>d>=start&&d<=today&&!ticks.some(x=>x.goal===goal&&x.task===task&&x.date===d)):[];
  for(const d of done)jobs.push(['ticks',`${d}~${goal}~${task}`,{goal,task,date:d}]);
  const fresh=ds.filter(d=>d>newest).length;
  return{jobs,say:jobs.length?`${fresh?pl(fresh,'new workout')+' added':'Lifts updated'} from Strong${done.length?`, ${done.length} checked off`:''}`:'Your lifts are already up to date'};
}

/* ---- sleep: one row a night, dated by the morning you woke up ----
   Health Auto Export sends times as "2026-12-31 07:10:00 -0500", in the zone the phone is in when it sends. */
function time(s){const m=/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-])(\d\d):?(\d\d)$/.exec(String(s??''));if(!m)return null;
  const tz=(m[3]==='-'?-1:1)*(+m[4]*60+ +m[5]),at=Date.parse(m[1]+'T'+m[2]+'Z')-tz*6e4;return Number.isFinite(at)?{at,tz}:null}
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
  const out=[],by=new Map();
  for(const x of list){if(!x||typeof x!=='object')continue;
    if(x.sleepStart){ // the app added the day up itself
      const a=time(x.sleepStart),b=time(x.sleepEnd),h={deep:num(x.deep),core:num(x.core)+num(x.asleep),rem:num(x.rem),awake:num(x.awake)};
      if(a&&b&&b.at>a.at&&Object.values(h).every(v=>v>=0&&v<=24))out.push({...h,from:a.at,to:b.at,tz:a.tz,end:b.tz});continue}
    const a=time(x.startDate??x.start),b=time(x.endDate??x.end),stage=STAGE[String(x.value).toLowerCase()];
    if(!stage||!a||!b||b.at<=a.at||b.at-a.at>24*HOUR)continue;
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
  const best={};
  for(const s of sleeps(list)){
    // The same night sent again keeps its date and zone, also when the phone has moved to another zone since.
    const was=saved.find(r=>r.by==='watch'&&r.from&&Date.parse(r.from)<s.to&&Date.parse(r.to)>s.from);if(was)s.tz=s.end=num(was.tz);
    const start=local(s.from,s.tz).slice(11,16),id=was?was.id:local(s.to,s.end).slice(0,10),h=+start.slice(0,2);
    if(h>=11&&h<18||slept(s)<3&&h>=8&&h<20||slept(s)<=0)continue; // a nap
    const o=best[id];if(!o||(s.staged?1:0)-(o.staged?1:0)>0||!!s.staged===!!o.staged&&slept(s)>slept(o))best[id]={...s,start}}
  const jobs=[];
  for(const[id,s]of Object.entries(best)){
    const old=saved.find(r=>r.id===id),r2=n=>Math.round(n*100)/100,data={start:s.start,deep:r2(s.deep),core:r2(s.core),rem:r2(s.rem),awake:r2(s.awake),by:'watch',from:new Date(s.from).toISOString(),to:new Date(s.to).toISOString(),tz:s.tz};
    // An export can hold only part of a night, so a night never gets shorter.
    if(old&&(old.by!=='watch'||slept(data)<=slept({deep:num(old.deep),core:num(old.core),rem:num(old.rem)})+.001))continue;
    jobs.push(['sleep',id,data])}
  return jobs;
}
const sleepIn=body=>{const m=body?.data?.metrics;return(Array.isArray(m)?m:[]).filter(x=>x?.name==='sleep_analysis'&&Array.isArray(x.data)).flatMap(x=>x.data).slice(0,20000)};
return{readStrong,planStrong,planSleep,sleepIn};
})();
