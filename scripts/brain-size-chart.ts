/** Draws the runs of scripts/brain-size.ts as one page that reloads itself while they go on. */
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export interface Check { /** What `top` and `rest` were measured against. */ groups?: [string, string]; robot: string; hidden: string; seed: number; round: number; top: number; rest: number; spar: number | null; stop: string }

export function draw(dir: string) {
  const all: Check[] = readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().flatMap(f => readFileSync(`${dir}/${f}`, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Check));
  // Written aside and moved into place, as several runs draw the same page.
  const tmp = `${dir}/.index-${process.pid}.html`;
  writeFileSync(tmp, page(JSON.stringify(all)));
  renameSync(tmp, `${dir}/index.html`);
}

const page = (data: string) => `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Brain size</title>
<style>
:root{color-scheme:light;--bg:#fff;--ink:#191919;--dim:#666;--grid:#e6e6e6;--s1:#257de0;--s2:#f47230;--s3:#00b894}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#191919;--ink:#efefef;--dim:#9c9c9c;--grid:#333;--s1:#338ced;--s2:#e76624;--s3:#00a888}}
body{background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,sans-serif;margin:24px auto;max-width:1080px;padding:0 20px}
h1{font-size:20px;margin:0}h2{font-size:14px;margin:0 0 4px}p{color:var(--dim);margin:4px 0 14px}
#key{display:flex;gap:20px;margin-bottom:16px}#key i,#tip i{display:inline-block;width:16px;height:0;border-top:2px solid;vertical-align:middle;margin-right:6px}
#charts{display:grid;grid-template-columns:1fr 1fr;gap:24px}svg{width:100%;display:block;overflow:visible}text{fill:var(--dim);font-size:11px}
#tip{position:fixed;display:none;background:var(--bg);border:1px solid var(--grid);border-radius:6px;padding:6px 10px;pointer-events:none;font-size:12px}
table{border-collapse:collapse;margin-top:8px}td,th{padding:3px 14px 3px 0;text-align:right;font-variant-numeric:tabular-nums}
@media(max-width:700px){#charts{grid-template-columns:1fr}}
</style>
<h1>Does a bigger brain learn to fight better?</h1>
<p>Win rate in separate test fights, by sparring rounds. Lines average the last three checks; dots are single checks. Each line is one run: runs of the same colour differ only in their random seed, so the gap between them is luck. The page reloads every 30 seconds until all runs have ended.</p>
<div id="key"></div><div id="charts"></div>
<details><summary>All numbers</summary><table id="table"></table></details><div id="tip"></div>
<script type="module">
const data=${data};
const el=(p,n,a={},t)=>{const e=n[0]==='*'?document.createElement(n.slice(1)):document.createElementNS('http://www.w3.org/2000/svg',n);for(const k in a)e.setAttribute(k,a[k]);if(t!==undefined)e.textContent=t;p.append(e);return e};
const $=s=>document.querySelector(s),order=['16','32,32','none'],name=h=>h==='16'?'Standard (16)':h==='none'?'Simple (no hidden layer)':'Bigger ('+h+')';
const kinds=order.filter(h=>data.some(d=>d.hidden===h)),color=h=>'var(--s'+(order.indexOf(h)+1)+')',runs=new Map();
for(const d of data){const k=d.robot+'|'+d.hidden+'|'+d.seed;if(!runs.has(k))runs.set(k,[]);runs.get(k).push(d)}
const seeds=[...new Set(data.map(d=>d.seed))].sort((x,y)=>x-y),dash=['','7 4','2 4'],style=s=>['solid','dashed','dotted'][seeds.indexOf(s)%3];
const key=(p,c,s)=>{const i=el(p,'*i');i.style.color=c;i.style.borderTopStyle=style(s)};
for(const h of kinds){const s=el($('#key'),'*span');key(s,color(h),seeds[0]);s.append(name(h))}
if(seeds.length>1)for(const d of seeds){const s=el($('#key'),'*span');key(s,'var(--dim)',d);s.append('Seed '+d)}
const W=500,H=250,L=34,B=24,top=Math.max(400,...data.map(d=>d.round)),X=r=>L+(W-L-8)*r/top,Y=v=>8+(H-B-8)*(1-v/100);
for(const robot of [...new Set(data.map(d=>d.robot))])for(const [f,title] of (g=>[['top',g[0]],['rest',g[1]]])(data[0].groups??['against the top three','against the other house robots'])){
  const box=el($('#charts'),'*div');el(box,'*h2',{},robot[0].toUpperCase()+robot.slice(1)+' '+title);
  const svg=el(box,'svg',{viewBox:'0 0 '+W+' '+H});
  for(const v of [0,25,50,75,100]){el(svg,'line',{x1:L,x2:W-8,y1:Y(v),y2:Y(v),stroke:'var(--grid)'});el(svg,'text',{x:L-6,y:Y(v)+4,'text-anchor':'end'},v+'%')}
  for(let r=0;r<=top;r+=top>1200?500:top>500?200:100)el(svg,'text',{x:X(r),y:H-6,'text-anchor':'middle'},r);
  const mine=[...runs.values()].filter(r=>r[0].robot===robot).map(r=>({r,s:r.map((_,i)=>{const w=r.slice(Math.max(0,i-2),i+1);return w.reduce((p,c)=>p+c[f],0)/w.length})}));
  for(const {r,s} of mine){const c=color(r[0].hidden);r.forEach(d=>el(svg,'circle',{cx:X(d.round),cy:Y(d[f]),r:2,fill:c,opacity:.35}));
    el(svg,'polyline',{points:r.map((d,i)=>X(d.round)+','+Y(s[i])).join(' '),fill:'none',stroke:c,'stroke-width':2,'stroke-linejoin':'round','stroke-dasharray':dash[seeds.indexOf(r[0].seed)%3]});
    el(svg,'circle',{cx:X(r.at(-1).round),cy:Y(s.at(-1)),r:4,fill:c,stroke:'var(--bg)','stroke-width':2})}
  const hair=el(svg,'line',{y1:8,y2:H-B,stroke:'var(--dim)',visibility:'hidden'}),tip=$('#tip');
  svg.onpointermove=e=>{const b=svg.getBoundingClientRect(),q=((e.clientX-b.left)*W/b.width-L)/(W-L-8)*top,rs=[...new Set(mine.flatMap(m=>m.r.map(d=>d.round)))],at=rs.reduce((p,c)=>Math.abs(c-q)<Math.abs(p-q)?c:p);
    hair.setAttribute('x1',X(at));hair.setAttribute('x2',X(at));hair.setAttribute('visibility','visible');tip.replaceChildren();el(tip,'*div',{},'Round '+at);
    for(const {r,s} of mine){const i=r.findIndex(d=>d.round===at);if(i<0)continue;const o=el(tip,'*div');key(o,color(r[0].hidden),r[0].seed);el(o,'*b',{},s[i].toFixed(1)+'%');o.append(' '+name(r[0].hidden)+', seed '+r[0].seed+', this check '+r[i][f].toFixed(1)+'%')}
    tip.style.display='block';tip.style.left=Math.min(e.clientX+14,innerWidth-300)+'px';tip.style.top=e.clientY+14+'px'};
  svg.onpointerleave=()=>{hair.setAttribute('visibility','hidden');tip.style.display='none'};
}
const row=(cells,t)=>{const tr=el($('#table'),'*tr');cells.forEach(c=>el(tr,t,{},c))};
row(['Robot','Brain','Seed','Round','First chart','Second chart','Status'],'*th');
for(const d of data)row([d.robot,name(d.hidden),d.seed,d.round,d.top.toFixed(1)+'%',d.rest.toFixed(1)+'%',d.stop],'*td');
if([...runs.values()].some(r=>!r.at(-1).stop))setTimeout(()=>location.reload(),30000);
</script></html>`;
