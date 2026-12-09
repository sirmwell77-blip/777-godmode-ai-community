'use client';
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import type { ActiveSymbol } from '@deriv/core';

type Row={symbol:string;name:string;ticks:number;contract:string;barrier:string;p:number;base:number;recent:number;score:number};
function digit(price:number,pip:number){const d=pip>=1?0:(pip.toString().split('.')[1]||'').length;return Number(price.toFixed(d).slice(-1));}
function scoreMarket(s:ActiveSymbol,prices:number[]):Row|null{
 if(prices.length<200)return null;
 const x=s as any, symbol=String(x.underlying_symbol??x.symbol), name=String(x.underlying_symbol_name??x.display_name??symbol), pip=Number(x.pip_size??x.pip??.01);
 const ds=prices.map(p=>digit(p,pip)), recent=ds.slice(-200), c=Array(10).fill(1), rc=Array(10).fill(1);
 ds.forEach(d=>c[d]++);recent.forEach(d=>rc[d]++);
 const sum=c.reduce((a:number,b:number)=>a+b,0),rs=rc.reduce((a:number,b:number)=>a+b,0),p=c.map((n:number)=>n/sum),rp=rc.map((n:number)=>n/rs);
 const candidates:{contract:string;barrier:string;p:number;base:number;recent:number}[]=[];
 const top=p.indexOf(Math.max(...p));
 candidates.push({contract:'DIGITDIFF',barrier:String(top),p:1-p[top],base:.9,recent:1-rp[top]});
 candidates.push({contract:'DIGITMATCH',barrier:String(top),p:p[top],base:.1,recent:rp[top]});
 [3,4,5,6].forEach(b=>{candidates.push({contract:'DIGITOVER',barrier:String(b),p:p.slice(b+1).reduce((a,b)=>a+b,0),base:(9-b)/10,recent:rp.slice(b+1).reduce((a,b)=>a+b,0)});candidates.push({contract:'DIGITUNDER',barrier:String(b),p:p.slice(0,b).reduce((a,b)=>a+b,0),base:b/10,recent:rp.slice(0,b).reduce((a,b)=>a+b,0)});});
 candidates.push({contract:'DIGITEVEN',barrier:'—',p:p.filter((_,i)=>i%2===0).reduce((a,b)=>a+b,0),base:.5,recent:rp.filter((_,i)=>i%2===0).reduce((a,b)=>a+b,0)});
 candidates.push({contract:'DIGITODD',barrier:'—',p:p.filter((_,i)=>i%2===1).reduce((a,b)=>a+b,0),base:.5,recent:rp.filter((_,i)=>i%2===1).reduce((a,b)=>a+b,0)});
 const best=candidates.sort((a,b)=>Math.max(b.p-b.base,b.recent-b.base)-Math.max(a.p-a.base,a.recent-a.base))[0];
 const edge=best.p-best.base,re=best.recent-best.base,stability=Math.max(0,1-Math.abs(edge-re)*3);
 return {symbol,name,ticks:prices.length,contract:best.contract,barrier:best.barrier,p:best.p,base:best.base,recent:best.recent,score:Math.max(0,Math.min(100,(edge*200+re*100)*stability))};
}
export function MarketDeepScanner({symbols,onSelectMarket}:{symbols:ActiveSymbol[];onSelectMarket:(symbol:string)=>void}){
 const [rows,setRows]=useState<Row[]>([]),[status,setStatus]=useState('Waiting for market list'),[scanned,setScanned]=useState(0),[running,setRunning]=useState(false),[refresh,setRefresh]=useState(0);
 useEffect(()=>{
  if(!symbols.length)return;let cancelled=false;const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');const pending=new Map<number,ActiveSymbol>();let id=100;let timer:ReturnType<typeof setTimeout>;
  ws.onopen=()=>{const list=symbols.filter(s=>!(s as any).is_trading_suspended).slice(0,30);setRows([]);setScanned(0);setRunning(true);setStatus('Requesting up to 1,000 historical ticks per market');list.forEach(s=>{const req_id=++id;pending.set(req_id,s);ws.send(JSON.stringify({ticks_history:(s as any).underlying_symbol??(s as any).symbol,count:1000,end:'latest',style:'ticks',req_id}));});timer=setTimeout(()=>{if(!cancelled){setRunning(false);setStatus('Timed out — partial results shown');ws.close();}},20000);};
  ws.onmessage=e=>{if(cancelled)return;try{const d=JSON.parse(e.data),s=pending.get(Number(d.req_id));if(!s||d.msg_type!=='history')return;pending.delete(Number(d.req_id));const prices=(d.history?.prices??[]).map(Number).filter(Number.isFinite),row=scoreMarket(s,prices);if(row)setRows(old=>[...old.filter(r=>r.symbol!==row.symbol),row].sort((a,b)=>b.score-a.score));setScanned(v=>v+1);if(!pending.size){clearTimeout(timer);setRunning(false);setStatus('Scan complete · historical frequency and stability ranking');ws.close();}}catch{}};
  ws.onerror=()=>{if(!cancelled){setRunning(false);setStatus('Market data connection failed');}};
  return()=>{cancelled=true;clearTimeout(timer);ws.close();};
 },[symbols,refresh]);
 const best=rows[0],candidate=!!best&&best.ticks>=500&&best.score>=5;
 return <Card className="mt-4 border-primary/40"><CardHeader className="pb-2"><CardTitle className="flex items-center justify-between text-base"><span>MARKET DEEP SCANNER</span><span className="text-[10px] rounded-full border px-2 py-1">{running?'SCANNING':'RESEARCH'}</span></CardTitle><p className="text-xs text-muted-foreground">Cross-market tick history · probability baselines · recent stability</p></CardHeader><CardContent className="space-y-3">
 <div className="flex items-center justify-between gap-2"><span className="text-xs">{status} · {scanned} checked</span><Button size="sm" variant="outline" disabled={running} onClick={()=>setRefresh(v=>v+1)}>Rescan markets</Button></div>
 {best?<div className="rounded-lg border-2 border-primary/40 p-3 space-y-2"><div className="text-[10px] text-muted-foreground">TOP HISTORICAL CANDIDATE</div><div className="text-lg font-bold">{best.name}</div><div className="grid grid-cols-2 gap-2 text-xs"><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">What to analyse</div><strong>{best.contract} {best.barrier!=='—'?'· '+best.barrier:''}</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Observed frequency</div><strong>{(best.p*100).toFixed(1)}%</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Random baseline</div><strong>{(best.base*100).toFixed(1)}%</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Recent 200 ticks</div><strong>{(best.recent*100).toFixed(1)}%</strong></div></div><div className={candidate?'text-xs font-semibold text-amber-600':'text-xs font-semibold text-rose-500'}>{candidate?'RESEARCH CANDIDATE — PAYOUT VALIDATION REQUIRED':'NO QUALIFIED EDGE — WAIT'}</div><Button size="sm" variant="outline" className="w-full" onClick={()=>onSelectMarket(best.symbol)}>Select {best.symbol} for analysis</Button></div>:<div className="rounded border p-3 text-sm text-muted-foreground">No market history received yet.</div>}
 <div className="space-y-1">{rows.slice(0,8).map((r,i)=><div key={r.symbol} className="flex items-center justify-between gap-2 border-b py-2 text-xs"><span className="min-w-0 truncate"><strong>#{i+1} {r.name}</strong><span className="block text-muted-foreground">{r.contract} {r.barrier} · {r.ticks} ticks</span></span><span className="shrink-0 text-right"><strong>{(r.p*100).toFixed(1)}%</strong><span className="block text-muted-foreground">score {r.score.toFixed(1)}</span></span></div>)}</div>
 <p className="text-[10px] leading-relaxed text-muted-foreground">This ranks historical frequency deviations, not proven future win rates. It does not yet check live proposal payouts or net expectancy, so it cannot authorize a trade. A frequency imbalance can be random and may disappear.</p>
 </CardContent></Card>;
}