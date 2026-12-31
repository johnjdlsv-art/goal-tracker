{
/* Data, all in the Supabase table "entries": one row each, <kind>/<id>. Dates are local "YYYY-MM-DD" strings.
   settings/block  start: the day tracking began, first: the first day of the first quarter, weeks: length of the demo; settings/demo is the kept demo copy, never read as real entries
   goals/<id>      name, order, tasks [{id,name,pts,per week,hidden,daily: at most once a day}] and a mode:
                   "pieces"  sessions earn XP, finished pieces move the subgoal's bar
                   "weight"  days in a row with the daily food targets (macros) met, and weight as a trend
                   "streak"  finishing every session in a week grows a weekly streak. With streak:"daily" each day with
                             a session counts instead, and the days the week leaves free don't break it
                   A "streak" goal may have a plan: days, 7 workout names from Sunday ("" is rest), and
                   workouts {name:[{id: a lifts id, sets}]}; only the day's workout name shows
                   "sleep"   nights in a row asleep on time (bed), and hours against a target
                   "weight" and "sleep" also keep a daily streak: food targets met, asleep on time, enough hours asleep
   miles/<id>      subgoals: goal, title, note, due, pts (bonus), and pieces [{t,done}]
   ticks/<date>~<goal>~<task>   one session on one day; repeats that day end in ~2, ~3 and so on.
                   Tasks "macros" (weight goal), "ontime" and "hours" (sleep goal) are that day's checks, ticked by hand
   lifts/<id>      one exercise from Strong: goal, name, group (Push, Pull, Abs) log [{d,w,r,g}] and hidden:
                   the mean weight in lb and mean reps of that day's sets, and the type of workout it was done in
   Written by devices, not typed on this page:
   food/<date>     kcal, protein, carbs, fat (AI glasses)
   weight/<date>   kg, typed on the page or from a device
   sleep/<date>    hours of deep, core, rem and awake, and start, the time asleep as "HH:MM" (Apple Watch);
                   the date is the morning you woke up. by, from, to and tz are kept by the import (imports.js)
   short/<id>      short-term goals, which belong to no other goal
   Points are never stored: events() works them out from the above. */
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const num=v=>Number.isFinite(+v)?+v:0;
const key=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const day=s=>{const[y,m,d]=String(s).split('-').map(Number);return new Date(y,m-1,d)};
const plus=(s,n)=>{const d=day(s);d.setDate(d.getDate()+n);return key(d)};
const gap=(a,b)=>Math.round((day(b)-day(a))/864e5);
const monday=s=>plus(s,-((day(s).getDay()+6)%7));
const fmt=(s,o={month:'short',day:'numeric'})=>day(s).toLocaleDateString('en-US',o);
const pl=(n,w='point')=>n+' '+w+(n===1?'':'s');
const one=n=>String(Math.round(n*10)/10);
const sum=a=>a.reduce((x,y)=>x+y,0);
const KINDS=['settings','goals','ticks','short','miles','sleep','weight','food','lifts'];

let today=key(new Date()),view=today,db=null,editing=null,undoFn=null,toastT,test=null;
const real=Object.fromEntries(KINDS.map(k=>[k,null]));
const src=()=>test?test.data:real;
const list=k=>src()[k]||[];
const block=()=>list('settings').find(x=>x.id==='block')||null;
const goals=()=>list('goals').slice().sort((a,b)=>num(a.order)-num(b.order));
const byDue=(a,b)=>(a.due||'9')<(b.due||'9')?-1:(a.due||'9')>(b.due||'9')?1:num(a.at)-num(b.at);
const subsOf=g=>list('miles').filter(x=>x.goal===g.id).sort(byDue);

/* ---- points, for projects ("pieces") only: habits have streaks ---- */
const inWeek=(d,m)=>d>=m&&d<=plus(m,6);
const FOOD=[['kcal','Calories'],['protein','Protein (g)'],['carbs','Carbs (g)'],['fat','Fat (g)']];
const STAGES=[['deep','Deep','ink'],['core','Core','g3'],['rem','REM','g2'],['awake','Awake','g1']];
const PIECE=5;
const tasks=g=>(g.tasks||[]).filter(t=>!t.hidden);
// The sessions of one task. A daily task counts once a day, whatever is stored.
const logged=(g,t)=>{const days=new Set();return list('ticks').filter(x=>x.goal===g.id&&x.task===t.id&&(!t.daily||!days.has(x.date)&&days.add(x.date)))};
const asleep=x=>num(x.deep)+num(x.core)+num(x.rem);
const mins=t=>{const[h,m]=String(t||'').split(':').map(Number);return Number.isFinite(h)&&Number.isFinite(m)?(h<12?h+24:h)*60+m:null}; // after midnight counts as the same night
// Daily checks: filled in from the devices, or ticked by hand when a device sent nothing.
const allMet=(g,x)=>!!x&&FOOD.every(([k])=>num(g.macros?.[k])>0&&num(x[k])>=num(g.macros[k]));
// Daily checks, each with its own streak. on: a device's entry for the day meets it without a tick.
const CHECKS={weight:[{task:'macros',name:()=>'Met macros',on:(g,d)=>allMet(g,find('food',d))}],
  sleep:[{task:'ontime',name:g=>`Asleep by ${clock(mins(g.bed)).replace(':00','')}`,on:(g,d)=>{const x=find('sleep',d);return!!x&&onTime(g,x)}},
    {task:'hours',name:g=>`Slept at least ${pl(num(g.target),'hour')}`,on:(g,d)=>{const x=find('sleep',d);return!!x&&asleep(x)>=num(g.target)}}]};
const checks=g=>CHECKS[g.mode]||[];
const ticked=(g,c,d)=>list('ticks').some(x=>x.goal===g.id&&x.task===c.task&&x.date===d);
const hit=(g,c,d)=>ticked(g,c,d)||c.on(g,d);
// Days in a row with the check met. Today only counts once it is met, and never breaks the streak early.
function runs(g,c){
  const ds=[...new Set([...list('ticks').filter(x=>x.goal===g.id&&x.task===c.task).map(x=>x.date),...list(g.mode==='weight'?'food':'sleep').map(x=>x.id)])].filter(d=>d<=today&&hit(g,c,d)).sort(),out=[];let n=0;
  ds.forEach((d,i)=>{n=i&&ds[i-1]===plus(d,-1)?n+1:1;out.push({d,n})});
  const l=out.at(-1);return{now:l&&l.d>=plus(today,-1)?l.n:0,days:out};
}
const clock=n=>{n=Math.round(n)%1440;const h=Math.floor(n/60);return(h%12||12)+':'+String(n%60).padStart(2,'0')+(h<12?' AM':' PM')};
const onTime=(g,x)=>{const s=mins(x.start);return s!=null&&s<=mins(g.bed)};
// XP to finish level 1 is 25, and each level after that takes 10 more.
const level=xp=>{let l=1,need=25;while(xp>=need){xp-=need;l++;need+=10}return{l,xp,need}};
// Calendar quarters, worked out from the date, so the page moves on to the next one by itself.
// Weeks run Monday to Sunday; the first and last week of a quarter can reach into the one beside it.
const quarter=d=>{const[y,m]=d.split('-').map(Number),n=Math.ceil(m/3),first=(y,m)=>y+'-'+String(m).padStart(2,'0')+'-01',start=first(y,n*3-2),end=plus(n<4?first(y,n*3+1):first(y+1,1),-1),from=monday(start);
  return{y,name:'Q'+n,start,end,from,weeks:Math.floor(gap(from,end)/7)+1}};
const thisQuarter=()=>{const b=block();return quarter(b.first>today?b.first:today)}; // b.first: the day the first quarter starts
const order=(a,b)=>a.date<b.date?-1:a.date>b.date?1:0;
const mean=v=>v.length?sum(v)/v.length:null;
// Points from sessions, logs, pieces and short-term goals, oldest first. Every logged session earns its points.
function earned(){
  const out=[],once=new Set(),gs=Object.fromEntries(goals().map(g=>[g.id,g]));
  for(const x of list('ticks').slice().sort(order)){
    const t=gs[x.goal]?.tasks?.find(t=>t.id===x.task);if(!t)continue;
    if(t.daily){const k=x.date+x.goal+'~'+x.task;if(once.has(k))continue;once.add(k)}
    out.push({date:x.date,goal:x.goal,pts:num(t.pts),label:t.name,kind:'task'})}
  for(const g of goals()){
    for(const c of checks(g)){
      for(const x of list('ticks'))if(x.goal===g.id&&x.task===c.task)out.push({date:x.date,goal:g.id,pts:0,label:c.name(g),kind:'task'});
      if(g.mode==='sleep')for(const x of list('sleep'))if(c.on(g,x.id)&&!ticked(g,c,x.id))out.push({date:x.id,goal:g.id,pts:0,label:c.name(g),kind:'task'})}
    if(g.mode==='weight')for(const x of list('food'))if(!ticked(g,CHECKS.weight[0],x.id))for(const[k,n]of FOOD)if(num(g.macros?.[k])>0&&num(x[k])>=num(g.macros[k]))out.push({date:x.id,goal:g.id,pts:1,label:n.replace(' (g)','')+' target',kind:'task'});
    if(g.mode==='pieces')for(const x of subsOf(g))for(const p of x.pieces||[])if(p.done)out.push({date:p.done,goal:g.id,pts:PIECE,label:p.t,kind:'piece'})}
  for(const x of list('short'))if(x.done)out.push({date:x.done,goal:null,pts:num(x.pts),label:x.title,kind:'short'});
  return out.sort(order);
}
// Each subgoal with how far it is (share, 0 to 1) and the day it was completed. Nothing here is stored.
function fill(g){
  const subs=subsOf(g);
  if(g.mode==='pieces')return subs.map(x=>{const p=x.pieces||[],n=p.filter(q=>q.done).length;return{...x,pieces:p,got:n,need:p.length,share:p.length?n/p.length:0,done:p.length&&n===p.length?p.map(q=>q.done).sort().at(-1):null}});
  return[];
}
// Weeks in a row with every session done. This week only counts once it is finished, and never breaks the streak early.
function streak(g,b){
  const ts=tasks(g),now=monday(today),out=[];let run=0;
  for(let m=monday(b.start);m<=now;m=plus(m,7)){
    const by=ts.map(t=>logged(g,t).filter(x=>inWeek(x.date,m)).map(x=>x.date).sort());
    const n=sum(ts.map((t,j)=>Math.min(by[j].length,num(t.per)))),of=sum(ts.map(t=>num(t.per))),done=of>0&&n===of;
    run=done?run+1:m<now?0:run;
    out.push({m,n,of,done,run})}
  return{run,weeks:out};
}
// A "streak" goal with streak:"daily": every day with a session adds 1. The days its week leaves free (7 minus the
// sessions a week) neither add nor break. One more missed day in that week (Monday to Sunday) ends the run. Today is never missed yet.
function dayStreak(g){
  const did=new Set(tasks(g).flatMap(t=>logged(g,t).map(x=>x.date)).filter(d=>d<=today)),free=Math.max(0,7-sum(tasks(g).map(t=>num(t.per)))),days=[];let n=0,off=0;
  for(let d=[...did].sort()[0];d&&d<=today;d=plus(d,1)){
    if(d===monday(d))off=0;
    if(did.has(d))days.push({d,n:++n});else if(n&&d<today&&++off>free)n=off=0}
  return{now:n,days};
}
// Everything done, with bonuses for completed subgoals.
function events(){
  const ev=earned(),bonus=goals().flatMap(g=>fill(g).filter(x=>x.done).map(x=>({date:x.done,goal:g.id,pts:num(x.pts),label:'Completed: '+x.title,kind:'bonus'})));
  return ev.concat(bonus).sort(order);
}

/* ---- saving: one write at a time per document. Test mode writes to memory only ---- */
const line={};
const fake=path=>{const[k,id]=path.split('/'),a=test.data[k],at=()=>a.findIndex(x=>x.id===id);return{
  set:async d=>{const i=at();i<0?a.push({...d,id}):a[i]={...d,id}},
  update:async d=>{const i=at();if(i>=0)a[i]={...a[i],...d}},
  delete:async()=>{const i=at();if(i>=0)a.splice(i,1)}}};
function save(path,fn){
  if(test)return fn(fake(path)).then(()=>{draw();return true});
  if(!db){say("This can't be saved yet. Your goals are still loading.");return Promise.resolve(false)}
  const run=async()=>{try{await fn(db.doc(path));return true}
    catch(e){if(e?.code==='unavailable'){await new Promise(r=>setTimeout(r,600+Math.random()*600));try{await fn(db.doc(path));return true}catch{}}
      say("That didn't save. Check your connection and try again.");return false}};
  return line[path]=(line[path]||Promise.resolve()).then(run);
}
const strip=({id,...r})=>r;
function say(t,undo){$('toast').firstElementChild.textContent=t;undoFn=undo||null;$('undo').hidden=!undo;$('toast').hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>$('toast').hidden=true,7000)}

/* ---- drawing ---- */
// Replaces a part only when it changed; keeps keyboard focus and half-typed numbers.
const put=(el,h)=>{if(el._h===h)return;const a=document.activeElement,f=el.contains(a)?(a.closest('summary')?a.parentElement:a).dataset.k:null,typed=[...el.querySelectorAll('input')].filter(i=>i.value!==i.defaultValue).map(i=>[i.dataset.k,i.value]);
  const was=Object.fromEntries([...el.querySelectorAll('details')].map(d=>[d.dataset.k,d.open]));el.innerHTML=h;el._h=h;for(const d of el.querySelectorAll('details'))d.open=was[d.dataset.k]??d.open;const by=k=>[...el.querySelectorAll('[data-k]')].find(x=>x.dataset.k===k);
  for(const[k,v]of typed){const i=by(k);if(i)i.value=v}const b=f&&by(f);if(b)(b.querySelector(':scope>summary')||b).focus()};
const btn=(a,id,label,cls,aria)=>`<button class="${cls||'plain'}" data-do="${a}" data-id="${esc(id)}" data-k="${a}${esc(id)}"${aria?` aria-label="${esc(aria)}"`:''}>${label}</button>`;
const dueText=d=>{const n=gap(today,d);return n<0?'Due '+fmt(d)+', '+pl(-n,'day')+' late':n===0?'Due today':n===1?'Due tomorrow':'Due '+fmt(d,n<7?{weekday:'long'}:undefined)};
const check=(attrs,on,text,small='')=>`<button class="do" ${attrs} aria-pressed="${!!on}"><i></i><span>${esc(text)}${small?`<small>${esc(small)}</small>`:''}</span></button>`;
const item=x=>`<li class="row ${x.done?'did':''}">${check(`data-do="short" data-id="${esc(x.id)}" data-k="s${esc(x.id)}"`,x.done,x.title,!x.done&&x.due?dueText(x.due):'')}${btn('edit',x.id,'Edit','','Edit '+x.title)}</li>`;
/* ---- charts: the black line is always a moving average, the grey line is each day ---- */
// charts[id] holds what the cursor needs: n stops, where each one sits (x, 0 to 1) and what it says.
const charts={};
const S=(d,c,w)=>`<path d="${d}" stroke="var(--${c})" stroke-width="${w}"/>`;
const pathOf=p=>p.length?'M'+p.map(q=>q[0].toFixed(1)+' '+q[1].toFixed(1)).join('L')+(p.length===1?'h.01':''):'';
const scale=(lo,hi,top,bot)=>x=>hi>lo?bot-(x-lo)/(hi-lo)*(bot-top):(top+bot)/2;
// Up to three round numbers between lo and hi.
function steps(lo,hi){const r=hi-lo;if(!(r>0))return[lo];const m=10**Math.floor(Math.log10(r/2)),s=[1,2,5,10].map(x=>x*m).find(x=>r/x<=3)||m*10,o=[];for(let t=Math.ceil(lo/s-1e-9)*s;t<=hi+1e-9;t+=s)o.push(+t.toFixed(4));return o}
const yAxis=(ticks,Y,H)=>ticks.map(t=>`<span class="y" style="top:${Y(t)/H*100}%">${+t.toFixed(2)}</span>`).join('');
const xAxis=ticks=>`<div class="ax" aria-hidden="true">${ticks.map(([x,t])=>`<span class="${x<.07?'l':x>.93?'r':''}" style="left:${x*100}%">${t}</span>`).join('')}</div>`;
const mondays=(from,n,x)=>Array.from({length:n+1},(_,i)=>i).filter(i=>n<13?i%2===0:day(plus(from,i)).getDay()===1).map(i=>[x(i),fmt(plus(from,i))]);
// names: what the y and x axes measure, for charts that say so.
const plot=(id,cls,title,now,alt,inner,axis,names)=>`<figure class="${cls}${names?' named':''}" ${id?`data-chart="${esc(id)}" tabindex="0"`:''} data-k="c${esc(id)}" role="group" aria-label="${esc(alt)}"><figcaption class="hd"><span title="${esc(title)}">${esc(title)}</span>${now?`<b>${now}</b>`:''}</figcaption><div class="c">${names?`<span class="yl">${names[0]}</span>`:''}${inner}<i class="guide" hidden></i><span class="tip" aria-live="polite" hidden></span></div>${axis}${names?`<p class="xl">${names[1]}</p>`:''}</figure>`;
const svg=(H,inner)=>`<svg viewBox="0 0 480 ${H}" preserveAspectRatio="none" aria-hidden="true">${inner}</svg>`;
// One value a day, with a 7-day average over the last 30 days.
function trend(id,title,pts,unit){
  pts=pts.filter(p=>p.d<=today).sort((a,b)=>a.d<b.d?-1:1);
  const avg=d=>mean(pts.filter(p=>p.d<=d&&p.d>plus(d,-7)).map(p=>p.v)),first=pts.find(p=>p.d>=plus(today,-29))?.d;
  if(!first)return plot('','',title,'<span class="dim">No data yet</span>',title+', no data yet',svg(120,''),xAxis([]));
  const to=today>plus(first,6)?today:plus(first,6),n=gap(first,to),x=i=>i/n,X=d=>gap(first,d)/n*480,raw=pts.filter(p=>p.d>=first),line=[];
  for(let d=first;d<=today;d=plus(d,1)){const a=avg(d);if(a!=null)line.push([d,a])}
  const vals=raw.map(p=>p.v).concat(line.map(l=>l[1])),lo=Math.min(...vals),hi=Math.max(...vals),Y=scale(lo,hi,14,104),now=line.at(-1)?.[1];
  charts[id]={n:gap(first,today)+1,x,read:i=>{const d=plus(first,i),p=pts.find(p=>p.d===d),a=avg(d);return`${fmt(d)}: ${p?one(p.v):'no entry'}${a==null?'':`, avg ${one(a)}`}`}};
  const T=steps(lo,hi);
  return plot(id,'',`${title} (${pl(n+1,'day')})`,`${one(now)} ${unit}`,`${title}, 7-day average ${one(now)} ${unit}. Use the arrow keys to read each day.`,
    svg(120,T.map(t=>S(`M0 ${Y(t)}H480`,'rule',1)).join('')+S(pathOf(raw.map(p=>[X(p.d),Y(p.v)])),'raw',raw.length>1?1.25:4)+S(pathOf(line.map(l=>[X(l[0]),Y(l[1])])),'ink',line.length>1?2.25:6))+yAxis(T,Y,120),xAxis(mondays(first,n,x)));
}
// Weight and reps share one chart: same dates, weight in the upper band and reps in the lower one, each with its own scale.
function lift(x,from){
  const log=x.log.filter(l=>l.d<=today&&l.d>=from),A=k=>log.map((l,i)=>mean(log.slice(Math.max(0,i-2),i+1).map(q=>num(q[k]))));
  if(!log.length)return'';
  const n=Math.max(1,gap(from,today)),at=i=>gap(from,log[i].d)/n,w=A('w'),r=A('r'),id='l'+x.id;
  const band=(a,top,bot)=>{const lo=Math.min(...a),hi=Math.max(...a),Y=scale(lo,hi,top,bot),all=steps(lo,hi);return{Y,t:[all[all.length>>1]],p:pathOf(a.map((v,i)=>[at(i)*480,Y(v)]))}},W=band(w,12,46),R=band(r,66,90);
  charts[id]={n:log.length,x:at,read:i=>`${fmt(log[i].d)}: ${one(log[i].w)} lb × ${one(log[i].r)}`};
  const months=[];for(let i=0;i<=n;i++){const d=plus(from,i);if(d.endsWith('-01'))months.push([i/n,fmt(d,{month:'short'})])}
  return plot(id,'lift',x.name,'',`${x.name}, average of the last 3 workouts: ${one(w.at(-1))} lb, ${one(r.at(-1))} reps. Use the arrow keys to read each workout.`,
    svg(100,[W,R].map(b=>b.t.map(t=>S(`M0 ${b.Y(t)}H480`,'rule',1)).join('')).join('')+S(W.p,'ink',log.length>1?2:6)+S(R.p,'g3',log.length>1?1.5:5))+yAxis(W.t,W.Y,100)+yAxis(R.t,R.Y,100)
    +`<span class="v" style="top:${W.Y(w.at(-1))}%">${one(w.at(-1))} lb</span><span class="v dim" style="top:${R.Y(r.at(-1))}%">${one(r.at(-1))} reps</span>`,xAxis(months));
}
function lifts(g){
  const xs=list('lifts').filter(x=>x.goal===g.id&&!x.hidden&&x.log?.length);if(!xs.length)return'';
  const from=xs.flatMap(x=>x.log.map(l=>l.d)).sort().find(d=>d>=plus(today,-180))||today;
  const last=xs.map(x=>x.log.at(-1).d).sort().at(-1),names=[...new Set(['Push','Pull','Abs',...xs.map(x=>x.group)])];
  return names.map((k,i)=>{const a=xs.filter(x=>x.group===k).sort((p,q)=>q.log.length-p.log.length);
    return a.length?`<details data-k="w${esc(k)}" ${i?'':'open'}><summary>${esc(k)}</summary><div class="lifts">${a.map(x=>lift(x,from)).join('')}</div></details>`:''}).join('')+`<div class="hd">${btn('csv',g.id,'Import Strong CSV')}<span class="dim">Lifts up to ${fmt(last)}</span></div>`;
}
// The two sleep charts, one bar a night over the same 14 days, with the same width and scale, so a night sits in the same place in both.
function nights(){
  const from=plus(today,-13),xs=Array.from({length:14},(_,i)=>find('sleep',plus(from,i))),got=xs.filter(Boolean),x=i=>(i+.5)/14;
  const top=Math.max(8,...got.map(x=>asleep(x)+num(x.awake)))*1.05,T=[4,8];
  const chart=(id,title,now,alt,parts,read,key='')=>{
    charts[id]={n:14,x,read:i=>`${fmt(plus(from,i))}: ${xs[i]?read(xs[i]):'no entry'}`};
    return plot(id,'st',title+' (14 days)',now,alt+' for the last 14 nights. Use the arrow keys to read each night.',
      `${T.map(t=>`<i class="g" style="bottom:${t/top*100}%"></i>`).join('')}<div class="bars">${xs.map(x=>`<div>${x?parts(x).map(([v,c])=>`<i style="height:${v/top*100}%;background:var(--${c})"></i>`).join(''):''}</div>`).join('')}</div>${yAxis(T,t=>top-t,top)}`,
      xAxis(mondays(from,13,x)),['Hours','Date']).replace('</figure>',key+'</figure>')};
  return chart('zz','Hours asleep',got.length?`${one(mean(got.map(asleep)))} h a night`:'<span class="dim">No data yet</span>','Hours asleep',x=>[[asleep(x),'ink']],x=>one(asleep(x))+' h')
    +(got.length?chart('st','Sleep stages','','Sleep stages',x=>STAGES.map(([k,,c])=>[num(x[k]),c]).reverse(),x=>'\n'+STAGES.map(([k,n])=>n+' '+one(num(x[k]))).join('\n'),
      `<div class="key">${STAGES.map(([,n,c])=>`<span><i style="background:var(--${c})"></i>${n}</span>`).join('')}</div>`):'');
}

/* ---- goals ---- */
// The run in progress and the longest one before it. It is a new best once it is longer than an earlier run
// (of 2 days or 1 week, at least); a first run has nothing to beat.
function record(g,c=checks(g)[0]){
  const w=g.mode==='streak'&&g.streak!=='daily',s=w?streak(g,block()):g.mode==='streak'?dayStreak(g):runs(g,c),all=w?s.weeks.map(x=>x.run):s.days.map(x=>x.n),now=w?s.run:s.now;
  const was=Math.max(0,...all.slice(0,Math.max(0,all.length-now-(w&&!s.weeks.at(-1)?.done?1:0))));
  return{now,was,unit:w?'week':'day',fresh:now>was&&was>=(w?1:2)};
}
// Habit goals show only a streak: a number that glows brighter the longer the run, full at 30 days or 8 weeks.
const habit=g=>g.mode!=='pieces';
function run(g,c){const r=record(g,c);return{...r,k:Math.min(1,r.now/(r.unit==='week'?8:30))}}
const glow=r=>`<b class="run ${r.now?'':'none'}" style="--k:${r.k.toFixed(2)}">${r.now}</b>`;
// How far this week is, for a "streak" goal.
function thisWeek(g,b){
  const w=streak(g,b).weeks.at(-1);
  return `${w?.n||0} of ${sum(tasks(g).map(t=>num(t.per)))} this week`;
}
const adders=g=>`<ul>${tasks(g).map(t=>{
  const all=logged(g,t).filter(x=>inWeek(x.date,monday(view))),on=all.some(x=>x.date===view),at=`data-goal="${esc(g.id)}" data-task="${esc(t.id)}"`;
  return`<li class="row add4"><p>${esc(t.name)}</p>${on?`<button class="less" data-do="untask" ${at} data-k="v${esc(g.id+t.id)}" aria-label="Remove one ${esc(t.name)}">−</button>`:'<span></span>'}<span class="n">${t.daily?+on:all.length}/${t.daily?1:num(t.per)}</span><button class="less" data-do="task" ${at} ${on&&t.daily?'disabled':''} data-k="a${esc(g.id+t.id)}" aria-label="Add one ${esc(t.name)}">+</button></li>`}).join('')}</ul>`;
const when=g=>g.mode==='sleep'?view===today?'last night':'the night before '+fmt(view):view===today?'today':'on '+fmt(view);
const dayCheck=(g,c,small)=>check(`data-do="met" data-id="${esc(g.id)}" data-task="${c.task}" data-k="met${esc(g.id+c.task)}" ${c.on(g,view)?'disabled':''}`,hit(g,c,view),c.name(g)+' '+when(g),small);
// A goal with several checks shows each one with its own number.
const daily=g=>`<ul class="cols daily">${checks(g).map(c=>{const n=run(g,c);return`<li class="top">${glow(n)}<div>${dayCheck(g,c,(n.now?`${n.unit}${n.now===1?'':'s'} in a row`:'No streak yet')+(n.fresh?', new best':''))}</div></li>`}).join('')}</ul>`;
// Today's weight, or that of the day on view.
const weigh=d=>{const x=find('weight',d);return`<form class="add weigh" data-date="${d}"><label class="f">Weight ${d===today?'today':'on '+fmt(d)}, kg<input type="number" inputmode="decimal" step="any" min="20" max="400" required value="${x?num(x.kg):''}" data-k="kg${d}"></label><button class="main" data-k="kgs${d}">Save</button></form>`};
function food(g){
  const x=list('food').find(x=>x.id===view);
  return`<div class="food">${FOOD.map(([k,n])=>{const v=num(x?.[k]),t=num(g.macros?.[k])||1;
    return`<div><div class="hd"><span>${n}</span><span>${Math.round(v).toLocaleString('en-US')} / ${t.toLocaleString('en-US')}</span></div><div class="fill" role="progressbar" aria-label="${n}" aria-valuemin="0" aria-valuemax="${t}" aria-valuenow="${Math.round(v)}"><i style="width:${Math.min(100,v/t*100)}%"></i></div></div>`}).join('')}</div>`;
}
const part=x=>`<div class="part"><div class="fill" role="progressbar" aria-label="${esc(x.title)}" aria-valuemin="0" aria-valuemax="${x.need}" aria-valuenow="${x.got}"><i style="width:${x.share*100}%"></i></div><span class="dim">${x.got}/${x.need}</span></div>`;
function subgoals(g,mine){
  const subs=fill(g),cur=subs.find(x=>!x.done),age=gap(block().start,today);let head='<p>Every subgoal is complete</p>',all='';
  if(cur){
    const done=subs.flatMap(x=>x.pieces.filter(p=>p.done)),r=done.length/Math.max(1,age+1),xp=sum(mine.filter(e=>e.date>plus(today,-14)).map(e=>e.pts));
    const hint=!cur.need?'Add pieces with edit':done.length>1&&age>6?`On track for ${fmt(plus(today,Math.ceil((cur.need-cur.got)/r)))}`:'';
    const stuck=age>=14&&xp>=8&&!done.some(p=>p.done>plus(today,-14))?`${xp} XP in 14 days, but no piece finished. Try making the next piece smaller.`:'';
    head=`<p class="lab">Current subgoal</p><div class="hd"><h3>${esc(cur.title)}</h3>${btn('sub-edit',cur.id,'Edit','','Edit '+cur.title)}</div>
<div class="hd dim"><span>${dueText(cur.due)}</span><span>${hint}</span></div>${part(cur)}${stuck?`<p class="late">${stuck}</p>`:''}
<ul>${cur.pieces.map((p,i)=>`<li class="row ${p.done?'did':''}">${check(`data-do="piece" data-id="${esc(cur.id)}" data-i="${i}" data-k="p${esc(cur.id)}${i}"`,p.done,p.t)}</li>`).join('')}</ul>`;
  }
  const rest=subs.filter(x=>x!==cur),need=sum(subs.map(x=>x.need)),got=sum(subs.map(x=>x.got));let at=0;
  // One bar for the whole goal: finished pieces of every subgoal add up, with a gap where a subgoal ends.
  if(need)all=`<div class="hd"><span>Progress</span><span>${got} of ${need} pieces</span></div><div class="fill all" role="progressbar" aria-label="Progress across all subgoals" aria-valuemin="0" aria-valuemax="${need}" aria-valuenow="${got}"><i style="width:${got/need*100}%"></i>${subs.slice(0,-1).map(x=>`<u style="left:${(at+=x.need)/need*100}%"></u>`).join('')}</div>`;
  return all+`<div class="cols"><div><p class="lab">This week</p>${adders(g)}</div><div>${head}</div></div>`+[...new Set(rest.map(x=>quarter(x.due||today).start))].sort().map(k=>{const u=quarter(k),xs=rest.filter(x=>quarter(x.due||today).start===k),now=thisQuarter();
    return`<details ${k<=now.start?'open':''} data-k="m${esc(g.id+k)}"><summary class="sec">${u.name}${u.y===now.y?'':' '+u.y}: ${pl(xs.length,cur&&quarter(cur.due||today).start===k?'other subgoal':'subgoal')}</summary><ul class="cols subs" style="--rows:${Math.ceil(xs.length/2)}">${xs.map(x=>`<li class="row"><p>${esc(x.title)}<small>${x.done?'Done '+fmt(x.done):'Due '+fmt(x.due)}</small></p>${x.done?btn('reopen',x.id,'Undo','','Undo the last piece of '+x.title):btn('sub-edit',x.id,'Edit','','Edit '+x.title)}${part(x)}</li>`).join('')}</ul></details>`}).join('');
}
// The workout planned for the day on view, and the week's plan in one line.
const planned=g=>g.plan?.days?.[day(view).getDay()]||'';
function routine(g){
  return g.plan?`<p class="dim">${esc(g.plan.days.map((w,i)=>`${fmt(plus('2027-01-03',i),{weekday:'short'})} ${w||'rest'}`).join(', '))}</p>`:'';
}
function goalCard(g,b,ev){
  const own=ev.filter(e=>e.goal===g.id),x=level(sum(own.map(e=>e.pts))),pts=(k,f)=>list(k).map(q=>({d:q.id,v:f(q)}));
  let c='';
  if(g.mode==='pieces')c=subgoals(g,own.filter(e=>e.kind!=='bonus'));
  if(g.mode==='streak'){const l=lifts(g);c=(l?`<ul>${tasks(g).map(t=>`<li>${check(`data-do="flip" data-goal="${esc(g.id)}" data-task="${esc(t.id)}" data-k="f${esc(g.id+t.id)}"`,list('ticks').some(x=>x.goal===g.id&&x.task===t.id&&x.date===view),`${g.plan&&planned(g)?planned(g)+' workout':t.name} done ${view===today?'today':fmt(view)}`)}</li>`).join('')}</ul>`+routine(g)+l:adders(g))}
  if(g.mode==='weight')c=`<ul><li>${dayCheck(g,checks(g)[0])}</li></ul><div class="cols"><div>${food(g)}</div><div>${weigh(view)}${trend('kg','Weight',pts('weight',q=>num(q.kg)),'kg')}</div></div>`;
  if(g.mode==='sleep')c=daily(g)+`<div class="cols">${nights()}</div>`;
  const wide=g.mode==='pieces'||g.mode==='weight'||g.mode==='sleep'||c.includes('class="lifts"');
  const edit=btn('goal',g.id,'Edit','plain ed','Edit '+g.name);let top;
  if(checks(g).length>1)top=`<div class="top bare"><div><h2>${esc(g.name)}</h2></div>${edit}</div>`;
  else if(habit(g)){const n=run(g),u=n.unit+(n.now===1?'':'s');
    top=`<div class="top">${glow(n)}<div><h2>${esc(g.name)}</h2><p class="dim">${n.now?`${u} in a row`:'No streak yet'}${g.mode==='streak'?`, ${thisWeek(g,b)}`:''}${n.fresh?' <mark>New best</mark>':''}</p></div>${edit}</div>`}
  else top=`<div class="top bare"><div><h2>${esc(g.name)}</h2></div>${edit}</div><div class="hd"><span>Level ${x.l}</span><span class="dim">${x.xp}/${x.need} XP</span></div><div class="fill lvl" role="progressbar" aria-label="Progress to level ${x.l+1}" aria-valuemin="0" aria-valuemax="${x.need}" aria-valuenow="${x.xp}"><i style="width:${x.xp/x.need*100}%"></i></div>`;
  return`<section class="goal ${wide?'wide':''}" data-goal="${esc(g.id)}">${top}${c}</section>`;
}
function heat(q,ev){
  const by={},W=q.weeks,cells=['<span></span>'];let mo='';for(const e of ev)(by[e.date]??=[]).push(e);
  for(let w=0;w<W;w++){const m=fmt(plus(q.from,w*7),{month:'short'});cells.push(`<span>${m!==mo&&!(w===0&&fmt(plus(q.from,7),{month:'short'})!==m)?m:''}</span>`);mo=m}
  for(let r=0;r<7;r++){cells.push(`<span>${r%2?'':fmt(plus(q.from,r),{weekday:'short'})}</span>`);
    for(let w=0;w<W;w++){const d=plus(q.from,w*7+r);if(d>q.end){cells.push('<span></span>');continue}
      const p=(by[d]||[]).length,t=fmt(d,{weekday:'long',month:'short',day:'numeric'})+': '+p+' done';
      cells.push(`<button data-do="day" data-id="${d}" data-k="d${d}" class="${d===view?'now':''}" title="${t}" aria-label="${t}" ${d>today?'disabled':''} style="${p?`background:var(--${p<2?'g1':p<4?'g2':p<6?'g3':'ink'})`:''}"></button>`)}}
  const a=by[view]||[],n=a.length;
  return`<div class="hd"><h2>${q.name}, day by day</h2><span class="dim">${n} done ${view===today?'today':fmt(view)}</span></div><div class="heat" style="--w:${W}">${cells.join('')}</div>
${a.length?`<details data-k="pts"><summary class="dim">What you did</summary><ul>${a.map(e=>`<li class="hd dim"><span>${esc(e.label)}</span></li>`).join('')}</ul></details>`:''}`;
}
// The quick log: today's sessions and checks only, as rows large enough to tap on a phone.
let logging=location.hash==='#log';try{logging||=localStorage.getItem('quicklog')==='1'}catch{}
function quick(){
  return goals().map(g=>{
    const cs=checks(g),lifting=list('lifts').some(x=>x.goal===g.id&&!x.hidden&&x.log?.length);
    const r=cs.length?cs.map(c=>`<li class="row">${dayCheck(g,c)}</li>`).concat(g.mode==='weight'?`<li>${weigh(today)}</li>`:[])
      :tasks(g).map(t=>{const n=logged(g,t).filter(x=>x.date===today).length,at=`data-goal="${esc(g.id)}" data-task="${esc(t.id)}"`,once=t.daily||lifting;
        return`<li class="row"><button class="do" data-do="${once?'flip':'task'}" ${at} data-k="q${esc(g.id+t.id)}" aria-pressed="${n>0}"><i></i><span>${esc(lifting&&planned(g)?planned(g)+' workout':t.name)}</span>${n>1?`<span>${n}</span>`:''}</button>${n&&!once?`<button class="less" data-do="untask" ${at} data-k="u${esc(g.id+t.id)}" aria-label="Remove one ${esc(t.name)}">−</button>`:''}</li>`});
    return r.length?`<section><h2 class="dim">${esc(g.name)}</h2><ul>${r.join('')}</ul></section>`:''}).join('');
}
$('log').onclick=()=>{logging=!logging;view=today;try{localStorage.setItem('quicklog',logging?'1':'0')}catch{}draw();scrollTo(0,0)};
function draw(){
  const b=block(),s=src(),ready=b&&KINDS.every(k=>s[k]);
  $('test').hidden=!test;$('try').hidden=!!test||!ready;$('link').hidden=!!test||!ready;$('log').hidden=!ready;$('log').textContent=logging?'Full page':'Quick log';$('log').setAttribute('aria-pressed',logging);document.body.classList.toggle('log',!!ready&&logging);$('quick').hidden=!ready||!logging;
  const open=list('short').filter(x=>!x.done).sort(byDue),done=list('short').filter(x=>x.done).sort((p,q)=>p.done<q.done?1:p.done>q.done?-1:num(q.at)-num(p.at));
  put($('short'),open.map(item).join(''));
  $('short-done').hidden=!done.length;$('short-done').firstElementChild.textContent=`Done (${done.length})`;put($('short-done').lastElementChild,done.map(item).join(''));
  if(!ready){$('head').textContent=s.settings&&s.goals&&!b?'no goals set up yet':'loading your goals';return}
  $('h-day').parentElement.hidden=view===today; // only another day needs a heading
  $('h-day').textContent=`Editing ${fmt(view,{weekday:'long',month:'long',day:'numeric'})}`;
  const ev=events(),q=thisQuarter(),m=monday(today),n=gap(q.from,m)/7+1,left=gap(today,q.end);
  $('head').textContent=`It's ${fmt(today,{weekday:'long',month:'long',day:'numeric'})}. ${today<q.start?`${q.name} starts ${fmt(q.start,gap(today,q.start)<7?{weekday:'long'}:undefined)}.`:`${q.name}, week ${n} of ${q.weeks}.${left<14?` Time to plan ${quarter(plus(q.end,1)).name}.`:''}`}`;
  $('sum').textContent=pl(ev.filter(e=>e.kind!=='bonus'&&inWeek(e.date,m)).length,'thing')+' done this week';
  if(logging)put($('quick'),quick());
  put($('heat'),heat(q,ev.filter(e=>e.kind!=='bonus')));
  put($('board'),goals().map(g=>goalCard(g,b,ev)).join(''));
  tick();
  if(test){tell();keepDemo()}
  moments(ev);
}
// Time left until midnight after the quarter's last day. The demo counts from its own date at the real time of day.
function tick(){
  if(!block()){$('clock').hidden=$('left').hidden=true;return}
  const q=thisQuarter();
  const t=new Date(),n=gap(today,q.end),s=86399-(t.getHours()*3600+t.getMinutes()*60+t.getSeconds()),two=x=>String(Math.floor(x)).padStart(2,'0');
  const parts=[[String(n),n===1?'day':'days'],[two(s/3600),'hr'],[two(s/60%60),'min'],[two(s%60),'sec']];
  $('clock').hidden=false;put($('clock'),parts.map(([v,u])=>`<span><b>${v}</b> ${u}</span>`).join(''));
  // The quarter as one bar: what is gone goes dark from the left, what is left stays lit and shrinks. Full until the quarter starts.
  const days=gap(q.start,q.end)+1,part=Math.min(100,(n*86400+s+1)/days/864);
  $('left').hidden=false;put($('left'),`<div class="hd"><span class="dim end">Until ${q.name} ends, ${fmt(q.end)}</span><span class="n">${part===100?'100':part.toFixed(5)}% left</span></div><div class="run-out" role="img" aria-label="${Math.round(part)}% of ${q.name} is left"><i style="width:${part}%"></i></div>`);
}
/* ---- a level-up or a new best turns the whole screen over for a moment ---- */
// seen holds each goal's level and record at the last draw of the same data, so only a change made while watching counts.
let seen=null,settled=false,turnT,endT;
const turned=()=>!$('moment').hidden&&!$('moment').className;
let queue=[]; // what is still to be shown, one screen each
function turnBack(){clearTimeout(turnT);clearTimeout(endT);queue=[];$('moment').hidden=true;$('moment').className=''}
function fade(ms){if(!turned())return;clearTimeout(endT);$('moment').style.setProperty('--out',ms+'ms');$('moment').className='out';endT=setTimeout(turnBack,ms)}
// Shows the next one. The first waits for the light to open up; later ones take its place on the same white screen.
function show(first){
  const[a,b,c]=queue.shift();$('moment').innerHTML=`<p style="--d:${first?0:-.8}s"><span>${esc(a)}</span><b>${esc(b)}</b><span>${esc(c)}</span></p>`;
  $('moment').hidden=false;endT=setTimeout(()=>onward(900),(playT?5200:7000)-(first?0:800));
}
function onward(ms){
  if(!turned())return;if(!queue.length)return fade(ms);
  clearTimeout(endT);$('moment').firstElementChild.className='gone';endT=setTimeout(()=>show(false),450);
}
function moments(ev){
  const now={},news=[],from=test||real,old=seen?.from===from&&(test||settled)?seen.now:null;
  for(const g of goals()){
    const l=level(habit(g)?0:sum(ev.filter(e=>e.goal===g.id).map(e=>e.pts)));now[g.id]=l.l;
    if(old?.[g.id]&&l.l>old[g.id])news.push([g.name,'Level '+l.l,`${l.need-l.xp} XP to level ${l.l+1}`]);
    if(habit(g))for(const c of checks(g).length?checks(g):[null]){
      const r=record(g,c||undefined),k=g.id+'~'+(c?.task||'');now[k]=r.fresh;
      if(old&&old[k]===false&&r.fresh)news.push([c?.name(g)||g.name,'New best',`${pl(r.now,r.unit)} in a row, up from ${r.was}`])}
  }
  seen={from,now};if(!old)turnBack();if(!news.length)return;
  if($('moment').className==='out')turnBack();
  const waiting=turned()||queue.length;queue.push(...news);if(!waiting)turnT=setTimeout(()=>show(true),playT?0:300);
}
$('moment').onclick=()=>onward(300);
document.addEventListener('keydown',e=>{if(turned()&&!['Tab','Shift','Control','Alt','Meta'].includes(e.key)){e.preventDefault();e.stopPropagation();onward(300)}},true);
// Moving over a chart locks the cursor to the nearest day; the arrow keys step through them.
let lit=null;
function unlight(){if(lit){for(const e of lit.f.querySelectorAll('.guide,.tip'))e.hidden=true;lit=null}}
function light(f,i){
  const c=charts[f.dataset.chart];if(!c)return;i=Math.max(0,Math.min(c.n-1,i));if(lit?.f===f&&lit.i===i)return;if(lit?.f!==f)unlight();lit={f,i};
  const g=f.querySelector('.guide'),t=f.querySelector('.tip'),w=f.querySelector('.c').clientWidth,x=c.x(i)*w;
  g.hidden=t.hidden=false;g.style.left=x+'px';t.textContent=c.read(i);t.style.left=Math.max(0,Math.min(w-t.offsetWidth,x-3))+'px';
}
const follow=e=>{
  const f=e.target.closest?.('[data-chart]'),c=f&&charts[f.dataset.chart];if(!c)return unlight();
  const r=f.querySelector('.c').getBoundingClientRect(),q=(e.clientX-r.left)/r.width;let b=0;for(let i=1;i<c.n;i++)if(Math.abs(c.x(i)-q)<Math.abs(c.x(b)-q))b=i;light(f,b);
};
document.addEventListener('pointermove',follow);document.addEventListener('pointerdown',follow);
document.addEventListener('focusout',unlight);
document.addEventListener('keydown',e=>{const f=e.target.matches?.('[data-chart]')&&e.target,k={ArrowLeft:-1,ArrowRight:1}[e.key],c=f&&charts[f.dataset.chart];if(!c||!k)return;e.preventDefault();light(f,lit?.f===f?lit.i+k:c.n-1)});

/* ---- actions ---- */
const pending=new Set(); // sessions still being saved, so quick taps each get their own entry
const find=(k,id)=>list(k).find(x=>x.id===id);
document.addEventListener('click',e=>{
  const t=e.target.closest('[data-do]');if(!t)return;const{do:a,id}=t.dataset;
  if(a==='task'){
    const g=t.dataset.goal,k=t.dataset.task,date=view,base=date+'~'+g+'~'+k,ids=new Set([...list('ticks').map(x=>x.id),...pending]);let n=1;
    if(find('goals',g)?.tasks?.find(x=>x.id===k)?.daily){ // a daily session is a plain on and off check
      const xs=list('ticks').filter(x=>x.goal===g&&x.task===k&&x.date===date);
      if(xs.length||pending.has(base)){for(const x of xs)save('ticks/'+x.id,r=>r.delete());return}}
    while(ids.has(n>1?base+'~'+n:base))n++;
    const to=n>1?base+'~'+n:base;pending.add(to);save('ticks/'+to,r=>r.set({goal:g,task:k,date})).then(()=>pending.delete(to));
  }else if(a==='flip'){
    const xs=list('ticks').filter(x=>x.goal===t.dataset.goal&&x.task===t.dataset.task&&x.date===view),date=view;
    if(xs.length)for(const x of xs)save('ticks/'+x.id,r=>r.delete());else save('ticks/'+date+'~'+t.dataset.goal+'~'+t.dataset.task,r=>r.set({goal:t.dataset.goal,task:t.dataset.task,date}));
  }else if(a==='csv'){$('csv').dataset.goal=id;$('csv').click()
  }else if(a==='untask'){
    const x=list('ticks').filter(x=>x.goal===t.dataset.goal&&x.task===t.dataset.task&&x.date===view).sort((p,q)=>p.id.length-q.id.length||(p.id<q.id?-1:1)),daily=find('goals',t.dataset.goal)?.tasks?.find(q=>q.id===t.dataset.task)?.daily;
    for(const q of daily?x:x.slice(-1))save('ticks/'+q.id,r=>r.delete());
  }else if(a==='met'){
    const g=find('goals',id),c=g&&checks(g).find(c=>c.task===t.dataset.task),date=view;if(c)save('ticks/'+date+'~'+id+'~'+c.task,ticked(g,c,date)?r=>r.delete():r=>r.set({goal:id,task:c.task,date}));
  }else if(a==='short'){
    const x=find('short',id);if(!x)return;const was=x.done||null,done=was?null:today;
    save('short/'+id,r=>r.update({done})).then(ok=>ok&&done&&say('Done',()=>save('short/'+id,r=>r.update({done:was}))));
  }else if(a==='piece'||a==='reopen'){
    const x=find('miles',id);if(!x)return;const was=x.pieces||[];
    const i=a==='piece'?+t.dataset.i:was.reduce((m,p,j)=>p.done&&(m<0||p.done>=was[m].done)?j:m,-1);if(!was[i])return;
    const pieces=was.map((p,j)=>j===i?{...p,done:p.done?null:view}:p);
    save('miles/'+id,r=>r.update({pieces})).then(ok=>{if(!ok||!pieces[i].done)return;
      const all=pieces.every(p=>p.done);say(all?`Subgoal complete, plus ${PIECE+num(x.pts)} points`:`Piece finished, plus ${PIECE} points`,()=>save('miles/'+id,r=>r.update({pieces:was})))});
  }else if(a==='day'){view=id;draw()}
  else{const k={edit:'short','sub-edit':'miles',goal:'goals'}[a],x=k&&find(k,id);if(x)openEdit({...x,k})}
});
document.addEventListener('submit',e=>{const f=e.target.closest('.weigh');if(!f)return;e.preventDefault();
  const d=f.dataset.date,kg=Math.round(f.querySelector('input').value*10)/10,was=find('weight',d);if(!(kg>0))return;
  save('weight/'+d,r=>r.set({...(was?strip(was):{}),kg})).then(ok=>ok&&say(`Weight saved, ${kg} kg`,()=>save('weight/'+d,r=>was?r.set(strip(was)):r.delete())))});
const E={title:'e-title',pts:'e-pts',target:'e-target',bed:'e-bed',kcal:'e-kcal',protein:'e-protein',carbs:'e-carbs',fat:'e-fat',due:'e-due',list:'e-list'};
function openEdit(x){const m=x.k==='miles'?find('goals',x.goal)?.mode:x.k==='goals'?'t-'+x.mode:x.k;if(x.pieces&&x.list==null)x.list=x.pieces.map(p=>p.t).join('\n');if(x.macros)x={...x,...x.macros};if(x.k==='goals')x={...x,title:x.name};
  editing={id:x.id,k:x.k,mode:x.mode};$('h-ed').textContent=x.k==='miles'?'Edit subgoal':'Edit goal';
  for(const l of $('e-form').querySelectorAll('[data-for]'))l.hidden=!l.dataset.for.split(' ').includes(m);
  for(const[f,i]of Object.entries(E))$(i).value=x[f]??'';$('ed').showModal()}
$('e-del').onclick=()=>{const x=editing&&find('short',editing.id);$('ed').close();if(x)save('short/'+x.id,r=>r.delete()).then(ok=>ok&&say('Deleted',()=>save('short/'+x.id,r=>r.set(strip(x)))))};
$('e-no').onclick=()=>$('ed').close();$('ed').onclose=()=>editing=null;
$('e-form').onsubmit=async e=>{e.preventDefault();if(!editing)return;const{id,k}=editing,title=$('e-title').value.trim(),due=$('e-due').value||null;let o;
  if(!title)return $('e-title').focus();
  if(k==='goals'){
    if(editing.mode==='sleep'){const t=+$('e-target').value;if(!(t>0))return $('e-target').focus();if(!$('e-bed').value)return $('e-bed').focus();o={name:title,target:t,bed:$('e-bed').value}}
    else if(editing.mode!=='weight')o={name:title};
    else{const macros={};for(const[f]of FOOD){const v=+$('e-'+f).value;if(!(v>0))return $('e-'+f).focus();macros[f]=v}o={name:title,macros}}}
  else{
    if(k==='miles'){const old=find('miles',id),m=find('goals',old?.goal)?.mode;if(!due)return $('e-due').focus();o={title,due};
      if(m==='pieces'){const had=[...(old.pieces||[])];o.pieces=$('e-list').value.split('\n').map(s=>s.trim()).filter(Boolean).slice(0,40).map(t=>{const i=had.findIndex(p=>p.t===t);return i<0?{t,done:null}:had.splice(i,1)[0]})}}
    else o={title,pts:+$('e-pts').value,due}}
  if(await save(k+'/'+id,r=>r.update(o)))$('ed').close()};
// Size and due date only show while a goal is being added.
const opts=()=>$('q-opts').hidden=!($('q-title').value||$('q-form').contains(document.activeElement));
$('q-title').addEventListener('input',opts);$('q-form').addEventListener('focusin',opts);document.addEventListener('click',e=>{if(!$('q-title').value&&!$('q-form').contains(e.target)){$('q-title').blur();$('q-opts').hidden=true}});
const pick=()=>$('q-pick').hidden=$('q-due').value!=='pick';
$('q-due').onchange=()=>{pick();if($('q-due').value==='pick'){if(!$('q-date').value)$('q-date').value=plus(today,7);$('q-date').focus()}};
$('q-form').onsubmit=async e=>{e.preventDefault();
  const title=$('q-title').value.trim();if(!title){$('q-title').focus();return}
  if(!src().short||(!db&&!test)){say('Your goals are still loading. Try again in a moment.');return}
  const v=$('q-due').value,due=v===''?null:v==='pick'?$('q-date').value||null:v==='w'?plus(monday(today),6):plus(today,+v);
  const o={title,pts:+document.querySelector('[name=q]:checked').value,due,goal:null,done:null,at:Date.now()};
  $('q-title').value='';$('q-title').focus();
  const id=test?'t'+Date.now():db.collection('short').doc().id;
  if(await save('short/'+id,r=>r.set(o))){$('q-1').checked=true;$('q-due').value='';$('q-date').value='';pick()}
  else if(!$('q-title').value)$('q-title').value=title};
$('d-now').onclick=()=>{view=today;draw()};
$('undo').onclick=()=>{$('toast').hidden=true;undoFn?.()};
setInterval(()=>{const k=key(new Date());if(!test&&k!==today){if(view===today)view=k;today=k;draw()}else tick()},1000);

/* ---- Strong export: imports.js reads it, here for a file picked on the page and on Supabase for one sent from the phone ---- */
async function importStrong(file,goal){
  let f=null;try{f=Imports.readStrong(await file.text())}catch{}
  if(!f){say("That file doesn't look like a Strong export. Nothing was changed.");return}
  const p=Imports.planStrong(f,{lifts:list('lifts'),ticks:list('ticks'),goal,task:tasks(find('goals',goal)||{})[0]?.id,start:block().start,today});
  for(const[k,id,o]of p.jobs)if(!await save(k+'/'+id,r=>r.set(o)))return;
  say(p.say);
}
$('csv').onchange=()=>{const f=$('csv').files[0],g=$('csv').dataset.goal;$('csv').value='';if(f)importStrong(f,g)};

/* ---- demo: the same page on made-up watch, glasses and session entries held in memory ---- */
// "mine" starts tomorrow from the real entries: only the devices are simulated, sessions are logged by hand,
// and the copy is kept in settings/demo so it is still there after a reload.
// The sample week is written out so it can be followed day by day. sleep: hours, time asleep. food: kcal, protein, carbs, fat.
const DEMO=[
  {sleep:[7.3,'23:42'],food:[2480,112,341,70],kg:69.8,wo:'Push',did:['code','block','foot'],pieces:1},
  {sleep:[8.2,'22:51'],food:[2740,131,388,77],kg:70.1,did:['code','code','push','foot'],pieces:1},
  {sleep:[8.1,'22:47'],food:[2715,128,384,76],kg:69.9,wo:'Pull',did:['block','slow'],pieces:1},
  {sleep:[8.4,'22:38'],food:[2790,134,392,79],kg:70.3,did:['code','video','foot'],pieces:1},
  {sleep:[6.8,'00:25'],food:[2310,104,322,68],kg:70.2,wo:'Abs',did:['log'],pieces:0},
  {sleep:[8.3,'22:55'],food:[2760,129,390,78],kg:70.4,did:['block','slow','push'],pieces:2},
  {sleep:[8.5,'22:44'],food:[2730,133,383,75],kg:70.3,did:['foot'],pieces:1}];
// The month: a slow start, a bad few days in week 3, then steadier than before.
const MONTH=31,LATER=[{on:2,by:4,title:'Email a lab about rotations',pts:3},{on:9,by:11,title:'Book a posture check',pts:1},{on:17,by:22,title:'Update resume',pts:3},{on:24,by:29,title:'Ask a friend to review my repo',pts:5}];
const HOW={month:t=>{const n=t*num(block().weeks)*7;return n>=15&&n<19?.3:Math.min(.97,.66+.33*n/30)},mine:()=>.85,week:()=>.85,steady:()=>.8,slow:t=>.95-.75*t,strong:()=>.97};
function live1(d){ // everything that happens on day d; in "mine" only what the devices send
  const b=block(),r=test.rnd,D=test.data,n=gap(b.start,d),wd=(day(d).getDay()+6)%7,p=HOW[test.how](n/(num(b.weeks)*7)),q=x=>Math.round(x*10)/10,s=test.how==='week'&&DEMO[n];
  const G=m=>D.goals.find(g=>g.mode===m),tick=(g,t)=>{const k=d+'~'+g.id+'~'+t.id,c=D.ticks.filter(x=>x.id===k||x.id.startsWith(k+'~')).length;D.ticks.push({id:c?k+'~'+(c+1):k,goal:g.id,task:t.id,date:d})};
  const zz=G('sleep'),h=s?s.sleep[0]:num(zz.target)-1.5+p*1.9+(r()-.5)*1.4,deep=q(h*(.14+r()*.06)),rem=q(h*(.2+r()*.06)),at=Math.round(mins(zz.bed)+(.75-p)*70+(r()-.5)*60)%1440;
  D.sleep.push({id:d,deep,rem,core:q(h-deep-rem),awake:q(.2+r()*.5),start:s?s.sleep[1]:String(Math.floor(at/60)).padStart(2,'0')+':'+String(at%60).padStart(2,'0')});
  const mac=G('weight').macros,good=r()<p*.85;D.food.push({id:d,...Object.fromEntries(FOOD.map(([k],i)=>[k,s?s.food[i]:Math.round(num(mac[k])*(good?1+r()*.05:.78+r()*.24))]))});
  test.kg=s?s.kg:(test.kg??70)+(p-.45)*.055;D.weight.push({id:d,kg:s?s.kg:q(test.kg+(r()-.5)*.8)});
  if(test.how==='mine')return;
  for(const g of D.goals)for(const t of tasks(g)){
    const had=D.ticks.filter(x=>x.goal===g.id&&x.task===t.id&&inWeek(x.date,monday(d))).length,lifting=D.lifts.some(x=>x.goal===g.id);
    const k=s?lifting?+!!s.wo:s.did.filter(x=>x===t.id).length:+(had<num(t.per)&&r()<p*Math.min(1,(num(t.per)-had)/(7-wd)*1.15));
    for(let i=0;i<k;i++)tick(g,t);
    if(k&&lifting){const wo=s?s.wo:['Push','Pull','Abs'][D.ticks.filter(x=>x.goal===g.id&&x.task===t.id&&x.date<d).length%3];
      for(const x of D.lifts.filter(x=>x.goal===g.id&&!x.hidden&&x.group===wo).sort((a,c)=>c.log.length-a.log.length).slice(0,4)){const l=x.log.at(-1);let w=num(l.w),e=num(l.r)+(r()-.25)*1.2*p+(wo==='Abs'?.6*p:0);if(e>9.5){w=Math.round(w*1.04/2.5)*2.5+(w<30?2.5:0);e=6.5}x.log.push({d,w,r:q(Math.max(4,e))})}}}
  if(test.how==='month')for(const x of LATER){if(n===x.on)D.short.push({id:'m'+x.on,title:x.title,pts:x.pts,due:plus(d,x.by-x.on+1),goal:null,done:null,at:x.on});if(n===x.by)D.short.find(q=>q.id==='m'+x.on).done=d}
  for(let i=s?s.pieces:+(r()<(test.how==='month'?.62:.38)*p*p);i>0;i--){const x=D.miles.filter(x=>x.goal===G('pieces').id).sort(byDue).find(x=>x.pieces?.some(q=>!q.done));if(x)x.pieces.find(q=>!q.done).done=d}
}
const seeded=s=>()=>{s=s*16807%2147483647;return s/2147483647};
// The month plays by itself, one day at a time, until it is paused or done.
let playT=null;
const stop=()=>{clearInterval(playT);playT=null};
const nextDay=()=>{today=plus(today,1);live1(today);view=today;draw()};
function play(){
  if(gap(block().start,today)>=MONTH-1)startTest('month',1);
  stop();playT=setInterval(()=>{if(document.hidden||!$('moment').hidden)return;nextDay();if(gap(block().start,today)>=MONTH-1){stop();tell()}},1000);tell();
}
let kept='',keepT,lastMine=null;
function startMine(over){
  const old=!over&&(lastMine||real.settings.find(x=>x.id==='demo'));$('t-jump').value='mine,1';
  if(old){test={how:'mine',rnd:seeded(gap(block().start,old.day)*7919+11),kg:old.kg,data:JSON.parse(old.data)};today=old.day;
    for(const g of test.data.goals){const r=real.goals.find(x=>x.id===g.id);if(r)g.tasks=JSON.parse(JSON.stringify(r.tasks||[]))}}
  else{today=plus(key(new Date()),1);test={how:'mine',rnd:seeded(gap(block().start,today)*7919+11),kg:real.weight.map(x=>x).sort((a,b)=>a.id<b.id?-1:1).at(-1)?.kg,data:JSON.parse(JSON.stringify({...real,settings:real.settings.filter(x=>x.id!=='demo')}))};live1(today)}
  view=today;$('toast').hidden=true;draw();
}
function keepDemo(){
  if(test.how!=='mine'||!db)return;const data=JSON.stringify(test.data);if(data===kept)return;kept=data;
  const o={day:today,kg:test.kg??null,data};lastMine=o;clearTimeout(keepT);keepT=setTimeout(()=>db.doc('settings/demo').set(o).catch(()=>{kept=''}),700);
}
function startTest(how,days){
  const rnd=seeded(20270104),copy=k=>JSON.parse(JSON.stringify(real[k]||[]));
  test={how,rnd,n:days,data:{settings:copy('settings'),goals:copy('goals'),miles:copy('miles').map(x=>x.pieces?{...x,pieces:x.pieces.map(p=>({...p,done:null}))}:x),lifts:copy('lifts').map(x=>({...x,log:x.log.filter(l=>l.d<block().start)})).filter(x=>x.log.length),ticks:[],sleep:[],weight:[],food:[],
    short:how==='month'?[]:[{id:'o1',title:'Email a lab about rotations',pts:3,due:plus(real.settings.find(x=>x.id==='block').start,4),goal:null,done:null,at:1}]}};
  for(let i=0;i<days;i++){today=plus(block().start,i);live1(today)}
  view=today;$('toast').hidden=true;draw();
}
function tell(){ // one line on what the devices sent and what was done that day
  const n=gap(block().start,today)+1,f=(k)=>list(k).find(x=>x.id===today),z=f('sleep'),e=f('food'),kg=f('weight'),count={};
  for(const x of list('ticks'))if(x.date===today){const t=list('goals').find(g=>g.id===x.goal)?.tasks?.find(t=>t.id===x.task);if(t)count[t.name.split(',')[0]]=(count[t.name.split(',')[0]]||0)+1}
  const wo=list('lifts').find(x=>x.log.at(-1)?.d===today)?.group,done=list('miles').flatMap(x=>x.pieces||[]).filter(p=>p.done===today).length;
  const you=Object.entries(count).map(([k,c])=>(wo&&/workout/i.test(k)?wo+' workout':k)+(c>1?' ×'+c:'')).concat(done?[pl(done,'piece')+' finished']:[]);
  const mine=test.how==='mine';
  const month=test.how==='month';$('t-play').hidden=!month;$('t-play').textContent=playT?'Pause':n>=MONTH?'Play again':'Play';$('t-say').setAttribute('aria-live',playT?'off':'polite');
  $('t-over').hidden=!mine;$('t-back').hidden=mine;$('t-day').disabled=n>=num(block().weeks)*7;
  const dev=`Watch: ${one(asleep(z))} h asleep from ${clock(mins(z.start))}. Glasses: ${e.kcal.toLocaleString('en-US')} calories, ${e.protein} g protein, ${one(kg.kg)} kg.`;
  if(mine){$('t-head').textContent=`Demo. Your own entries carried over to ${fmt(today,{weekday:'long',month:'long',day:'numeric'})}, with a simulated watch and glasses.`;
    $('t-say').textContent=dev;return}
  if(month&&n===MONTH&&!playT){ // the month in one line
    const lv=goals().filter(habit).flatMap(g=>(checks(g).length>1?checks(g):[undefined]).map(c=>{const n=run(g,c);return`${(c?c.name(g):g.name).toLowerCase()} ${pl(n.now,n.unit)}`})),ps=list('miles').flatMap(x=>x.pieces||[]).filter(p=>p.done).length,k=list('ticks').length;
    $('t-head').textContent=`Demo month finished: ${k} sessions and ${ps} finished pieces.`;$('t-say').textContent=`Streaks: ${lv.join(', ')}.`;$('t-back').disabled=false;return}
  $('t-head').textContent=`Demo, day ${n}. Watch and glasses connected, all entries simulated.`;
  $('t-say').textContent=`${dev} You: ${you.join(', ')||'rest day'}.`;
  $('t-back').disabled=n<2;
}
$('try').onclick=()=>{$('t-jump').value='month,1';startTest('month',1);play();scrollTo(0,0)};
$('t-jump').onchange=()=>{stop();const[h,n]=$('t-jump').value.split(',');if(h==='mine')startMine();else{startTest(h,+n);if(h==='month')play()}};
$('t-play').onclick=()=>{if(playT){stop();tell()}else play()};
$('t-over').onclick=()=>startMine(true);
$('t-back').onclick=()=>{stop();startTest(test.how,gap(block().start,today))};
$('t-day').onclick=()=>{stop();nextDay()};
$('t-off').onclick=()=>{stop();test=null;$('toast').hidden=true;today=view=key(new Date());draw()};

/* ---- your saved entries, in Supabase ----
   This key is meant to be public. It opens nothing by itself: the database only returns rows to the person who signed in. */
const SITE='https://sofvjkfppdhkugoderbv.supabase.co',KEY='sb_publishable_qNazpqpWOErhHy1Wt1ziyg_x9m2AMWZ';
const sb=self.supabase.createClient(SITE,KEY,{auth:{storageKey:'goal-tracker',detectSessionInUrl:false}});
const note=t=>{$('note').textContent=t;$('note').hidden=!t};
const PAGE=1000,LOST="Your saved goals can't be reached right now. This page keeps trying.";
let who=null,stamp='',changes=0,writing=0,pulling=null;
const answer=({data,error,status})=>{if(error){const e=new Error(error.message);e.code=!status||status>=500?'unavailable':error.code;throw e}return data};
const table=()=>sb.from('entries');
// Shows a saved change at once, then the next check compares it with the database.
function keep(k,id,data){
  const a=(real[k]||[]).filter(x=>x.id!==id);if(data)a.push({...data,id});
  real[k]=a.sort((p,q)=>p.id<q.id?-1:1);if(!test)draw();
}
async function change(user,fn){writing++;try{const r=await fn();if(who===user)r()}finally{writing--;changes++}}
const doc=path=>{const at=path.indexOf('/'),kind=path.slice(0,at),id=path.slice(at+1),user=who;return{id,
  set:data=>change(user,async()=>{answer(await table().upsert({owner:user,kind,id,data},{onConflict:'owner,kind,id'}));return()=>keep(kind,id,data)}),
  update:patch=>change(user,async()=>{const data=answer(await sb.rpc('merge_entry',{p_kind:kind,p_id:id,p_patch:patch}));if(!data)throw new Error('This entry is gone');return()=>keep(kind,id,data)}),
  delete:()=>change(user,async()=>{answer(await table().delete().match({owner:user,kind,id}));return()=>keep(kind,id,null)})}};
const store={doc,collection:k=>({doc:()=>doc(k+'/'+crypto.randomUUID())})};
// Reads everything, but only when something changed since the last read, here or on another device.
async function pull(){
  if(!who||pulling)return pulling;
  const user=who;
  pulling=(async()=>{
    try{
      const now=answer(await sb.rpc('entries_stamp'));
      if(now!==stamp&&!writing){
        const before=changes,rows=[];
        for(let from=0;;from+=PAGE){const got=answer(await table().select('kind,id,data').order('kind').order('id').range(from,from+PAGE-1));rows.push(...got);if(got.length<PAGE)break}
        if(user!==who||before!==changes||writing)return; // something was saved meanwhile: the next check reads again
        for(const k of KINDS)real[k]=rows.filter(r=>r.kind===k).map(r=>({...r.data,id:r.id})).sort((p,q)=>p.id<q.id?-1:1);
        stamp=now;db=store;if(!test)draw();settled=true;
      }
      if(user===who)note('');
    }catch(e){console.error(e);if(user===who)note(LOST)}
  })().finally(()=>pulling=null);
  return pulling;
}
function session(s){
  const id=s?.user?.id||null;if(id===who&&(id||!$('in').hidden))return;
  who=id;stamp='';db=null;settled=false;seen=null;lastMine=null;kept='';clearTimeout(keepT);stop();test=null;undoFn=null;$('toast').hidden=true;if($('ed').open)$('ed').close();if($('ph').open)$('ph').close();if(!id)hold('');
  today=view=key(new Date());for(const k of KINDS)real[k]=null;
  for(const i of['short','heat','board','quick','clock','sum']){$(i).innerHTML='';$(i)._h=null}
  document.body.classList.toggle('away',!id);$('in').hidden=!!id;$('out').hidden=!id;note('');draw();
  if(id)pull();
}
$('in').onsubmit=async e=>{e.preventDefault();
  const say=t=>{$('in-note').textContent=t;$('in-note').hidden=!t};say('');$('in-go').disabled=true;
  const{error}=await sb.auth.signInWithPassword({email:$('in-email').value.trim(),password:$('in-pass').value});
  $('in-go').disabled=false;
  if(!error){$('in-pass').value='';return}
  say(error.code==='invalid_credentials'?"That email and password don't match.":error.code==='email_not_confirmed'?'This login still needs its email confirmed.':!error.status||error.status>=500?"The sign-in service can't be reached. Check your connection and try again.":error.status===429?'Too many tries. Wait a minute, then try again.':error.message)};

/* ---- connecting the iPhone: Health Auto Export and Strong send to the "intake" function on Supabase ----
   The key is made here and only its SHA-256 is saved. It stays in this browser until Done, so switching apps to paste it doesn't lose it. */
const INTAKE=SITE+'/functions/v1/intake',HELD='phone-key',keys=()=>sb.from('device_keys');
const held=()=>{try{return localStorage.getItem(HELD)||''}catch{return heldNow}};let heldNow='';
const hold=k=>{heldNow=k;try{k?localStorage.setItem(HELD,k):localStorage.removeItem(HELD)}catch{}};
const sha=async t=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t)))].map(b=>b.toString(16).padStart(2,'0')).join('');
// Opens Health Auto Export with everything filled in: sleep only, as separate pieces, about every hour.
const setup=k=>'com.HealthExport://automation?'+Object.entries({url:INTAKE,name:'Goal tracker sleep',datatype:'healthMetrics',format:'json',exportversion:'v2',metrics:'Sleep Analysis',aggregatedata:'false',aggregatesleep:'false',period:'none',syncinterval:'hours',syncquantity:'1',notifyonupdate:'false',notifywhenrun:'false',headers:'x-key,'+k,enabled:'true'}).map(([n,v])=>n+'='+encodeURIComponent(v).replace(/%2C/g,',')).join('&');
let linkT=0;
async function linked(){
  const t=++linkT,b=$('ph-body');let row;
  try{row=answer(await keys().select('hash,sleep_at,strong_at,sleep_say').maybeSingle())}catch{if(t===linkT)b.innerHTML="<p>This can't be reached right now. Try again in a moment.</p>";return}
  let k=held();if(k&&(!row||await sha(k)!==row.hash)){hold('');k=''}
  if(t!==linkT)return;
  const at=(n,v,say)=>`<p>${n}: ${v?'last arrived '+new Date(v).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'nothing yet'}${say?'. '+esc(say):''}</p>`;
  b.innerHTML=(row?`<div class="dim">${at('Sleep',row.sleep_at,row.sleep_say)}${at('Strong',row.strong_at)}</div>`:'<p>Make a key on your iPhone, so only your phone can send to this page.</p>')
    +(k?`<h3>Sleep</h3><a class="btn" id="ph-open" href="${esc(setup(k))}">Set up Health Auto Export</a><h3>Strong</h3><p class="dim">Paste these into your shortcut</p><div class="two"><button type="button" data-copy="address">Copy address</button><button type="button" data-copy="key">Copy key</button></div>`
      :row?'<p class="dim">The key was only shown once. A new one replaces it, so both apps need setting up again.</p>':'')
    +`<div class="end">${row?'<button type="button" class="plain" id="ph-off">Turn off</button>':''}${k?'':`<button type="button" class="${row?'plain':'main'}" id="ph-make">Make a ${row?'new ':''}key</button>`}<button type="button" class="${k?'main':''}" id="ph-done">${k?'Done':'Close'}</button></div>`;
}
$('link').onclick=()=>{$('ph-body').innerHTML='<p class="dim">Loading</p>';$('ph').showModal();linked()};
$('ph').addEventListener('click',async e=>{
  const t=e.target.closest('button');if(!t)return;
  if(t.id==='ph-done'){hold('');$('ph').close();return}
  if(t.dataset.copy){const was=t.textContent;try{await navigator.clipboard.writeText(t.dataset.copy==='key'?held():INTAKE);t.textContent='Copied'}catch{t.textContent="Couldn't copy"}setTimeout(()=>t.textContent=was,1500);return}
  if(t.id!=='ph-make'&&t.id!=='ph-off')return;
  if(t.dataset.sure===undefined&&(t.id==='ph-off'||t.classList.contains('plain'))){t.dataset.sure='';t.textContent=t.id==='ph-off'?'Tap again to turn off':'Tap again to replace';return}
  t.disabled=true;hold('');
  try{
    answer(await keys().delete().eq('owner',who));
    if(t.id==='ph-make'){const k=[...crypto.getRandomValues(new Uint8Array(20))].map(b=>b.toString(16).padStart(2,'0')).join('');answer(await keys().insert({owner:who,hash:await sha(k)}));hold(k)}
  }catch(e){console.error(e)}
  linked()});
$('out').onclick=()=>sb.auth.signOut({scope:'local'});
// Another device's entries show up within half a minute, or as soon as you come back to this page.
setInterval(()=>{if(!document.hidden)pull()},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)pull()});addEventListener('online',()=>pull());addEventListener('focus',()=>pull());
draw();
sb.auth.onAuthStateChange((event,s)=>setTimeout(()=>session(s))); // also runs once at the start, with the saved sign-in
}
