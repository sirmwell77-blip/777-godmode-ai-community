'use client';
import { useEffect, useMemo, useState } from 'react';
import { Card,CardContent,CardHeader,CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import type { ActiveSymbol } from '@deriv/core';
import { PersistentAutoEnginePanel } from '@/components/persistent-auto-engine-panel';

type Row={symbol:string;name:string;ticks:number;contract:string;barrier:string;p:number;base:number;recent:number;lower:number;lower90:number;holdoutN:number;score:number;ask?:number;payout?:number;breakEven?:number;ev?:number;quoteStatus?:string};
function wilsonLower(wins:number,n:number,z=1.96){if(!n)return 0;const ph=wins/n,z2=z*z;return (ph+z2/(2*n)-z*Math.sqrt((ph*(1-ph)+z2/(4*n))/n))/(1+z2/n);}
function digit(price:number,pip:number){const d=pip>=1?0:(pip.toString().split('.')[1]||'').length;return Number(price.toFixed(d).slice(-1));}
function analyse(s:ActiveSymbol,prices:number[]):Row|null{
 if(prices.length<500)return null;
 const x=s as any,symbol=String(x.underlying_symbol??x.symbol),name=String(x.underlying_symbol_name??x.display_name??symbol),pip=Number(x.pip_size??x.pip??.01);
 const ds=prices.map(p=>digit(p,pip)),split=Math.max(300,Math.floor(ds.length*.8)),train=ds.slice(0,split),holdout=ds.slice(split);
 if(holdout.length<100)return null;
 const candidates:{contract:string;barrier:string;p:number;base:number;recent:number;lower:number}[]=[];
 const add=(contract:string,barrier:string,hit:(d:number)=>boolean,base:number)=>{
  const wins=train.filter(hit).length,trainRate=(wins+1)/(train.length+2);
  candidates.push({contract,barrier,p:trainRate,base,recent:0,lower:0});
 };
 const top=Array.from({length:10},(_,i)=>({i,n:train.filter(d=>d===i).length})).sort((a,b)=>b.n-a.n)[0].i;
 add('DIGITMATCH',String(top),d=>d===top,.1);add('DIGITDIFF',String(top),d=>d!==top,.9);
 [1,2,3,4,5,6,7,8].forEach(b=>{add('DIGITOVER',String(b),d=>d>b,(9-b)/10);add('DIGITUNDER',String(b),d=>d<b,b/10);});
 add('DIGITEVEN','—',d=>d%2===0,.5);add('DIGITODD','—',d=>d%2===1,.5);
 const chosen=candidates.sort((a,b)=>(b.p-b.base)-(a.p-a.base))[0];
 const hit=(d:number)=>chosen.contract==='DIGITMATCH'?d===Number(chosen.barrier):chosen.contract==='DIGITDIFF'?d!==Number(chosen.barrier):chosen.contract==='DIGITOVER'?d>Number(chosen.barrier):chosen.contract==='DIGITUNDER'?d<Number(chosen.barrier):chosen.contract==='DIGITEVEN'?d%2===0:d%2===1;
 const wins=holdout.filter(hit).length,observed=wins/holdout.length,lower=wilsonLower(wins,holdout.length,1.96),lower90=wilsonLower(wins,holdout.length,1.645);
 const edge=lower-chosen.base;
 const score=Math.max(0,Math.min(100,edge*250));
 return {symbol,name,ticks:prices.length,contract:chosen.contract,barrier:chosen.barrier,p:observed,base:chosen.base,recent:observed,lower,lower90,holdoutN:holdout.length,score};
}
export function MarketDeepScanner({symbols,onSelectMarket,currency='USD',stake='1',duration=1,canDemoAutoTrade=false,accountBalance='0',openPositionExposure=0,onExecuteCandidate,onArmDemoExecution,onStopDemoExecution,accountId,accountType}:{symbols:ActiveSymbol[];onSelectMarket:(symbol:string)=>void;currency?:string;stake?:string;duration?:number;canDemoAutoTrade?:boolean;accountBalance?:string;openPositionExposure?:number;onExecuteCandidate?:(candidate:Row,stake:string,duration:number,currency:string)=>Promise<unknown>;onArmDemoExecution?:()=>void;onStopDemoExecution?:()=>void;accountId?:string;accountType?:'demo'|'real'}){
 const [rows,setRows]=useState<Row[]>([]),[mode,setMode]=useState<'conservative'|'balanced'|'research'>('conservative'),[status,setStatus]=useState('Waiting for market list'),[scanned,setScanned]=useState(0),[running,setRunning]=useState(false),[refresh,setRefresh]=useState(0),[autoPick,setAutoPick]=useState(false),[autoStatus,setAutoStatus]=useState('AUTO PICK OFF'),[autoTradeEnabled,setAutoTradeEnabled]=useState(false),[autoStake,setAutoStake]=useState(stake),[autoDuration,setAutoDuration]=useState(String(duration)),[executionStatus,setExecutionStatus]=useState('DEMO AUTO-TRADE OFF'),[maxSessionLoss,setMaxSessionLoss]=useState('10'),[sessionProfitTarget,setSessionProfitTarget]=useState('10'),[sessionStartBalance,setSessionStartBalance]=useState<number|null>(null);
 useEffect(()=>{
  if(!symbols.length)return;let cancelled=false;const ws=new WebSocket('wss://api.derivws.com/trading/v1/options/ws/public');const histories=new Map<number,ActiveSymbol>(),quotes=new Map<number,Row>();let id=100,timer:ReturnType<typeof setTimeout>;
  const finish=()=>{if(!cancelled){setRunning(false);setStatus('Scan complete · payout-adjusted research ranking');}};
  ws.onopen=()=>{const list=symbols.filter(s=>!(s as any).is_trading_suspended).slice(0,30);setRows([]);setScanned(0);setRunning(true);setStatus('Collecting historical ticks and checking contract quotes');list.forEach(s=>{const req_id=++id;histories.set(req_id,s);ws.send(JSON.stringify({ticks_history:(s as any).underlying_symbol??(s as any).symbol,count:1500,end:'latest',style:'ticks',req_id}));});timer=setTimeout(()=>{finish();ws.close();},25000);};
  ws.onmessage=e=>{if(cancelled)return;try{const d=JSON.parse(e.data),req=Number(d.req_id);
   if(d.error){if(histories.has(req)){histories.delete(req);setScanned(v=>v+1);}if(quotes.has(req)){const failed=quotes.get(req)!;quotes.delete(req);setRows(old=>old.map(r=>r.symbol===failed.symbol?{...r,quoteStatus:'quote unavailable'}:r));}if(!histories.size&&!quotes.size){clearTimeout(timer);finish();ws.close();}return;}
   if(d.msg_type==='history'&&histories.has(req)){const s=histories.get(req)!;histories.delete(req);const prices=(d.history?.prices??[]).map(Number).filter(Number.isFinite),row=analyse(s,prices);setScanned(v=>v+1);if(row){const qid=++id;quotes.set(qid,row);ws.send(JSON.stringify({proposal:1,amount:Math.max(.35,Number(autoStake)||1),basis:'stake',contract_type:row.contract,currency, duration:Math.max(1,Number(autoDuration)),duration_unit:'t',underlying_symbol:row.symbol,...(row.barrier!=='—'?{barrier:row.barrier}:{}),req_id:qid}));setRows(old=>[...old.filter(r=>r.symbol!==row.symbol),row].sort((a,b)=>b.score-a.score));}}
   if(d.msg_type==='proposal'&&quotes.has(req)){const row=quotes.get(req)!;quotes.delete(req);const prop=d.proposal??{},ask=Number(prop.ask_price),pay=Number(prop.payout);if(ask>0&&pay>0){const breakEven=ask/pay;const ev=row.p*pay-ask;setRows(old=>old.map(r=>r.symbol===row.symbol?{...r,ask,payout:pay,breakEven,ev,quoteStatus:'priced'}:r).sort((a,b)=>(b.ev??-Infinity)-(a.ev??-Infinity)));}else{setRows(old=>old.map(r=>r.symbol===row.symbol?{...r,quoteStatus:'quote unavailable'}:r));}}
   if(!histories.size&&!quotes.size){clearTimeout(timer);finish();ws.close();}
  }catch{}};
  ws.onerror=()=>{if(!cancelled){setRunning(false);setStatus('Market data connection failed');}};
  return()=>{cancelled=true;clearTimeout(timer);ws.close();};
 },[symbols,refresh,currency,autoStake,autoDuration]);
 const best=[...rows].filter(r=>r.ev!==undefined).sort((a,b)=>(b.ev??-Infinity)-(a.ev??-Infinity))[0]??rows[0];
 const confidenceFloor=mode==='conservative'?0.95:0.90;
 const minHoldout=mode==='balanced'?300:200;
 const qualified=useMemo(()=>mode==='research'?[]:rows.filter(r=>r.ev!==undefined&&r.ev>0&&r.breakEven!==undefined&&r.holdoutN>=minHoldout&&(mode==='conservative'?r.lower:r.lower90)>r.breakEven),[rows,mode,minHoldout]);
 const validated=!!best&&qualified.some(r=>r.symbol===best.symbol);
 const positiveEvCount=rows.filter(r=>r.ev!==undefined&&r.ev>0).length;
 const statisticallyQualifiedCount=qualified.length;
 const readyForDemoCount=canDemoAutoTrade&&mode!=='research'?qualified.length:0;
 const classification=(r:Row)=>r.ev===undefined?'WAITING FOR PRICE':r.ev<=0?'NEGATIVE EXPECTED VALUE':mode!=='research'&&r.breakEven!==undefined&&r.holdoutN>=minHoldout&&(mode==='conservative'?r.lower:r.lower90)>r.breakEven?'STATISTICALLY QUALIFIED':r.holdoutN<minHoldout?'INSUFFICIENT HOLDOUT SAMPLE':r.breakEven!==undefined&&(mode==='conservative'?r.lower:r.lower90)<=r.breakEven?'CONFIDENCE BELOW PAYOUT BREAK-EVEN':'RESEARCH ONLY';
 useEffect(()=>{
  if(autoTradeEnabled&&!canDemoAutoTrade){onStopDemoExecution?.();setAutoTradeEnabled(false);setAutoPick(false);setExecutionStatus('STOPPED · demo account disconnected or no longer selected');}
 },[autoTradeEnabled,canDemoAutoTrade,onStopDemoExecution]);
 useEffect(()=>{
  if(!autoTradeEnabled)return;
  const pause=()=>{if(document.visibilityState==='hidden'){onStopDemoExecution?.();setAutoTradeEnabled(false);setAutoPick(false);setExecutionStatus('PAUSED · browser hidden or closed; press START after reconnecting');}};
  document.addEventListener('visibilitychange',pause);
  window.addEventListener('pagehide',pause);
  return()=>{document.removeEventListener('visibilitychange',pause);window.removeEventListener('pagehide',pause);};
 },[autoTradeEnabled,onStopDemoExecution]);
 useEffect(()=>{
  if(!autoTradeEnabled||sessionStartBalance===null)return;
  const balance=Number(accountBalance),lossLimit=Number(maxSessionLoss),profitLimit=Number(sessionProfitTarget);
  if(!Number.isFinite(balance)||!Number.isFinite(lossLimit)||!Number.isFinite(profitLimit)||lossLimit<=0||profitLimit<=0)return;
  const sessionPnl=balance-sessionStartBalance;
  if(sessionPnl<=-lossLimit||sessionPnl>=profitLimit){
   setAutoTradeEnabled(false);setAutoPick(false);onStopDemoExecution?.();
   setExecutionStatus(sessionPnl<=-lossLimit?'SESSION STOP-LOSS HIT · '+sessionPnl.toFixed(2)+' '+currency:'SESSION TAKE-PROFIT HIT · '+sessionPnl.toFixed(2)+' '+currency);
  }
 },[autoTradeEnabled,sessionStartBalance,accountBalance,maxSessionLoss,sessionProfitTarget,currency,onStopDemoExecution]);
 useEffect(()=>{
  if(!autoPick)return;
  if(mode==='research'){setAutoStatus('RESEARCH MODE · automatic purchases disabled');return;}
  if(!qualified.length){setAutoStatus('WAITING · no candidate passed confidence and payout checks');const retry=setTimeout(()=>setRefresh(v=>v+1),20000);return()=>clearTimeout(retry);}
  // Randomise only among the strongest qualifying candidates, never across all markets.
  const pool=[...qualified].sort((a,b)=>(b.ev??-Infinity)-(a.ev??-Infinity)).slice(0,3);
  const chosen=pool[Math.floor(Math.random()*pool.length)];
  onSelectMarket(chosen.symbol);
  if(autoTradeEnabled){
   if(!canDemoAutoTrade){setExecutionStatus('BLOCKED · authenticated demo account required');}
   else if(onExecuteCandidate){
    setExecutionStatus('REQUESTING FRESH AUTHENTICATED PROPOSAL · '+chosen.name);
     if(!Number.isFinite(Number(autoStake))||Number(autoStake)<0.35){
      setExecutionStatus('BLOCKED · stake must be at least 0.35 '+currency);
     }else if(Number(autoStake)>Math.max(0,Number(accountBalance)||0)){
      setExecutionStatus('BLOCKED · stake exceeds available account balance');
     }else{
      void onExecuteCandidate(chosen,autoStake,Number(autoDuration),currency)
       .then((result:any)=>setExecutionStatus('DEMO CONTRACT BOUGHT · #'+result.contractId+' · '+result.symbol+' '+result.contract))
       .catch((error:unknown)=>setExecutionStatus('WAIT / BLOCKED · '+(error instanceof Error?error.message:'Execution failed')));
     }
   }
  }
  setAutoStatus('SELECTED '+chosen.name+' · '+chosen.contract+' · '+(chosen.ev??0).toFixed(2)+' '+currency+' estimated EV');
  const timer=setTimeout(()=>setRefresh(v=>v+1),20000);
  return()=>clearTimeout(timer);
 },[autoPick,autoTradeEnabled,qualified,onSelectMarket,currency,canDemoAutoTrade,onExecuteCandidate,autoStake,autoDuration,accountBalance,mode]);

 return <Card className="mt-3 w-full min-w-0 overflow-hidden rounded-2xl border-primary/30 shadow-sm sm:mt-4"><CardHeader className="space-y-1.5 p-3 pb-2 sm:p-5 sm:pb-3"><CardTitle className="flex items-center justify-between gap-2 text-sm font-bold tracking-wide sm:text-base"><span>MARKET DEEP SCANNER</span><span className="text-[10px] rounded-full border px-2 py-1">{running?'SCANNING':'RESEARCH'}</span></CardTitle><p className="text-[11px] leading-relaxed text-muted-foreground sm:text-xs">Chronological holdout test · {mode==='conservative'?'95%':mode==='balanced'?'90%':'research only'} confidence mode · live proposal payout check · {currency}</p></CardHeader><CardContent className="min-w-0 space-y-3 p-3 pt-2 sm:space-y-4 sm:p-5 sm:pt-3">
 <div className="flex flex-col gap-2 rounded-xl bg-muted/40 p-2.5 sm:flex-row sm:items-center sm:justify-between"><span className="text-[11px] leading-relaxed text-muted-foreground sm:text-xs">{status} · {scanned} markets checked</span><Button className="min-h-10 w-full sm:w-auto" size="sm" variant="outline" disabled={running} onClick={()=>setRefresh(v=>v+1)}>Rescan markets</Button></div>
 <div className="rounded-xl border bg-card p-3 sm:p-4 space-y-3"><div className="text-xs font-bold">SCANNER OPERATING MODE</div><div className="grid grid-cols-3 gap-2">{([{id:'conservative',label:'CONSERVATIVE',detail:'95% lower bound'},{id:'balanced',label:'BALANCED',detail:'90% + 300 holdout'},{id:'research',label:'RESEARCH',detail:'No auto purchases'}] as const).map(m=><button key={m.id} type="button" aria-pressed={mode===m.id} onClick={()=>{setMode(m.id);setAutoPick(false);if(m.id==='research'&&autoTradeEnabled){onStopDemoExecution?.();setAutoTradeEnabled(false);setExecutionStatus('STOPPED · research mode never purchases');}}} className={'min-h-14 rounded-lg border p-2 text-left '+(mode===m.id?'border-primary bg-primary/10':'bg-background')}><span className="block text-[10px] font-bold">{m.label}</span><span className="block text-[9px] text-muted-foreground">{m.detail}</span></button>)}</div><p className="text-[10px] text-muted-foreground">Balanced uses a 90% Wilson lower confidence bound and at least 300 later holdout observations. Research records positive-EV candidates but never authorizes purchases. All modes still require a fresh authenticated demo proposal and execution checks.</p></div><PersistentAutoEnginePanel accountId={accountId} accountType={accountType} currency={currency} balance={accountBalance} />
 <div className="space-y-2 rounded-xl border bg-card p-3 sm:p-4">
  <div className="flex items-center justify-between gap-2"><div><div className="text-xs font-bold">AUTONOMOUS MARKET ROTATION</div><div className="text-[10px] text-muted-foreground">Selects only from candidates that pass the scanner gates. Rotation alone does not place trades.</div></div><span className="rounded-full border px-2 py-1 text-[10px]">{autoPick?'RUNNING':'STOPPED'}</span></div>
  <div className="text-xs text-muted-foreground">{autoStatus}</div>
  <Button size="sm" variant={autoPick?'destructive':'outline'} className="min-h-10 w-full" onClick={()=>{setAutoPick(v=>!v);setAutoStatus(autoPick?'AUTO PICK STOPPED':'AUTO PICK RUNNING · waiting for qualifying candidates');}}>{autoPick?'STOP MARKET ROTATION':'START MARKET ROTATION'}</Button>
 </div>
 <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-card p-3 sm:p-4">
  <div className="flex items-center justify-between gap-2"><div className="text-xs font-bold">BROWSER-ONLY DEMO AUTO-TRADE</div><span className={'rounded-full border px-2 py-1 text-[10px] '+(autoTradeEnabled?'text-emerald-600':'text-muted-foreground')}>{autoTradeEnabled?'ARMED · BROWSER ACTIVE':'STOPPED'}</span></div>
  <p className="text-[10px] leading-relaxed text-muted-foreground">Legacy browser mode only. It pauses when this page is hidden, closed, disconnected, or refreshed. Use the Railway Persistent Demo Engine above for unattended demo-session testing.</p>
  <div className="grid grid-cols-2 gap-2">
   <label className="text-[11px] text-muted-foreground">Stake ({currency})<input aria-label="Auto trade stake" type="number" min="0.35" step="0.01" value={autoStake} onChange={e=>setAutoStake(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
   <label className="text-[11px] text-muted-foreground">Duration (ticks)<input aria-label="Auto trade duration" type="number" min="1" max="10" step="1" value={autoDuration} onChange={e=>setAutoDuration(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
   <label className="text-[11px] text-muted-foreground">Session stop-loss ({currency})<input aria-label="Auto session stop loss" type="number" min="0.01" step="0.01" value={maxSessionLoss} onChange={e=>setMaxSessionLoss(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
   <label className="text-[11px] text-muted-foreground">Session take-profit ({currency})<input aria-label="Auto session take profit" type="number" min="0.01" step="0.01" value={sessionProfitTarget} onChange={e=>setSessionProfitTarget(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
  </div>
  <div className="rounded-lg bg-muted/60 p-2 text-xs">Session P/L: <strong>{sessionStartBalance===null?'—':(Number(accountBalance)-sessionStartBalance).toFixed(2)+' '+currency}</strong> · Open exposure: {Number(openPositionExposure||0).toFixed(2)} {currency}</div>
  <div className="text-xs text-muted-foreground">{executionStatus}</div>
  <div className="grid grid-cols-2 gap-2">
   <Button className="min-h-11 w-full font-bold" disabled={autoTradeEnabled||!canDemoAutoTrade||!onExecuteCandidate||!Number.isFinite(Number(autoStake))||Number(autoStake)<0.35||Number(autoStake)>Math.max(0,Number(accountBalance)||0)||Number(maxSessionLoss)<=0||Number(sessionProfitTarget)<=0||Number(autoDuration)<1||Number(autoDuration)>10} onClick={()=>{onArmDemoExecution?.();setSessionStartBalance(Number(accountBalance));setAutoTradeEnabled(true);setAutoPick(true);setAutoStatus('AUTO ROTATION RUNNING · demo only');setExecutionStatus('ARMED · waiting for a qualified candidate');}}>START DEMO AUTO</Button>
   <Button variant="destructive" className="min-h-11 w-full font-bold" disabled={!autoTradeEnabled&&!autoPick} onClick={()=>{onStopDemoExecution?.();setAutoTradeEnabled(false);setAutoPick(false);setExecutionStatus('STOPPED · no further purchases will be sent');setAutoStatus('AUTO PICK STOPPED');}}>STOP AUTO</Button>
  </div>
  <p className="text-[10px] leading-relaxed text-muted-foreground">Demo account only. One open position and a 15-second cooldown are enforced by the execution hook. TP/SL use the account balance change observed by this page; an open contract is allowed to settle before another purchase. Martingale is not enabled in this Netlify-only browser mode. Historical scanner rates are not a future win-rate guarantee.</p>
 </div>
 {best?<div className="min-w-0 space-y-3 rounded-2xl border-2 border-primary/30 bg-gradient-to-br from-primary/[0.06] to-transparent p-3 sm:p-4"><div className="text-[10px] text-muted-foreground">{validated?'BEST PAYOUT-ADJUSTED CANDIDATE':'TOP RESEARCH CANDIDATE'}</div><div className="break-words text-lg font-bold tracking-tight sm:text-xl">{best.name}</div><div className="grid grid-cols-2 gap-2 text-xs sm:gap-3"><div className="min-w-0 rounded-lg bg-muted/60 p-2.5"><div className="text-muted-foreground">What to analyse</div><strong>{best.contract} {best.barrier!=='—'?'· '+best.barrier:''} · {Math.max(1,duration)} ticks</strong></div><div className="min-w-0 rounded-lg bg-muted/60 p-2.5"><div className="text-muted-foreground">Observed frequency</div><strong>{(best.p*100).toFixed(1)}%</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">95% / 90% lower bound</div><strong>{(best.lower*100).toFixed(1)}% / {(best.lower90*100).toFixed(1)}%</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Break-even</div><strong>{best.breakEven!==undefined?(best.breakEven*100).toFixed(1)+'%':'Waiting for quote'}</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Proposal ask / payout</div><strong>{best.ask!==undefined?best.ask.toFixed(2)+' / '+best.payout?.toFixed(2):best.quoteStatus??'Checking quote'}</strong></div><div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Expected net / round</div><strong>{best.ev!==undefined?best.ev.toFixed(3)+' '+currency:'Pending'}</strong></div></div><div className={validated?'text-xs font-semibold text-amber-600':'text-xs font-semibold text-rose-500'}>{validated?'POSITIVE MODEL ESTIMATE — DEMO VALIDATION STILL REQUIRED':'NO VERIFIED TRADE — WAIT'}</div><Button size="sm" variant="outline" className="min-h-11 w-full" onClick={()=>onSelectMarket(best.symbol)}>Select {best.symbol} for analysis</Button></div>:<div className="rounded border p-3 text-sm text-muted-foreground">No market history received yet. Check connection and rescan.</div>}
 <div className="space-y-3 rounded-xl border bg-card p-3 sm:p-4"><div className="text-xs font-bold tracking-wide">OPPORTUNITY GATES</div><div className="grid grid-cols-3 gap-1.5 text-center sm:gap-2"><div className="rounded bg-muted/50 p-2"><strong className="block text-lg">{positiveEvCount}</strong><span className="text-[10px] text-muted-foreground">Positive EV</span></div><div className="rounded bg-muted/50 p-2"><strong className="block text-lg">{statisticallyQualifiedCount}</strong><span className="text-[10px] text-muted-foreground">Statistically qualified</span></div><div className="rounded bg-muted/50 p-2"><strong className="block text-lg">{readyForDemoCount}</strong><span className="text-[10px] text-muted-foreground">Ready for demo check</span></div></div><p className="text-[10px] text-muted-foreground">Ready for demo check means a candidate passed the historical confidence and payout gates and an authenticated demo account is connected. A fresh proposal and execution safety checks are still required before a purchase.</p></div>
 <div className="space-y-2"><div className="px-1 text-xs font-bold tracking-wide">MARKET RANKINGS</div>{rows.slice(0,10).map((r,i)=><div key={r.symbol} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border bg-card px-3 py-3 text-xs"><span className="min-w-0 truncate"><strong>#{i+1} {r.name}</strong><span className="block text-muted-foreground">{r.contract} {r.barrier} · {r.ticks} ticks · {r.holdoutN} holdout · {r.quoteStatus??'quote pending'}</span><span className={'block text-[10px] font-semibold '+(r.ev!==undefined&&r.ev>0&&r.breakEven!==undefined&&r.lower>r.breakEven?'text-emerald-600':'text-amber-600')}>{classification(r)}</span></span><span className="shrink-0 text-right"><strong>{(r.p*100).toFixed(1)}%</strong><span className="block text-muted-foreground">{r.ev!==undefined?'EV '+r.ev.toFixed(2):'score '+r.score.toFixed(1)}</span></span></div>)}</div>
 <p className="text-[10px] leading-relaxed text-muted-foreground">The contract is selected on the earlier training segment and evaluated on a later chronological holdout. Conservative requires a 95% Wilson lower bound above payout break-even; Balanced requires a 90% lower bound and at least 300 holdout observations; Research never purchases. These are historical estimates, not forecasts. Positive EV is not proof of a durable edge; rolling walk-forward tests and adequate samples remain essential. All purchases still require a fresh authenticated demo proposal and execution checks.</p>
 </CardContent></Card>;
}