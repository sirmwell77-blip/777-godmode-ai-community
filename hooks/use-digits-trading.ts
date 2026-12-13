'use client';

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  useProposal,
  useBuy,
} from '@deriv/core';
import type {
  ActiveSymbol,
  Tick,
  ProposalInfo,
  ProposalParams,
  DurationLimits,
  BuyResult,
} from '@deriv/core';
import { useBaseTrading } from '@/hooks/use-base-trading';
import { useDemoAutoExecution, type AutoTradeCandidate } from '@/hooks/use-demo-auto-execution';
import type { UseBaseTradingParams } from '@/hooks/use-base-trading';
import { computeDigitStats, getLastDigit } from '../lib/digit-stats';
import type { ContractMode, TradeType, DigitStats, OpenPosition, ClosedPosition } from '../lib/types';

const CONTRACT_TYPES = ['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER', 'DIGITEVEN', 'DIGITODD'];

interface UseDigitsTradingReturn {
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  symbols: ActiveSymbol[];
  activeSymbol: ActiveSymbol | null;
  selectSymbol: (symbol: string) => void;
  currentTick: Tick | null;
  lastDigit: number | null;
  digitStats: DigitStats;
  prices: number[];
  tradeType: TradeType;
  setTradeType: (type: TradeType) => void;
  contractMode: ContractMode;
  setContractMode: (mode: ContractMode) => void;
  selectedDigit: number;
  setSelectedDigit: (digit: number) => void;
  contractsAvailable: boolean;
  pipSize: number;
  stake: string;
  setStake: (value: string) => void;
  duration: number;
  setDuration: (value: number) => void;
  durationLimits: DurationLimits;
  defaultStake: number;
  proposal: ProposalInfo | null;
  isProposalLoading: boolean;
  buyContract: () => Promise<void>;
  runCount: number;
  setRunCount: (count: number) => void;
  runStatus: string;
  isRunActive: boolean;
  startValidatedRun: () => Promise<void>;
  stopValidatedRun: () => void;
  isBuying: boolean;
  buyResult: BuyResult | null;
  buyError: string | null;
  clearBuyResult: () => void;
  openPositions: OpenPosition[];
  closedPositions: ClosedPosition[];
  sellContract: (contractId: number, bidPrice: string) => Promise<void>;
  sellingId: number | null;
  sellError: string | null;
  clearSellError: () => void;
  executeDemoCandidate: (candidate: AutoTradeCandidate, stake: string, duration: number, currency: string) => Promise<{ contractId: number; buyPrice: number; payout: number; symbol: string; contract: string }>;
  armDemoAutoExecution: () => void;
  stopDemoAutoExecution: () => void;
}

export type UseDigitsTradingParams = Pick<UseBaseTradingParams, 'ws' | 'isConnected' | 'isExhausted' | 'isAuthenticated' | 'onAuthWSFailed'> & { accountType?: 'demo' | 'real' };

export function useDigitsTrading({ ws, isConnected, isExhausted, isAuthenticated, onAuthWSFailed, accountType }: UseDigitsTradingParams): UseDigitsTradingReturn {
  const {
    ws: tradingWs,
    isConnected: tradingIsConnected,
    isLoading,
    error,
    symbols,
    activeSymbol,
    selectSymbol,
    currentTick,
    prices,
    pipSize,
    contractsAvailable,
    durationLimits,
    defaultStake,
    openPositions,
    closedPositions,
    refreshClosedPositions,
    sellContract,
    sellingId,
    sellError,
    clearSellError,
  } = useBaseTrading({ ws, isConnected, isExhausted, isAuthenticated, onAuthWSFailed, contractTypes: CONTRACT_TYPES });

  // Digits-specific trade state
  const [tradeType, setTradeTypeRaw] = useState<TradeType>('matches-differs');
  const [contractMode, setContractMode] = useState<ContractMode>('DIGITMATCH');
  const [selectedDigit, setSelectedDigit] = useState<number>(5);
  const [stake, setStake] = useState<string>('10');
  const [duration, setDuration] = useState<number>(5);

  // Reset contract mode to the first option of the selected trade type
  const setTradeType = useCallback((type: TradeType) => {
    setTradeTypeRaw(type);
    switch (type) {
      case 'matches-differs':
        setContractMode('DIGITMATCH');
        break;
      case 'over-under':
        setContractMode('DIGITOVER');
        break;
      case 'even-odd':
        setContractMode('DIGITEVEN');
        break;
    }
  }, []);

  const digitStats: DigitStats = useMemo(
    () => computeDigitStats(prices, pipSize),
    [prices, pipSize]
  );

  const lastDigit = useMemo(() => {
    if (currentTick) {
      return getLastDigit(currentTick.quote, pipSize);
    }
    if (prices.length > 0) {
      return getLastDigit(prices[prices.length - 1], pipSize);
    }
    return null;
  }, [currentTick, prices, pipSize]);

  const { execute: executeDemoCandidate, arm: armDemoAutoExecution, stop: stopDemoAutoExecution } = useDemoAutoExecution(ws, tradingIsConnected, isAuthenticated, accountType, openPositions.length);

  const {
    buyContract: buyWithProposal,
    isBuying,
    buyResult,
    buyError,
    clearBuyResult,
  } = useBuy(tradingWs, tradingIsConnected);

  // Null out params while a buy is in-flight — forces useProposal to unsubscribe
  // the consumed proposal ID. When isBuying flips back to false, the memo returns
  // real params and useProposal re-subscribes to get a fresh proposal.
  const proposalParams: ProposalParams | null = useMemo(() => {
    if (isBuying || !activeSymbol) return null;
    const stakeNum = parseFloat(stake);
    if (!stakeNum || stakeNum <= 0) return null;

    const needsBarrier = contractMode !== 'DIGITEVEN' && contractMode !== 'DIGITODD';

    return {
      contractType: contractMode,
      symbol: activeSymbol.underlying_symbol,
      amount: stakeNum,
      duration,
      durationUnit: 't',
      basis: 'stake' as const,
      currency: 'USD',
      ...(needsBarrier ? { barrier: selectedDigit } : {}),
    };
  }, [activeSymbol, contractMode, stake, duration, selectedDigit, isBuying]);

  const { proposal } = useProposal(tradingWs, tradingIsConnected, proposalParams);

  const proposalRef = useRef<ProposalInfo | null>(null);
  const buyResultRef = useRef<BuyResult | null>(null);
  const stopRunRef = useRef(false);
  const [runCount, setRunCount] = useState(1);
  const [runStatus, setRunStatus] = useState('Idle');
  const [isRunActive, setIsRunActive] = useState(false);
  useEffect(() => { proposalRef.current = proposal; }, [proposal]);
  useEffect(() => { buyResultRef.current = buyResult; }, [buyResult]);

  const readEligibleReport = useCallback(() => {
    try {
      const report = JSON.parse(localStorage.getItem('777-godmode-entry-report-v1') || 'null');
      return !!report && report.eligible === true &&
        report.symbol === activeSymbol?.underlying_symbol &&
        report.contractMode === contractMode &&
        report.barrier === selectedDigit &&
        report.duration === duration && duration === 1 &&
        Date.now() - Number(report.checkedAt || 0) < 15000;
    } catch { return false; }
  }, [activeSymbol, contractMode, selectedDigit, duration]);

  const stopValidatedRun = useCallback(() => {
    stopRunRef.current = true;
    setRunStatus('Stop requested — waiting for any open contract to settle');
  }, []);

  const startValidatedRun = useCallback(async () => {
    if (isRunActive || !ws || !tradingIsConnected || !isAuthenticated || accountType !== 'demo') {
      setRunStatus('Blocked: connect an authenticated Deriv DEMO account first.');
      return;
    }
    if (duration !== 1 || !readEligibleReport()) {
      setRunStatus('NO ENTRY — prediction report does not currently qualify this exact 1-tick contract.');
      return;
    }
    const baseStake = Number(stake);
    if (!Number.isFinite(baseStake) || baseStake <= 0) {
      setRunStatus('Blocked: enter a valid base stake.');
      return;
    }
    stopRunRef.current = false;
    setIsRunActive(true);
    setRunStatus('Starting validated demo run…');
    let recoveryStep = 0;
    let net = 0;
    const multiplier = 1.5;
    const maxRecoverySteps = 2;
    const stakeCap = baseStake * 5;
    const maxLoss = 10;
    const maxProfit = 10;
    try {
      for (let index = 0; index < Math.min(20, Math.max(1, runCount)); index++) {
        if (stopRunRef.current) break;
        if (!readEligibleReport()) {
          setRunStatus('PAUSED — prediction report rejected or stale. No next entry.');
          break;
        }
        const nextStake = Math.min(baseStake * Math.pow(multiplier, recoveryStep), stakeCap);
        setStake(nextStake.toFixed(2));
        setRunStatus(`Run ${index + 1}/${runCount} · waiting for fresh proposal · stake ${nextStake.toFixed(2)}`);
        let freshProposal: ProposalInfo | null = null;
        for (let wait = 0; wait < 100; wait++) {
          if (stopRunRef.current) break;
          const candidate = proposalRef.current;
          if (candidate && Math.abs(Number(candidate.askPrice) - nextStake) < 0.02) { freshProposal = candidate; break; }
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (stopRunRef.current) break;
        if (!freshProposal || !readEligibleReport()) {
          setRunStatus('STOPPED — fresh proposal or matching prediction report unavailable.');
          break;
        }
        buyResultRef.current = null;
        clearBuyResult();
        await buyWithProposal(freshProposal);
        let bought: BuyResult | null = null;
        for (let wait = 0; wait < 50; wait++) {
          if (buyResultRef.current) { bought = buyResultRef.current; break; }
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        const contractId = Number((bought as any)?.contractId ?? (bought as any)?.contract_id);
        if (!Number.isFinite(contractId) || contractId <= 0) {
          setRunStatus('STOPPED — purchase was not confirmed; no recovery attempted.');
          break;
        }
        setRunStatus(`Run ${index + 1}/${runCount} · contract #${contractId} open — waiting for confirmed settlement`);
        const settlement = await new Promise<{ profit: number; closed: boolean }>((resolve, reject) => {
          let done = false;
          const finish = (value: { profit: number; closed: boolean }) => {
            if (done) return;
            done = true; clearTimeout(timer); unsubscribe(); resolve(value);
          };
          const unsubscribe = ws.onMessage((message: any) => {
            if (message.msg_type !== 'proposal_open_contract') return;
            const contract = message.proposal_open_contract;
            if (Number(contract?.contract_id) !== contractId) return;
            if (contract.is_expired || contract.is_sold || (contract.status && contract.status !== 'open')) {
              finish({ profit: Number(contract.profit ?? (Number(contract.sell_price) - Number(contract.buy_price))), closed: true });
            }
          });
          const timer = setTimeout(() => {
            if (!done) { done = true; unsubscribe(); reject(new Error('Settlement not confirmed within 3 minutes. Run halted safely.')); }
          }, 180000);
          ws.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 }).catch(reject);
        });
        if (!settlement.closed) break;
        net += settlement.profit;
        if (settlement.profit >= 0) recoveryStep = 0;
        else recoveryStep += 1;
        setRunStatus(`Run ${index + 1}/${runCount} settled · ${settlement.profit >= 0 ? 'WIN' : 'LOSS'} ${settlement.profit.toFixed(2)} · session ${net.toFixed(2)}`);
        if (net <= -maxLoss || net >= maxProfit) {
          setRunStatus(`SESSION LIMIT HIT · net ${net.toFixed(2)}. Run stopped.`);
          break;
        }
        if (recoveryStep > maxRecoverySteps || (recoveryStep > 0 && nextStake >= stakeCap)) {
          setRunStatus('RECOVERY LIMIT HIT — run stopped; no further stake increase.');
          break;
        }
        if (index + 1 < Math.min(20, Math.max(1, runCount))) {
          await refreshClosedPositions();
          await new Promise(resolve => setTimeout(resolve, 700));
        }
      }
      if (stopRunRef.current) setRunStatus('Stopped by user. Any submitted contract was allowed to settle.');
      else if (!stopRunRef.current && runStatus.startsWith('Starting')) setRunStatus('Run sequence finished.');
    } catch (error) {
      setRunStatus(`RUN HALTED: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setIsRunActive(false);
      setStake(baseStake.toFixed(2));
    }
  }, [isRunActive, ws, tradingIsConnected, isAuthenticated, accountType, duration, readEligibleReport, stake, runCount, setStake, buyWithProposal, clearBuyResult, refreshClosedPositions, runStatus]);

  const buyContract = useCallback(async () => {
    if (proposal) {
      await buyWithProposal(proposal);
    }
  }, [proposal, buyWithProposal]);

  return {
    isConnected,
    isLoading,
    error,
    symbols,
    activeSymbol,
    selectSymbol,
    currentTick,
    lastDigit,
    digitStats,
    prices,
    tradeType,
    setTradeType,
    contractMode,
    setContractMode,
    selectedDigit,
    setSelectedDigit,
    contractsAvailable,
    pipSize,
    stake,
    setStake,
    duration,
    setDuration,
    durationLimits,
    defaultStake,
    proposal,
    isProposalLoading: isConnected && proposalParams !== null && proposal === null,
    buyContract,
    runCount,
    setRunCount: (count: number) => setRunCount(Math.min(20, Math.max(1, Math.floor(count) || 1))),
    runStatus,
    isRunActive,
    startValidatedRun,
    stopValidatedRun,
    isBuying,
    buyResult,
    buyError,
    clearBuyResult,
    openPositions,
    closedPositions,
    sellContract,
    sellingId,
    sellError,
    clearSellError,
    executeDemoCandidate,
    armDemoAutoExecution,
    stopDemoAutoExecution,
  };
}
