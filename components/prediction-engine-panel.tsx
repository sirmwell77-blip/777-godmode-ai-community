'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { getLastDigit } from '@/lib/digit-stats';
import type { ContractMode } from '@/lib/types';

type RecordRow = {
  predicted: number;
  actual: number;
  at: number;
  sourceEpoch: number;
  settledEpoch: number;
  probabilities: number[];
};
type PendingRow = {
  predicted: number;
  sourcePrice: number;
  sourceEpoch: number;
  probabilities: number[];
};
type Props = {
  prices: number[];
  pipSize: number;
  symbol: string;
  contractMode: ContractMode;
  selectedDigit: number;
  currentEpoch: number | null;
};

function distribution(digits: number[]) {
  const counts = Array(10).fill(1) as number[];
  digits.forEach((digit) => counts[digit]++);
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((n) => n / total);
}

function buildForecast(history: number[], pipSize: number) {
  const digits = history.map((price) => getLastDigit(price, pipSize));
  const baseWindow = digits.slice(-200);
  const recentWindow = digits.slice(-30);
  const previous = digits[digits.length - 1];
  const base = distribution(baseWindow);
  const recent = distribution(recentWindow);
  const transitions = Array(10).fill(1) as number[];
  let transitionCount = 0;
  for (let i = 0; i < digits.length - 1; i++) {
    if (digits[i] === previous) {
      transitions[digits[i + 1]]++;
      transitionCount++;
    }
  }
  const transitionTotal = transitions.reduce((a, b) => a + b, 0);
  const transition = transitions.map((n) => n / transitionTotal);
  const transitionWeight = transitionCount >= 8 ? 0.25 : 0;
  const raw = base.map((p, i) => p * (0.55 - transitionWeight) + recent[i] * 0.25 + transition[i] * transitionWeight + p * 0.20);
  const sum = raw.reduce((a, b) => a + b, 0);
  const probabilities = raw.map((p) => p / sum);
  const ranked = probabilities.map((p, digit) => ({ digit, p })).sort((a, b) => b.p - a.p);
  return { probabilities, top: ranked[0], second: ranked[1], sample: digits.length, transitionCount };
}

function contractProbability(probabilities: number[], contract: ContractMode, barrier: number) {
  if (contract === 'DIGITMATCH') return probabilities[barrier] ?? 0;
  if (contract === 'DIGITDIFF') return 1 - (probabilities[barrier] ?? 0);
  if (contract === 'DIGITOVER') return probabilities.slice(barrier + 1).reduce((a, b) => a + b, 0);
  if (contract === 'DIGITUNDER') return probabilities.slice(0, barrier).reduce((a, b) => a + b, 0);
  if (contract === 'DIGITEVEN') return probabilities.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
  return probabilities.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
}

export function PredictionEnginePanel({ prices, pipSize, symbol, contractMode, selectedDigit, currentEpoch }: Props) {
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const storageKey = `777-godmode-predictions-v2:${symbol}`;
  const pendingKey = `777-godmode-pending-v2:${symbol}`;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      const parsed = saved ? JSON.parse(saved) as unknown : [];
      const valid = Array.isArray(parsed) ? parsed.filter((row): row is RecordRow =>
        !!row &&
        typeof row.predicted === 'number' &&
        typeof row.actual === 'number' &&
        typeof row.at === 'number' &&
        typeof row.sourceEpoch === 'number' &&
        typeof row.settledEpoch === 'number' &&
        Array.isArray(row.probabilities) &&
        row.probabilities.length === 10
      ) : [];
      setRecords(valid.slice(-1000));
    } catch {
      setRecords([]);
    }
    setLoaded(true);
  }, [storageKey]);

  useEffect(() => {
    if (!loaded || prices.length < 30 || currentEpoch === null || !Number.isFinite(currentEpoch)) return;
    const current = prices[prices.length - 1];
    const currentDigit = getLastDigit(current, pipSize);
    try {
      const pendingRaw = localStorage.getItem(pendingKey);
      const pending = pendingRaw ? JSON.parse(pendingRaw) as PendingRow : null;

      if (pending && currentEpoch > pending.sourceEpoch) {
        const row: RecordRow = {
          predicted: pending.predicted,
          actual: currentDigit,
          at: Date.now(),
          sourceEpoch: pending.sourceEpoch,
          settledEpoch: currentEpoch,
          probabilities: pending.probabilities,
        };
        setRecords((old) => {
          const next = [...old, row].slice(-1000);
          localStorage.setItem(storageKey, JSON.stringify(next));
          return next;
        });
        localStorage.removeItem(pendingKey);
      }

      if (!pending || currentEpoch > pending.sourceEpoch) {
        const forecast = buildForecast(prices, pipSize);
        localStorage.setItem(pendingKey, JSON.stringify({
          predicted: forecast.top.digit,
          sourcePrice: current,
          sourceEpoch: currentEpoch,
          probabilities: forecast.probabilities,
        } satisfies PendingRow));
      }
    } catch {
      // Storage may be unavailable; the live forecast still renders.
    }
  }, [prices, pipSize, currentEpoch, loaded, pendingKey, storageKey]);

  const forecast = useMemo(() => buildForecast(prices, pipSize), [prices, pipSize]);
  const contractChance = contractProbability(forecast.probabilities, contractMode, selectedDigit);
  const settled = records.length;
  const wins = records.filter((r) => r.predicted === r.actual).length;
  const hitRate = settled ? (wins / settled) * 100 : 0;
  const brierScore = settled
    ? records.reduce((total, row) => total + row.probabilities.reduce(
        (sum, probability, digit) => sum + (probability - (row.actual === digit ? 1 : 0)) ** 2,
        0
      ), 0) / settled
    : null;
  const enoughData = forecast.sample >= 100;
  const signal = enoughData && forecast.top.p * 100 >= 15 && (forecast.top.p - forecast.second.p) >= 0.025;

  return (
    <Card className="mt-4 border-primary/30">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-base">
          <span>777 GODMODE AI · Prediction Engine</span>
          <span className="text-[10px] rounded-full border px-2 py-1 text-muted-foreground">RESEARCH MODE</span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">Statistical ensemble · last 200 ticks · recent 30 ticks · conditional transitions</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg bg-muted/50 p-3">
            <div className="text-xs text-muted-foreground">Next-digit candidate</div>
            <div className="text-3xl font-bold">{forecast.top.digit}</div>
            <div className="text-xs text-muted-foreground">{(forecast.top.p * 100).toFixed(1)}% model estimate</div>
          </div>
          <div className="rounded-lg bg-muted/50 p-3">
            <div className="text-xs text-muted-foreground">Selected contract estimate</div>
            <div className="text-2xl font-bold">{(contractChance * 100).toFixed(1)}%</div>
            <div className="text-xs text-muted-foreground">{contractMode} · barrier {selectedDigit}</div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className={signal ? 'text-sm font-semibold text-amber-500' : 'text-sm font-semibold text-muted-foreground'}>
            {signal ? 'RESEARCH CANDIDATE — NOT VALIDATED' : 'NO TRADE — INSUFFICIENT EDGE'}
          </span>
          <span className="text-xs text-muted-foreground">{forecast.sample} ticks</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{settled}</div><div className="text-[10px] text-muted-foreground">Settled forecasts</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{settled ? wins : '—'}</div><div className="text-[10px] text-muted-foreground">Exact digit hits</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{settled ? hitRate.toFixed(1) + '%' : '—'}</div><div className="text-[10px] text-muted-foreground">Observed hit rate</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{brierScore === null ? '—' : brierScore.toFixed(3)}</div><div className="text-[10px] text-muted-foreground">Multiclass Brier</div></div>
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Experimental statistical estimates only. Forecasts retain their original probability distribution and are scored against the next received tick using exact-digit hit rate and multiclass Brier score. A reconnect or missed tick can make the next received tick differ from the immediately following market tick. Results are stored in this browser only; no trade is executed by this engine.
        </p>
      </CardContent>
    </Card>
  );
}
