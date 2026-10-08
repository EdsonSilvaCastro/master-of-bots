#!/usr/bin/env node
// ============================================================
// NERV Research — Onchain composite-score backtest (Criterio 3)
//
// Question: does unit-02's composite score predict forward returns
// net of costs? Same bar as EDGE.md (no lookahead, 0.075%/side).
//
// Method:
//   - Each archived composite_scores row is matched to the FIRST
//     full hourly close after its timestamp (no lookahead).
//   - Spearman IC vs 4h/12h/24h forward return, t-stat adjusted
//     for overlap (scores arrive ~every 4h).
//   - Per-component IC (components are already weight-scaled).
//   - Sim: enter |score| >= 5, hold 24h, one position/asset.
//   - Eras split at 2026-08-04 (netflow -> sentiment weights).
//
// Usage:
//   node scripts/export-composite-scores.mjs   # on the VPS -> scores.json
//   node research/fetch-data.mjs               # needs *_60.json
//   node research/onchain-bt.mjs path/to/scores.json
//
// Result 2026-10-08: IC -0.05 (h24), sim -0.27%/trade net (t -1.96)
// -> no edge. See PERFORMANCE_REPORT.md.
// ============================================================
import fs from 'fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const S = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const px = {}; // asset -> Map(hourTs -> close)
for (const a of ['BTC','ETH','SOL']) { const m = new Map(); for (const c of JSON.parse(fs.readFileSync(path.join(DATA, `${a}USDT_60.json`),'utf8'))) m.set(c.ts, c.close); px[a]=m; }
const H=3600e3, COST=0.0015; // 0.075%/side round trip
const price=(a,t)=>px[a].get(Math.floor(t/H)*H+H); // first full hourly close after score → no lookahead
const rows=[];
for (const s of S){ const t=Date.parse(s.timestamp); const p0=price(s.asset,t); if(!p0) continue;
  const r={asset:s.asset,t,score:s.score,comp:s.components,hasNet:'exchange_netflow' in s.components};
  for (const h of [4,12,24]){ const p1=px[s.asset].get(Math.floor(t/H)*H+H*(1+h)); r['f'+h]=p1?p1/p0-1:null; }
  rows.push(r);} 
const rank=a=>{const idx=a.map((v,i)=>[v,i]).sort((x,y)=>x[0]-y[0]);const r=Array(a.length);let i=0;while(i<idx.length){let j=i;while(j+1<idx.length&&idx[j+1][0]===idx[i][0])j++;const av=(i+j)/2;for(let k=i;k<=j;k++)r[idx[k][1]]=av;i=j+1;}return r;};
const corr=(x,y)=>{const n=x.length;const mx=x.reduce((a,b)=>a+b)/n,my=y.reduce((a,b)=>a+b)/n;let sxy=0,sxx=0,syy=0;for(let i=0;i<n;i++){sxy+=(x[i]-mx)*(y[i]-my);sxx+=(x[i]-mx)**2;syy+=(y[i]-my)**2;}return sxy/Math.sqrt(sxx*syy);};
function IC(rs,get,h){const d=rs.filter(r=>r['f'+h]!=null);if(d.length<30)return [NaN,d.length];const c=corr(rank(d.map(get)),rank(d.map(r=>r['f'+h])));return [c,d.length];}
// effective N ≈ n/ (h/4) because scores every ~4h and returns overlap
const tstat=(c,n,h)=>{const ne=n/Math.max(1,h/4);return c*Math.sqrt((ne-2)/(1-c*c));};
const eras=[['ALL',()=>true],['<08-04 (netflow 2.5)',r=>r.t<Date.parse('2026-08-04')],['>=08-04 (sentiment)',r=>r.t>=Date.parse('2026-08-04')],['>=09-11',r=>r.t>=Date.parse('2026-09-11')]];
console.log('rows',rows.length);
console.log('\n== Spearman IC of composite score vs forward return (t-stat adj. for overlap)');
for(const [n,f] of eras){const rs=rows.filter(f);let line=n.padEnd(22)+' n='+String(rs.length).padStart(5);for(const h of [4,12,24]){const [c,k]=IC(rs,r=>r.score,h);line+=`  h${h}: IC ${c.toFixed(3)} t ${tstat(c,k,h).toFixed(2)}`;}console.log(line);}
console.log('\n== per-asset IC, h=24');
for(const a of ['BTC','ETH','SOL'])for(const [n,f] of eras.slice(0,3)){const rs=rows.filter(r=>r.asset===a&&f(r));const [c,k]=IC(rs,r=>r.score,24);console.log(a,n.padEnd(22),'n',k,'IC',c.toFixed(3),'t',tstat(c,k,24).toFixed(2));}
console.log('\n== per-component IC (h=12 / h=24), ALL rows where component present');
const names=new Set();rows.forEach(r=>Object.keys(r.comp).forEach(k=>names.add(k)));
for(const k of names){const rs=rows.filter(r=>r.comp[k]!==undefined&&r.comp[k]!==0);const out=[];for(const h of [12,24]){const [c,n]=IC(rs,r=>r.comp[k],h);out.push(`h${h} IC ${c.toFixed(3)} t ${tstat(c,n,h).toFixed(2)}`);}console.log(k.padEnd(22),'nonzero n',rs.length,out.join('  '));}
console.log('\n== conditional mean forward return by signal (net of 0.15% rt for directional), h=24, vs unconditional');
const unc=h=>{const d=rows.filter(r=>r['f'+h]!=null);return d.reduce((a,r)=>a+r['f'+h],0)/d.length;};
const bk=[['STRONG/LONG (>=5)',r=>r.score>=5],['MILD_BULL [2,5)',r=>r.score>=2&&r.score<5],['NEUTRAL',r=>r.score>-2&&r.score<2],['MILD_BEAR (-5,-2]',r=>r.score<=-2&&r.score>-5],['SHORT (<=-5)',r=>r.score<=-5]];
for(const [n,f] of eras.slice(0,3)){console.log('-',n);for(const h of [12,24]){const u=(()=>{const d=rows.filter(r=>f(r)&&r['f'+h]!=null);return d.reduce((a,r)=>a+r['f'+h],0)/d.length})();console.log(`  h${h} uncond mean ${(u*100).toFixed(2)}%`);for(const [bn,bf] of bk){const d=rows.filter(r=>f(r)&&bf(r)&&r['f'+h]!=null);if(d.length<5){console.log('   ',bn.padEnd(20),'n',d.length);continue;}const m=d.reduce((a,r)=>a+r['f'+h],0)/d.length;const sd=Math.sqrt(d.reduce((a,r)=>a+(r['f'+h]-m)**2,0)/d.length);const ne=d.length/Math.max(1,h/4);console.log('   ',bn.padEnd(20),'n',String(d.length).padStart(4),'mean',(m*100).toFixed(2)+'%','excess',((m-u)*100).toFixed(2)+'%','t',(m/(sd/Math.sqrt(ne))).toFixed(2));}}}
// simple strategy: non-overlapping 24h hold per asset, |score|>=5 sign, net of cost
console.log('\n== Strategy sim: enter at score>=5 long / <=-5 short, hold 24h, one position per asset (non-overlapping), cost 0.15% rt');
for(const [n,f] of eras.slice(0,3)){const tr=[];for(const a of ['BTC','ETH','SOL']){let busy=0;for(const r of rows.filter(r=>r.asset===a&&f(r)).sort((x,y)=>x.t-y.t)){if(r.t<busy||r.f24==null)continue;if(Math.abs(r.score)>=5){const d=Math.sign(r.score);tr.push({d,ret:d*r.f24-COST});busy=r.t+24*H;}}}
 const m=tr.reduce((a,x)=>a+x.ret,0)/Math.max(tr.length,1);const sd=Math.sqrt(tr.reduce((a,x)=>a+(x.ret-m)**2,0)/Math.max(tr.length,1));const L=tr.filter(x=>x.d>0),Sh=tr.filter(x=>x.d<0);const mm=a=>a.length?(a.reduce((s,x)=>s+x.ret,0)/a.length*100).toFixed(2)+'%':'-';
 console.log(n.padEnd(22),'trades',tr.length,'mean net',(m*100).toFixed(2)+'%','t',(m/(sd/Math.sqrt(tr.length))).toFixed(2),'| long n',L.length,mm(L),'| short n',Sh.length,mm(Sh));}
