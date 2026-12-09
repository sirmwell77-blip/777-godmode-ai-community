'use client';

import { useCallback, useRef } from 'react';
import type { DerivWS } from '@deriv/core';

export interface AutoTradeCandidate {
  symbol: string;
  contract: string;
  barrier: string;
  p: number;
  ev?: number;
  lower: number;
  breakEven?: number;
}

export function useDemoAutoExecution(
  ws: DerivWS | null,
  isConnected: boolean,
  isAuthenticated: boolean,
  accountType: 'demo' | 'real' | undefined,
  openPositionCount: number
) {
  const inFlight = useRef(false);
  const lastBuyAt = useRef(0);
  const stopped = useRef(true);
  const arm = useCallback(() => { stopped.current = false; }, []);
  const stop = useCallback(() => { stopped.current = true; }, []);
  const execute = useCallback(async (
    candidate: AutoTradeCandidate,
    stakeValue: string,
    durationValue: number,
    currency: string
  ) => {
    if (stopped.current) throw new Error('Auto-trading is stopped. Press START DEMO AUTO-TRADE to arm it.');
    if (!ws || !isConnected || !isAuthenticated) throw new Error('Connect and authenticate a Deriv account first.');
    if (accountType !== 'demo') throw new Error('Automatic execution is demo-account only. Switch to a demo account.');
    if (openPositionCount > 0) throw new Error('One-position limit: waiting for the current contract to settle.');
    if (inFlight.current) throw new Error('An order request is already in progress.');
    if (Date.now() - lastBuyAt.current < 15000) throw new Error('Safety cooldown active. Waiting before the next order.');
    if (!(candidate.ev !== undefined && candidate.ev > 0 && candidate.breakEven !== undefined && candidate.lower > candidate.breakEven)) {
      throw new Error('Candidate no longer passes the scanner confidence and payout checks.');
    }

    const amount = Number(stakeValue);
    const duration = Math.max(1, Math.floor(Number(durationValue)));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10) {
      throw new Error('Demo auto stake must be greater than 0 and no more than 10 account-currency units.');
    }
    if (!Number.isFinite(duration) || duration < 1) throw new Error('Invalid contract duration.');

    inFlight.current = true;
    try {
      const proposalResponse = await ws.send<Record<string, any>>({
        proposal: 1,
        amount,
        basis: 'stake',
        contract_type: candidate.contract,
        currency,
        duration,
        duration_unit: 't',
        underlying_symbol: candidate.symbol,
        ...(candidate.barrier !== '—' ? { barrier: candidate.barrier } : {}),
      });
      if (stopped.current) throw new Error('STOP pressed before the purchase request. No order was sent.');
      const proposal = proposalResponse.proposal;
      const ask = Number(proposal?.ask_price);
      const payout = Number(proposal?.payout);
      const freshBreakEven = ask / payout;
      const freshEv = candidate.p * payout - ask;
      if (!proposal?.id || !(ask > 0) || !(payout > 0) || !Number.isFinite(freshBreakEven) || candidate.lower <= freshBreakEven || freshEv <= 0) {
        throw new Error('Fresh authenticated quote failed the confidence or payout test. No order was placed.');
      }

      const buyResponse = await ws.send<Record<string, any>>({
        buy: proposal.id,
        price: String(ask),
      });
      if (!buyResponse.buy?.contract_id) throw new Error('Deriv did not confirm a contract purchase.');
      lastBuyAt.current = Date.now();
      return {
        contractId: Number(buyResponse.buy.contract_id),
        buyPrice: Number(buyResponse.buy.buy_price),
        payout: Number(buyResponse.buy.payout),
        symbol: candidate.symbol,
        contract: candidate.contract,
      };
    } finally {
      inFlight.current = false;
    }
  }, [ws, isConnected, isAuthenticated, accountType, openPositionCount]);
  return { execute, arm, stop };
}
