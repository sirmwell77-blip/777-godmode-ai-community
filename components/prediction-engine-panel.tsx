'use client';

import { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { getLastDigit } from '@/lib/digit-stats';
import type { ContractMode, ProposalInfo } from '@/lib/types';

type RecordRow = {
  predicted: number;
  actual: number;
  at: number;
  sourceEpoch: number;
  settledEpoch: number;
  probabilities: number[];
  frequencyProbabilities: number[];
  contractMode: ContractMode;
  barrier: number;
  contractProbability: number;
  askPrice: number | null;
  payout: number | null;
};
type PendingRow = {
  predicted: number;
  sourceEpoch: number;
  probabilities: number[];
  frequencyProbabilities: number[];
  contractMode: ContractMode;
  barrier: number;
  contractProbability: number;
  askPrice: number | null;
  payout: number | null;
};
type Props = {
  prices: number[];
  pipSize: number;
  symbol: string;
  contractMode: ContractMode;
  selectedDigit: number;
  currentEpoch: number | null;
  proposal: ProposalInfo | null;
  duration: number;
};

const UNIFORM_BRIER = 0.9;
const emptyDistribution = () => Array(10).fill(0.1) as number[];

function distribution(digits: number[]) {
  if (!digits.length) return emptyDistribution();
  const counts = Array(10).fill(1) as number[];
  digits.forEach((digit) => { if (digit >= 0 && digit <= 9) counts[digit]++; });
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((n) => n / total);
}

function buildForecast(history: number[], pipSize: number) {
  const digits = history.map((price) => getLastDigit(price, pipSize));
  const baseWindow = digits.slice(-200);
  const recentWindow = digits.slice(-30);
  const previous = digits[digits.length - 1];
  const frequencyProbabilities = distribution(baseWindow);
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
  const raw = frequencyProbabilities.map((p, i) =>
    p * (0.55 - transitionWeight) + recent[i] * 0.25 + transition[i] * transitionWeight + p * 0.20
  );
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  const probabilities = raw.map((p) => p / sum);
  const ranked = probabilities.map((p, digit) => ({ digit, p })).sort((a, b) => b.p - a.p);
  return { probabilities, frequencyProbabilities, top: ranked[0], second: ranked[1], sample: digits.length };
}

function contractProbability(probabilities: number[], contract: ContractMode, barrier: number) {
  if (contract === 'DIGITMATCH') return probabilities[barrier] ?? 0;
  if (contract === 'DIGITDIFF') return 1 - (probabilities[barrier] ?? 0);
  if (contract === 'DIGITOVER') return probabilities.slice(barrier + 1).reduce((a, b) => a + b, 0);
  if (contract === 'DIGITUNDER') return probabilities.slice(0, barrier).reduce((a, b) => a + b, 0);
  if (contract === 'DIGITEVEN') return probabilities.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0);
  return probabilities.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0);
}

type ContractCandidate = { mode: ContractMode; barrier: number; probability: number };

function compareContracts(probabilities: number[]): ContractCandidate[] {
  const modes: ContractMode[] = ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD'];
  return modes.flatMap((mode) => {
    const barriers = mode === 'DIGITEVEN' || mode === 'DIGITODD' ? [0] : Array.from({ length: 10 }, (_, i) => i);
    return barriers.map((barrier) => ({
      mode,
      barrier,
      probability: contractProbability(probabilities, mode, barrier),
    }));
  }).sort((a, b) => b.probability - a.probability);
}

function brier(rows: RecordRow[], key: 'probabilities' | 'frequencyProbabilities') {
  if (!rows.length) return null;
  return rows.reduce((total, row) => total + row[key].reduce(
    (sum, probability, digit) => sum + (probability - (row.actual === digit ? 1 : 0)) ** 2, 0
  ), 0) / rows.length;
}

function isContractWin(row: RecordRow) {
  switch (row.contractMode) {
    case 'DIGITMATCH': return row.actual === row.barrier;
    case 'DIGITDIFF': return row.actual !== row.barrier;
    case 'DIGITOVER': return row.actual > row.barrier;
    case 'DIGITUNDER': return row.actual < row.barrier;
    case 'DIGITEVEN': return row.actual % 2 === 0;
    case 'DIGITODD': return row.actual % 2 === 1;
  }
}

function rollingStats(rows: RecordRow[], size: number) {
  const sample = rows.slice(-size);
  const scored = sample.filter((row) => row.askPrice !== null && row.payout !== null && row.payout > 0);
  const wins = scored.filter(isContractWin).length;
  const net = scored.reduce((sum, row) => {
    const won = isContractWin(row);
    return sum + (won ? row.payout! - row.askPrice! : -row.askPrice!);
  }, 0);
  return { count: sample.length, scored: scored.length, hitRate: scored.length ? wins / scored.length * 100 : null, net };
}


function RiskManager({ baseStake, askPrice, payout, latestSettlement }: { baseStake: number; askPrice: number | null; payout: number | null; latestSettlement: RecordRow | null }) {
  const [stopLoss, setStopLoss] = useState('10');
  const [takeProfit, setTakeProfit] = useState('10');
  const [multiplier, setMultiplier] = useState('1.5');
  const [maxSteps, setMaxSteps] = useState('2');
  const [maxStake, setMaxStake] = useState('5');
  const [sessionNet, setSessionNet] = useState(0);
  const [step, setStep] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [continuous, setContinuous] = useState(false);
  const [rounds, setRounds] = useState(0);
  const [lastProcessedEpoch, setLastProcessedEpoch] = useState(0);
  useEffect(() => {
    try {
      const saved = localStorage.getItem('777-godmode-risk-v1');
      if (saved) {
        const v = JSON.parse(saved);
        if (typeof v.stopLoss === 'string') setStopLoss(v.stopLoss);
        if (typeof v.takeProfit === 'string') setTakeProfit(v.takeProfit);
        if (typeof v.multiplier === 'string') setMultiplier(v.multiplier);
        if (typeof v.maxSteps === 'string') setMaxSteps(v.maxSteps);
        if (typeof v.maxStake === 'string') setMaxStake(v.maxStake);
        if (typeof v.sessionNet === 'number') setSessionNet(v.sessionNet);
        if (typeof v.step === 'number') setStep(v.step);
        if (typeof v.rounds === 'number') setRounds(v.rounds);
        if (typeof v.lastProcessedEpoch === 'number') setLastProcessedEpoch(v.lastProcessedEpoch);
      }
    } catch {}
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    localStorage.setItem('777-godmode-risk-v1', JSON.stringify({ stopLoss, takeProfit, multiplier, maxSteps, maxStake, sessionNet, step, rounds, lastProcessedEpoch }));
  }, [loaded, stopLoss, takeProfit, multiplier, maxSteps, maxStake, sessionNet, step, rounds, lastProcessedEpoch]);
  const sl = Math.max(0, Number(stopLoss) || 0);
  const tp = Math.max(0, Number(takeProfit) || 0);
  const factor = Math.max(1, Math.min(3, Number(multiplier) || 1));
  const steps = Math.max(0, Math.min(5, Math.floor(Number(maxSteps) || 0)));
  const cap = Math.max(1, Number(maxStake) || 1);
  const proposedStake = baseStake > 0 ? Math.min(baseStake * Math.pow(factor, step), baseStake * cap) : 0;
  const halted = (sl > 0 && sessionNet <= -sl) || (tp > 0 && sessionNet >= tp) || step > steps || (step > 0 && proposedStake >= baseStake * cap);
  const quoteReady = askPrice !== null && payout !== null && askPrice > 0 && payout > 0;
  useEffect(() => {
    if (halted) { setContinuous(false); return; }
    if (!continuous || !latestSettlement || latestSettlement.settledEpoch <= lastProcessedEpoch) return;
    if (latestSettlement.askPrice === null || latestSettlement.payout === null) {
      setLastProcessedEpoch(latestSettlement.settledEpoch);
      return;
    }
    const won = isContractWin(latestSettlement);
    const simulatedStake = latestSettlement.askPrice * Math.min(Math.pow(factor, step), cap);
    const delta = won
      ? (latestSettlement.payout - latestSettlement.askPrice) * (simulatedStake / latestSettlement.askPrice)
      : -simulatedStake;
    setSessionNet(v => v + delta);
    setRounds(v => v + 1);
    setStep(won ? 0 : step + 1);
    setLastProcessedEpoch(latestSettlement.settledEpoch);
  }, [continuous, latestSettlement, lastProcessedEpoch, factor, step, cap, halted]);
  const settle = (won: boolean) => {
    if (!quoteReady || halted) return;
    const delta = won ? (payout! - askPrice!) * (proposedStake / askPrice!) : -proposedStake;
    setSessionNet((v) => v + delta);
    setStep(won ? 0 : step + 1);
  };
  return (
    <section className="rounded-lg border p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold">SESSION RISK · MARTINGALE PLANNER</h3>
        <span className="text-[10px] rounded-full border px-2 py-1 text-muted-foreground">MANUAL LOG</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1"><Label className="text-xs">Stop Loss (USD)</Label><Input type="number" min="0" step="0.01" value={stopLoss} onChange={e => setStopLoss(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">Take Profit (USD)</Label><Input type="number" min="0" step="0.01" value={takeProfit} onChange={e => setTakeProfit(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">Martingale multiplier</Label><Input type="number" min="1" max="3" step="0.1" value={multiplier} onChange={e => setMultiplier(e.target.value)} /></div>
        <div className="space-y-1"><Label className="text-xs">Maximum recovery steps</Label><Input type="number" min="0" max="5" step="1" value={maxSteps} onChange={e => setMaxSteps(e.target.value)} /></div>
        <div className="space-y-1 col-span-2"><Label className="text-xs">Stake cap (× base stake)</Label><Input type="number" min="1" max="20" step="1" value={maxStake} onChange={e => setMaxStake(e.target.value)} /></div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Session P/L (manually logged)</div><strong className={sessionNet >= 0 ? 'text-emerald-600' : 'text-rose-500'}>{sessionNet >= 0 ? '+' : ''}{sessionNet.toFixed(2)} USD</strong></div>
        <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Next planned stake</div><strong>{proposedStake.toFixed(2)} USD</strong><div className="text-muted-foreground">Recovery step {step}/{steps}</div></div>
      </div>
      <div className={halted ? 'rounded-md border border-rose-500 p-2 text-xs font-semibold text-rose-500' : 'rounded-md border p-2 text-xs'}>
        {halted ? 'RISK LIMIT REACHED — STOP THE SESSION. Reset only after reviewing results.' : 'Risk limits active. Stop Loss and Take Profit are session thresholds; stake plan is advisory.'}
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" className="flex-1" disabled={!quoteReady || halted} onClick={() => settle(false)}>Log settled loss</Button>
        <Button size="sm" variant="outline" className="flex-1" disabled={!quoteReady || halted} onClick={() => settle(true)}>Log settled win</Button>
      </div>
      <Button size="sm" variant="ghost" className="w-full" onClick={() => { setSessionNet(0); setStep(0); setRounds(0); setLastProcessedEpoch(latestSettlement?.settledEpoch ?? 0); setContinuous(false); }}>Reset session log</Button>
      <p className="text-[10px] leading-relaxed text-muted-foreground">Continuous mode automatically scores new paper forecasts from the local research ledger and applies the capped stake progression to simulated P/L only. It does not place orders, read account settlement, or block the Deriv Buy control. Martingale can multiply losses quickly; the hard step and stake caps are deliberate. Keep multiplier at 1 to disable progression.</p>
    </section>
  );
}

export function PredictionEnginePanel({ prices, pipSize, symbol, contractMode, selectedDigit, currentEpoch, proposal, duration }: Props) {
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const storageKey = `777-godmode-predictions-v3:${symbol}`;
  const pendingKey = `777-godmode-pending-v3:${symbol}`;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      const parsed = saved ? JSON.parse(saved) as unknown : [];
      const valid = Array.isArray(parsed) ? parsed.filter((row): row is RecordRow =>
        !!row && typeof row.predicted === 'number' && typeof row.actual === 'number' &&
        typeof row.sourceEpoch === 'number' && typeof row.settledEpoch === 'number' &&
        Array.isArray(row.probabilities) && row.probabilities.length === 10 &&
        Array.isArray(row.frequencyProbabilities) && row.frequencyProbabilities.length === 10 &&
        typeof row.contractMode === 'string' && typeof row.barrier === 'number' &&
        typeof row.contractProbability === 'number'
      ) : [];
      setRecords(valid.slice(-1000));
    } catch { setRecords([]); }
    setLoaded(true);
  }, [storageKey]);

  useEffect(() => {
    if (!loaded || prices.length < 30 || currentEpoch === null || !Number.isFinite(currentEpoch)) return;
    const currentDigit = getLastDigit(prices[prices.length - 1], pipSize);
    try {
      const raw = localStorage.getItem(pendingKey);
      const pending = raw ? JSON.parse(raw) as PendingRow : null;
      if (pending && currentEpoch > pending.sourceEpoch) {
        const row: RecordRow = {
          ...pending, actual: currentDigit, at: Date.now(), settledEpoch: currentEpoch,
        };
        setRecords((old) => {
          const next = [...old, row].slice(-1000);
          localStorage.setItem(storageKey, JSON.stringify(next));
          return next;
        });
        localStorage.removeItem(pendingKey);
      }
      if (pending && currentEpoch === pending.sourceEpoch && proposal) {
        // Attach the live quote if the proposal arrived after this tick's forecast.
        const quoteUpdated: PendingRow = {
          ...pending,
          contractMode,
          barrier: selectedDigit,
          contractProbability: contractProbability(pending.probabilities, contractMode, selectedDigit),
          askPrice: Number.isFinite(proposal.askPrice) ? proposal.askPrice : null,
          payout: Number.isFinite(proposal.payout) ? proposal.payout : null,
        };
        localStorage.setItem(pendingKey, JSON.stringify(quoteUpdated));
      }

      if (!pending || currentEpoch > pending.sourceEpoch) {
        const forecast = buildForecast(prices, pipSize);
        const askPrice = proposal && Number.isFinite(proposal.askPrice) ? proposal.askPrice : null;
        const payout = proposal && Number.isFinite(proposal.payout) ? proposal.payout : null;
        const nextPending: PendingRow = {
          predicted: forecast.top.digit,
          sourceEpoch: currentEpoch,
          probabilities: forecast.probabilities,
          frequencyProbabilities: forecast.frequencyProbabilities,
          contractMode,
          barrier: selectedDigit,
          contractProbability: contractProbability(forecast.probabilities, contractMode, selectedDigit),
          askPrice,
          payout,
        };
        localStorage.setItem(pendingKey, JSON.stringify(nextPending));
      }
    } catch {
      // Browser storage can be unavailable; the panel remains read-only.
    }
  }, [prices, pipSize, currentEpoch, loaded, pendingKey, storageKey, contractMode, selectedDigit, proposal]);

  const forecast = useMemo(() => buildForecast(prices, pipSize), [prices, pipSize]);
  const contractChance = contractProbability(forecast.probabilities, contractMode, selectedDigit);
  const modelBrier = brier(records, 'probabilities');
  const frequencyBrier = brier(records, 'frequencyProbabilities');
  const calibration = [0, 1, 2, 3, 4].map((bin) => {
    const rows = records.filter((row) => {
      const confidence = Math.max(...row.probabilities);
      return Math.max(0, Math.min(4, Math.floor(confidence * 10) - 1)) === bin;
    });
    const hits = rows.filter((row) => row.predicted === row.actual).length;
    return { label: `${(bin + 1) * 10}–${(bin + 2) * 10}%`, count: rows.length, observed: rows.length ? hits / rows.length * 100 : null };
  });
  // Even/Odd contracts do not use a digit barrier. Pool their history across
  // all selected digits so changing the decorative digit selector cannot split
  // an otherwise identical contract sample into misleading tiny groups.
  const sameContract = records.filter((row) =>
    row.contractMode === contractMode &&
    (contractMode === 'DIGITEVEN' || contractMode === 'DIGITODD' || row.barrier === selectedDigit)
  );
  const windows = [100, 500, 1000].map((size) => ({ size, ...rollingStats(sameContract, size) }));
  const latest = windows[0];
  const priced = latest.scored;
  const ask = proposal?.askPrice ?? null;
  const payout = proposal?.payout ?? null;
  const breakEven = ask !== null && payout !== null && payout > 0 ? ask / payout : null;
  const expectedNet = breakEven !== null ? contractChance * payout! - ask! : null;
  const modelBeatsBaselines = modelBrier !== null && frequencyBrier !== null &&
    modelBrier < UNIFORM_BRIER && modelBrier < frequencyBrier;
  const validatedEdge = latest.scored >= 100 && latest.net > 0 && modelBeatsBaselines &&
    expectedNet !== null && expectedNet > 0;
  const signal = validatedEdge && duration === 1;
  useEffect(() => {
    const report = {
      eligible: signal,
      symbol,
      contractMode,
      barrier: selectedDigit,
      duration,
      pricedRounds: latest.scored,
      modelBrier,
      frequencyBrier,
      expectedNet,
      checkedAt: Date.now(),
    };
    try {
      localStorage.setItem('777-godmode-entry-report-v1', JSON.stringify(report));
      window.dispatchEvent(new CustomEvent('777-godmode-entry-report', { detail: report }));
    } catch {}
  }, [signal, symbol, contractMode, selectedDigit, duration, latest.scored, modelBrier, frequencyBrier, expectedNet]);
  const contractCandidates = useMemo(() => compareContracts(forecast.probabilities).slice(0, 6), [forecast.probabilities]);
  const rejectionReasons = [
    duration !== 1 ? `Duration mismatch: model tests 1 tick, selected duration is ${duration} ticks.` : null,
    latest.scored < 100 ? `Insufficient priced history: ${latest.scored}/100 required rounds.` : null,
    latest.scored >= 100 && latest.net <= 0 ? 'Recent historical net is not positive after the recorded proposal costs.' : null,
    !modelBeatsBaselines ? 'The model has not beaten both the uniform and frequency baselines.' : null,
    expectedNet === null ? 'Waiting for a valid live proposal price and payout.' : expectedNet <= 0 ? 'Current proposal has non-positive estimated net value.' : null,
  ].filter((reason): reason is string => !!reason);

  return (
    <Card className="mt-4 border-primary/30">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center justify-between text-base">
          <span>777 GODMODE AI · Prediction Engine</span>
          <span className="text-[10px] rounded-full border px-2 py-1 text-muted-foreground">RESEARCH MODE</span>
        </CardTitle>
        <p className="text-xs text-muted-foreground">Ensemble vs uniform and frequency baselines · empirical calibration · payout-aware evaluation</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <section className="rounded-lg border-2 border-primary/30 p-3 space-y-2">
          <h3 className="text-sm font-bold">ENTRY & EXIT PLAN</h3>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">Decision</span>
            <strong className={signal && duration === 1 ? 'text-sm text-emerald-600' : 'text-sm text-rose-500'}>{signal ? 'RESEARCH CHECKS PASSED — MANUAL REVIEW ONLY' : 'NO ENTRY — WAIT'}</strong>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Contract</div><strong>{contractMode} · {selectedDigit}</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Predicted winning probability</div><strong className="text-lg">{(contractChance * 100).toFixed(1)}%</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Historical win rate</div><strong className="text-lg">{latest.hitRate === null ? 'Not enough data' : `${latest.hitRate.toFixed(1)}%`}</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Historical sample</div><strong>{latest.scored} priced rounds</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Forecast horizon</div><strong>1 next tick</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Recommended duration</div><strong>1 tick / round</strong></div>
            <div className="rounded bg-muted/50 p-2"><div className="text-muted-foreground">Selected duration</div><strong>{duration} ticks</strong></div>
          </div>
          <div className="text-xs leading-relaxed text-muted-foreground">
            {signal
              ? 'The one-tick research checks pass for the selected contract. This is not a guarantee or an automatic purchase; review the live quote and risk before any manual action.'
              : rejectionReasons.join(' ') || 'No statistically qualified entry. Wait for more evidence.'}
          </div>
          <div className="text-xs"><strong>Exit:</strong> contract expiry after 1 tick if manually entered. No automatic re-entry.</div>
          <div className="text-[10px] leading-relaxed text-muted-foreground">Predicted probability is the model estimate for the selected contract. Historical win rate is the observed result from the priced sample shown above; it is not a guarantee or a reliable long-run rate when the sample is small.</div>
        </section>
        <section className="space-y-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Contract probability comparison</h3>
            <span className="text-[10px] text-muted-foreground">1-tick model · research only</span>
          </div>
          <p className="text-[10px] text-muted-foreground">Ranks model-implied probabilities across MATCH, DIFFER, OVER, UNDER, EVEN and ODD. These are not live payout comparisons: only the currently selected contract has the proposal quote shown below.</p>
          <div className="space-y-1.5">
            {contractCandidates.map((candidate, index) => (
              <div key={`${candidate.mode}-${candidate.barrier}`} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1.5 text-xs">
                <span className="min-w-0"><strong>#{index + 1} {candidate.mode}</strong>{candidate.mode !== 'DIGITEVEN' && candidate.mode !== 'DIGITODD' ? ` · ${candidate.barrier}` : ''}{candidate.mode === contractMode && (candidate.mode === 'DIGITEVEN' || candidate.mode === 'DIGITODD' || candidate.barrier === selectedDigit) ? ' · SELECTED' : ''}</span>
                <strong>{(candidate.probability * 100).toFixed(1)}%</strong>
              </div>
            ))}
          </div>
        </section>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg bg-muted/50 p-3">
            <div className="text-xs text-muted-foreground">Next-digit candidate</div>
            <div className="text-3xl font-bold">{forecast.top.digit}</div>
            <div className="text-xs text-muted-foreground">{(forecast.top.p * 100).toFixed(1)}% experimental estimate</div>
          </div>
          <div className="rounded-lg bg-muted/50 p-3">
            <div className="text-xs text-muted-foreground">Selected contract estimate</div>
            <div className="text-2xl font-bold">{(contractChance * 100).toFixed(1)}%</div>
            <div className="text-xs text-muted-foreground">{contractMode} · barrier {selectedDigit}</div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className={signal ? 'text-sm font-semibold text-amber-500' : 'text-sm font-semibold text-muted-foreground'}>
            {signal ? 'RESEARCH EDGE — NOT A TRADE INSTRUCTION' : 'NO TRADE — EDGE NOT PROVEN'}
          </span>
          <span className="text-xs text-muted-foreground">{forecast.sample} ticks</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{records.length}</div><div className="text-[10px] text-muted-foreground">Settled forecasts</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{modelBrier === null ? '—' : modelBrier.toFixed(3)}</div><div className="text-[10px] text-muted-foreground">Model Brier</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{frequencyBrier === null ? '—' : frequencyBrier.toFixed(3)}</div><div className="text-[10px] text-muted-foreground">Frequency Brier</div></div>
          <div className="rounded-md border p-2"><div className="text-lg font-semibold">{UNIFORM_BRIER.toFixed(3)}</div><div className="text-[10px] text-muted-foreground">Uniform baseline</div></div>
        </div>
        <RiskManager baseStake={Number(proposal?.askPrice ?? 0)} askPrice={ask} payout={payout} latestSettlement={sameContract.length ? sameContract[sameContract.length - 1] : null} />
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Probability calibration</h3>
          <div className="grid grid-cols-5 gap-1 text-center">
            {calibration.map((bin) => <div key={bin.label} className="rounded border p-1">
              <div className="text-[10px] text-muted-foreground">{bin.label}</div>
              <div className="text-xs font-semibold">{bin.observed === null ? '—' : `${bin.observed.toFixed(0)}%`}</div>
              <div className="text-[10px] text-muted-foreground">n={bin.count}</div>
            </div>)}
          </div>
          <p className="text-[10px] text-muted-foreground">Observed exact-digit hit rate within each top-probability band. Empty or small bins are not reliable.</p>
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Rolling contract results · {contractMode} · barrier {selectedDigit}</h3>
          <div className="grid grid-cols-3 gap-1 text-center">
            {windows.map((item) => <div key={item.size} className="rounded border p-2">
              <div className="text-xs text-muted-foreground">Up to {item.size}</div>
              <div className="text-sm font-semibold">{item.hitRate === null ? '—' : `${item.hitRate.toFixed(1)}%`}</div>
              <div className="text-[10px] text-muted-foreground">{item.count} records · {item.scored} priced</div>
              <div className={item.net > 0 ? 'text-xs text-emerald-600' : 'text-xs text-muted-foreground'}>Net {item.net >= 0 ? '+' : ''}{item.net.toFixed(2)} USD</div>
            </div>)}
          </div>
        </section>
        <div className="rounded-md border p-2 text-xs space-y-1">
          <div className="flex justify-between"><span className="text-muted-foreground">Proposal break-even probability</span><strong>{breakEven === null ? 'Unavailable' : `${(breakEven * 100).toFixed(1)}%`}</strong></div>
          <div className="flex justify-between"><span className="text-muted-foreground">Estimated net per contract</span><strong>{expectedNet === null ? 'Awaiting proposal' : `${expectedNet >= 0 ? '+' : ''}${expectedNet.toFixed(2)} USD`}</strong></div>
          <div className="text-[10px] text-muted-foreground">Uses current proposal ask price and payout. Historical results are grouped by contract type and barrier and use the proposal snapshot captured with each forecast.</div>
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Experimental statistical research only, not a validated predictive model. Forecasts are scored against the next received tick; reconnects can skip market ticks. Results are stored in this browser. This panel never places trades. A positive research signal does not guarantee a winning trade.
        </p>
      </CardContent>
    </Card>
  );
}
