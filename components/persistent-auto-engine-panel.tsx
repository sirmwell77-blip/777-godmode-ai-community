'use client';

import { useCallback, useEffect, useState } from 'react';
import { getAuthInfo } from '@deriv/core';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

type EngineStatus = {
  state: string;
  stake?: number;
  stop_loss?: number;
  take_profit?: number;
  realized_pnl?: number;
  open_contract_id?: number | null;
  last_symbol?: string | null;
  last_contract?: string | null;
  message?: string | null;
  trades?: Array<{contract_id:number;symbol:string;contract_type:string;stake:number;profit:number|null;status:string}>;
};

const keyFor = (accountId: string) => `777-persistent-engine-key:${accountId}`;

export function PersistentAutoEnginePanel({
  accountId, accountType, currency, balance,
}: {
  accountId?: string;
  accountType?: 'demo' | 'real';
  currency: string;
  balance: string;
}) {
  const baseUrl = (process.env.NEXT_PUBLIC_AUTO_ENGINE_URL ?? '').replace(/\/$/, '');
  const [stake, setStake] = useState('1');
  const [duration, setDuration] = useState('5');
  const [stopLoss, setStopLoss] = useState('10');
  const [takeProfit, setTakeProfit] = useState('10');
  const [martingale, setMartingale] = useState(false);
  const [state, setState] = useState<EngineStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Connect a Deriv demo account to configure the persistent engine.');

  const getEngineKey = useCallback(() => {
    if (!accountId) return '';
    return window.localStorage.getItem(keyFor(accountId)) ?? '';
  }, [accountId]);

  const request = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    if (!baseUrl) throw new Error('Persistent engine URL is not configured on this dashboard.');
    if (!accountId) throw new Error('Connect a Deriv account first.');
    const engineKey = getEngineKey();
    if (!engineKey) throw new Error('Persistent engine is not connected to this demo account yet. Press CONNECT DEMO.');
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${engineKey}`,
        'X-Deriv-Account': accountId,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail ?? `Engine request failed (${response.status}).`);
    return data;
  }, [baseUrl, accountId, getEngineKey]);

  const refreshStatus = useCallback(async () => {
    if (!accountId || !getEngineKey() || !baseUrl) return;
    try {
      const data = await request('/api/session/status');
      setState(data);
      if (data.message) setMessage(data.message);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not read engine status.');
    }
  }, [accountId, baseUrl, getEngineKey, request]);

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshStatus]);

  const connect = async () => {
    if (!baseUrl) throw new Error('Engine URL is not configured. Set NEXT_PUBLIC_AUTO_ENGINE_URL and redeploy the dashboard.');
    if (!accountId || accountType !== 'demo') throw new Error('Select and connect a Deriv demo account first.');
    const auth = getAuthInfo() as any;
    if (!auth?.access_token) throw new Error('Deriv OAuth session is missing. Reconnect your demo account.');
    const response = await fetch(`${baseUrl}/api/connect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${auth.access_token}`,
      },
      body: JSON.stringify({
        account_id: accountId,
        refresh_token: auth.refresh_token ?? null,
        expires_at: Number(auth.expires_at ?? 0),
        scope: Array.isArray(auth.scope) ? auth.scope.join(' ') : String(auth.scope ?? process.env.NEXT_PUBLIC_DERIV_OAUTH_SCOPES ?? ''),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail ?? `Demo connection failed (${response.status}).`);
    window.localStorage.setItem(keyFor(accountId), data.engine_key);
    setMessage(`Connected to persistent engine · ${data.account_id} · DEMO ONLY`);
    await refreshStatus();
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Engine request failed.'); }
    finally { setBusy(false); }
  };

  const start = async () => {
    if (accountType !== 'demo') throw new Error('Persistent execution is demo-account only.');
    await request('/api/session/start', 'POST', {
      stake: Number(stake),
      duration: Number(duration),
      stop_loss: Number(stopLoss),
      take_profit: Number(takeProfit),
      martingale_enabled: martingale,
      martingale_multiplier: 1.5,
      martingale_max_steps: 2,
    });
    setMessage('Persistent demo session started. The worker scans independently of this browser.');
    await refreshStatus();
  };

  const stop = async () => {
    const data = await request('/api/session/stop', 'POST');
    setMessage(data.message ?? 'Stop requested. Any open contract will be monitored to settlement.');
    await refreshStatus();
  };

  const running = state?.state === 'RUNNING' || state?.state === 'STOPPING';
  const connected = !!accountId && !!getEngineKey();

  return (
    <Card className="mt-3 w-full overflow-hidden rounded-2xl border-emerald-500/40 shadow-sm">
      <CardHeader className="p-3 pb-2 sm:p-4 sm:pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-sm">
          <span>RAILWAY PERSISTENT DEMO ENGINE</span>
          <span className={`rounded-full border px-2 py-1 text-[10px] ${running ? 'text-emerald-600' : 'text-muted-foreground'}`}>
            {state?.state ?? (connected ? 'CONNECTED' : 'NOT CONNECTED')}
          </span>
        </CardTitle>
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          Runs on Railway, not in this browser. Closing Chrome does not stop the worker. Demo account only; no live-account execution.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 p-3 pt-1 sm:p-4">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-muted-foreground">Stake ({currency})
            <input type="number" min="0.35" step="0.01" value={stake} onChange={e=>setStake(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground" />
          </label>
          <label className="text-[11px] text-muted-foreground">Duration (ticks)
            <input type="number" min="1" max="10" value={duration} onChange={e=>setDuration(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground" />
          </label>
          <label className="text-[11px] text-muted-foreground">Session stop-loss ({currency})
            <input type="number" min="0.01" step="0.01" value={stopLoss} onChange={e=>setStopLoss(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground" />
          </label>
          <label className="text-[11px] text-muted-foreground">Session take-profit ({currency})
            <input type="number" min="0.01" step="0.01" value={takeProfit} onChange={e=>setTakeProfit(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border bg-background px-3 text-sm text-foreground" />
          </label>
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={martingale} onChange={e=>setMartingale(e.target.checked)} />
          Enable bounded Martingale (max 2 recovery steps, 1.5x; higher risk)
        </label>
        <div className="rounded-lg bg-muted/60 p-2 text-xs">
          Session P/L: <strong>{Number(state?.realized_pnl ?? 0).toFixed(2)} {currency}</strong>
          {' · '}Open contract: <strong>{state?.open_contract_id ?? 'None'}</strong>
          {state?.last_symbol ? <span className="block pt-1">Last market: {state.last_symbol} · {state.last_contract}</span> : null}
        </div>
        <div className="break-words text-xs text-muted-foreground" role="status">{message}</div>
        <div className="grid grid-cols-2 gap-2">
          <Button className="min-h-11" variant="outline" disabled={busy || !accountId || accountType !== 'demo'} onClick={()=>void run(connect)}>CONNECT DEMO</Button>
          <Button className="min-h-11 font-bold" disabled={busy || running || !connected || accountType !== 'demo' || Number(stake)<0.35 || Number(stake)>Number(balance) || Number(duration)<1 || Number(duration)>10 || Number(stopLoss)<=0 || Number(takeProfit)<=0} onClick={()=>void run(start)}>START PERSISTENT AUTO</Button>
          <Button className="col-span-2 min-h-11" variant="destructive" disabled={busy || !connected || !running} onClick={()=>void run(stop)}>STOP ENGINE</Button>
        </div>
        <p className="text-[10px] leading-relaxed text-muted-foreground">
          The engine waits when no candidate passes its confidence and payout checks. TP/SL are realized session limits, not guaranteed early contract closes. Initial testing should use a small demo stake with Martingale off.
        </p>
      </CardContent>
    </Card>
  );
}
