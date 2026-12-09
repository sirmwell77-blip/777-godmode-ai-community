'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAuthInfo } from '@deriv/core';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

type EngineStatus = {
  state: string; message?: string; realized_pnl?: number; open_contract_id?: number | null;
  martingale_enabled?:boolean; martingale_multiplier?:number; martingale_max_steps?:number; loss_streak?:number; next_stake?:number;
  last_symbol?: string; last_contract?: string; trades?: Array<{contract_id:number;symbol:string;contract_type:string;profit:number|null;status:string}>;
};
const ENGINE_URL = (process.env.NEXT_PUBLIC_AUTO_ENGINE_URL || '').replace(/\/$/, '');

export function PersistentAutoTrade({accountId,accountType,balance,currency}:{accountId?:string;accountType?:'demo'|'real';balance:string;currency:string}) {
  const [stake,setStake]=useState('1');
  const [stopLoss,setStopLoss]=useState('10');
  const [takeProfit,setTakeProfit]=useState('10');
  const [duration,setDuration]=useState('1');
  const [martingaleEnabled,setMartingaleEnabled]=useState(false);
  const [martingaleMultiplier,setMartingaleMultiplier]=useState('1.5');
  const [martingaleMaxSteps,setMartingaleMaxSteps]=useState('2');
  const [engineKey,setEngineKey]=useState('');
  const [status,setStatus]=useState<EngineStatus>({state:'DISCONNECTED'});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');

  const keyName=accountId? '777_engine_key_'+accountId : '';
  const request=useCallback(async(path:string,method='GET',body?:unknown)=>{
    if(!ENGINE_URL)throw new Error('Persistent engine URL is not configured on the dashboard.');
    if(!accountId)throw new Error('Select a Deriv account first.');
    const headers:Record<string,string>={'Content-Type':'application/json','X-Deriv-Account':accountId};
    if(engineKey)headers.Authorization='Bearer '+engineKey;
    const res=await fetch(ENGINE_URL+path,{method,headers,body:body?JSON.stringify(body):undefined});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.detail||'Engine request failed ('+res.status+').');
    return data;
  },[accountId,engineKey]);

  const connect=useCallback(async()=>{
    const auth= getAuthInfo();
    if(!auth?.access_token)throw new Error('Your Deriv login has expired. Log in again.');
    if(accountType!=='demo')throw new Error('Select a DEMO account. Real-account execution is disabled.');
    if(!ENGINE_URL)throw new Error('Add NEXT_PUBLIC_AUTO_ENGINE_URL to the Netlify site environment.');
    const res=await fetch(ENGINE_URL+'/api/connect',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth.access_token},body:JSON.stringify({account_id:accountId,refresh_token:auth.refresh_token,expires_at:auth.expires_at||0,scope:auth.scope||""})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw new Error(data.detail||'Could not connect the persistent engine.');
    if(!data.engine_key)throw new Error('Engine did not return a secure session key.');
    localStorage.setItem(keyName,data.engine_key);setEngineKey(data.engine_key);
    return data;
  },[accountId,accountType,keyName]);

  const refreshStatus=useCallback(async()=>{
    if(!engineKey)return;
    try{const data=await request('/api/session/status');setStatus(data);setError('');}
    catch(e){setError(e instanceof Error?e.message:'Status unavailable');}
  },[engineKey,request]);

  useEffect(()=>{
    if(!accountId||accountType!=='demo'||!keyName)return;
    const saved=localStorage.getItem(keyName)||'';
    if(saved){setEngineKey(saved);return;}
    let cancelled=false;
    connect().then(()=>{}).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'Engine connection failed');});
    return()=>{cancelled=true;};
  },[accountId,accountType,keyName,connect]);

  useEffect(()=>{if(!engineKey)return;void refreshStatus();const timer=setInterval(()=>void refreshStatus(),5000);return()=>clearInterval(timer);},[engineKey,refreshStatus]);

  const start=async()=>{
    setBusy(true);setError('');
    try{
      let key=engineKey;
      if(!key){await connect();key=localStorage.getItem(keyName)||'';}
      if(!key)throw new Error('Persistent engine connection is not ready.');
      const authHeaders={'Content-Type':'application/json','X-Deriv-Account':accountId||'','Authorization':'Bearer '+key};
      const res=await fetch(ENGINE_URL+'/api/session/start',{method:'POST',headers:authHeaders,body:JSON.stringify({stake:Number(stake),stop_loss:Number(stopLoss),take_profit:Number(takeProfit),duration:Number(duration),martingale_enabled:martingaleEnabled,martingale_multiplier:Number(martingaleMultiplier),martingale_max_steps:Number(martingaleMaxSteps)})});
      const data=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(data.detail||'Could not start engine.');
      setStatus({state:data.state,message:data.message});await refreshStatus();
    }catch(e){setError(e instanceof Error?e.message:'Start failed');}
    finally{setBusy(false);}
  };
  const reconnect=async()=>{setBusy(true);setError("");try{await connect();await refreshStatus();}catch(e){setError(e instanceof Error?e.message:"Reconnect failed");}finally{setBusy(false);}};
  const stop=async()=>{
    setBusy(true);setError('');
    try{const data=await request('/api/session/stop','POST',{});setStatus({...status,state:data.state,message:data.message});}
    catch(e){setError(e instanceof Error?e.message:'Stop failed');}
    finally{setBusy(false);}
  };

  const running=['RUNNING','STOPPING'].includes(status.state);
  return <Card className="w-full min-w-0 border-emerald-500/30 shadow-sm">
    <CardHeader className="p-3 pb-2 sm:p-4 sm:pb-2">
      <CardTitle className="flex items-center justify-between gap-2 text-sm">
        <span>777 PERSISTENT AUTO ENGINE</span>
        <span className={'rounded-full border px-2 py-1 text-[10px] '+(running?'border-emerald-500/40 text-emerald-600':'text-muted-foreground')}>{status.state}</span>
      </CardTitle>
      <p className="text-[11px] text-muted-foreground">Hosted execution · continues when Chrome is closed · demo account only</p>
    </CardHeader>
    <CardContent className="space-y-3 p-3 pt-1 sm:p-4 sm:pt-2">
      {!ENGINE_URL&&<div className="rounded-lg bg-amber-500/10 p-2 text-xs">Engine service URL is not configured yet. Deploy the Render service, then set NEXT_PUBLIC_AUTO_ENGINE_URL in Netlify.</div>}
      {accountType!=='demo'&&<div className="rounded-lg bg-rose-500/10 p-2 text-xs">Select your Deriv DEMO account. Live-account auto execution is disabled.</div>}
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[11px] text-muted-foreground">Stake ({currency})<input aria-label="Persistent engine stake" type="number" min="0.35" step="0.01" value={stake} onChange={e=>setStake(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
        <label className="text-[11px] text-muted-foreground">Duration (ticks)<input aria-label="Contract duration in ticks" type="number" min="1" max="10" step="1" value={duration} onChange={e=>setDuration(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
        <label className="text-[11px] text-muted-foreground">Session stop-loss ({currency})<input aria-label="Session stop loss" type="number" min="0.01" step="0.01" value={stopLoss} onChange={e=>setStopLoss(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
        <label className="text-[11px] text-muted-foreground">Session take-profit ({currency})<input aria-label="Session take profit" type="number" min="0.01" step="0.01" value={takeProfit} onChange={e=>setTakeProfit(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground"/></label>
      </div>
      <div className="rounded-lg border p-3 space-y-2">
        <label className="flex min-h-8 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={martingaleEnabled} onChange={e=>setMartingaleEnabled(e.target.checked)} className="h-4 w-4"/> Enable Martingale recovery</label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">Loss multiplier<input aria-label="Martingale multiplier" type="number" min="1.1" max="2" step="0.1" value={martingaleMultiplier} onChange={e=>setMartingaleMultiplier(e.target.value)} disabled={!martingaleEnabled} className="mt-1 min-h-10 w-full rounded-lg border bg-background px-3 text-sm text-foreground disabled:opacity-50"/></label>
          <label className="text-[11px] text-muted-foreground">Maximum recovery steps<input aria-label="Maximum Martingale recovery steps" type="number" min="1" max="3" step="1" value={martingaleMaxSteps} onChange={e=>setMartingaleMaxSteps(e.target.value)} disabled={!martingaleEnabled} className="mt-1 min-h-10 w-full rounded-lg border bg-background px-3 text-sm text-foreground disabled:opacity-50"/></label>
        </div>
        <p className="text-[10px] leading-relaxed text-muted-foreground">After a loss, the next stake increases by the selected multiplier. A win resets it to the base stake. The engine stops after the configured consecutive recovery losses; no unlimited progression.</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-muted/60 p-2"><span className="block text-[10px] text-muted-foreground">Session realized P/L</span><strong className="text-base">{Number(status.realized_pnl||0).toFixed(2)} {currency}</strong></div>
        <div className="rounded-lg bg-muted/60 p-2"><span className="block text-[10px] text-muted-foreground">Open contract</span><strong className="text-sm">{status.open_contract_id?'#'+status.open_contract_id:'None'}</strong></div>
        <div className="rounded-lg bg-muted/60 p-2"><span className="block text-[10px] text-muted-foreground">Next stake</span><strong className="text-sm">{Number(status.next_stake||stake).toFixed(2)} {currency}</strong></div>
        <div className="rounded-lg bg-muted/60 p-2"><span className="block text-[10px] text-muted-foreground">Consecutive losses</span><strong className="text-sm">{status.loss_streak||0}</strong></div>
      </div>
      {status.last_symbol&&<div className="text-xs">Current / last market: <strong>{status.last_symbol} · {status.last_contract}</strong></div>}
      {status.message&&<div className="rounded-lg border p-2 text-xs">{status.message}</div>}
      {error&&<div role="alert" className="rounded-lg bg-rose-500/10 p-2 text-xs text-rose-600">{error}</div>}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Button variant="outline" className="min-h-11 w-full text-xs" disabled={busy||!ENGINE_URL||accountType!=='demo'} onClick={reconnect}>RECONNECT DERIV</Button>
        <Button className="min-h-11 w-full font-bold" disabled={busy||running||!ENGINE_URL||accountType!=='demo'||!(Number(stake)>0&&Number(stake)<=Number(balance))||!(Number(stopLoss)>0)||!(Number(takeProfit)>0)||!(Number(duration)>=1&&Number(duration)<=10)} onClick={start}>{busy?'PLEASE WAIT':'START PERSISTENT AUTO'}</Button>
        <Button variant="destructive" className="min-h-11 w-full font-bold" disabled={busy||(!running&&!status.open_contract_id)} onClick={stop}>STOP ENGINE</Button>
      </div>
      <div className="text-[10px] leading-relaxed text-muted-foreground">The hosted service monitors the session independently of this page. TP/SL are session-level realized-profit limits: an open contract is monitored to settlement, then the engine stops before another purchase once a limit is reached. If the Deriv connection or hosted service fails, the engine pauses and will not keep buying. Martingale is optional and capped; a larger next stake may exceed available balance and stop the session. Historical test results are not a guaranteed win rate.</div>
      {status.trades&&status.trades.length>0&&<div className="space-y-1"><div className="text-[10px] font-bold tracking-wide">RECENT SERVER-RECORDED CONTRACTS</div>{status.trades.slice(0,5).map(t=><div key={t.contract_id} className="flex justify-between gap-2 border-b py-1 text-[10px]"><span>#{t.contract_id} · {t.symbol} · {t.contract_type}</span><span>{t.profit===null?'OPEN':Number(t.profit).toFixed(2)+' '+currency}</span></div>)}</div>}
    </CardContent>
  </Card>;
}
