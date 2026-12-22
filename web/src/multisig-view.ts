// Pure helpers for presenting and verifying the real 2-of-2 multisig witness (MSIGUSD)
// beside ClawCap, keeping assets, recorded states, and simulations distinct.
import type { MultisigComparisonProof } from '../../scripts/lib/multisig-core';
import { getAssetBalanceStroops, type HorizonAccountLike } from '../../scripts/lib/verify-core';
import type { AttackKind, Outcome } from './story/scenes';

export interface HorizonTxLike {
  hash: string;
  successful: boolean;
  ledger: number;
  created_at: string;
  signatures?: string[];
}

export type MultisigTwoSigResult =
  | { ok: true; ledger: number; signatures: number; liveBalanceStroops: bigint }
  | { ok: false; reason: string };

export interface StoryWitnessFact {
  tone: 'good' | 'bad' | 'neutral';
  badge: string;
  detail: string;
  link?: { href: string; label: string };
}

const EXPERT = 'https://stellar.expert/explorer/testnet';
const txUrl = (hash: string): string => `${EXPERT}/tx/${hash}`;
const accountUrl = (id: string): string => `${EXPERT}/account/${id}`;
const short = (value: string): string => `${value.slice(0, 6)}…${value.slice(-4)}`;

export function evaluateMultisigTwoSigState(
  witness: MultisigComparisonProof,
  tx: HorizonTxLike,
  holder: HorizonAccountLike,
): MultisigTwoSigResult {
  if (!tx.successful) {
    return { ok: false, reason: `Transaction ${tx.hash} was not successful` };
  }
  const signatures = tx.signatures?.length ?? 0;
  if (signatures < 2) {
    return { ok: false, reason: `Expected at least 2 signatures, got ${signatures}` };
  }
  const liveBalanceStroops = getAssetBalanceStroops(holder, witness.assetCode, witness.issuerPublicKey);
  const expected = BigInt(witness.twoSignatures.balanceAfterStroops);
  if (liveBalanceStroops !== expected) {
    return {
      ok: false,
      reason: `Expected live balance ${expected} stroops, got ${String(liveBalanceStroops)}`,
    };
  }
  return { ok: true, ledger: tx.ledger, signatures, liveBalanceStroops };
}

export function buildSceneTwoWitnessFacts(witness: MultisigComparisonProof): StoryWitnessFact[] {
  return [
    {
      tone: 'neutral',
      badge: `Pre-ledger · ${witness.assetCode}`,
      detail: `1 signature refused (${witness.oneSignature.result}); no tx hash—issuer 2/2 thresholds are the proof.`,
      link: { href: accountUrl(witness.issuerPublicKey), label: `2/2 issuer ${short(witness.issuerPublicKey)} ↗` },
    },
    {
      tone: 'bad',
      badge: `Recorded 2/2 tx · ${witness.assetCode}`,
      detail: `2 signatures took 101 (500 → 399 ${witness.assetCode}) on a separate witness asset.`,
      link: { href: txUrl(witness.twoSignatures.txHash), label: `tx ${short(witness.twoSignatures.txHash)} ↗` },
    },
  ];
}

/** Green only when testnet actually refused; an unreachable or unclear simulation stays neutral. */
function simulationTone(outcome: Outcome): StoryWitnessFact['tone'] {
  return outcome === 'blocked' ? 'good' : outcome === 'allowed' ? 'bad' : 'neutral';
}

export function buildRepeatAttackWitness(ctx: {
  outcome: Outcome;
  assetCode: string;
  simSummary: string;
  refusedTxHash: string;
}): StoryWitnessFact[] {
  const tone = simulationTone(ctx.outcome);
  return [
    {
      tone,
      badge: 'Live simulation',
      detail: `Read-only RPC on the spent case (400 ${ctx.assetCode} left, nothing signed): ${ctx.simSummary}.`,
    },
    {
      tone: 'neutral',
      badge: 'Recorded receipt',
      detail: `Both officers also signed this second 100 ${ctx.assetCode} for real. The ledger records the refusal; Kofi kept 400.`,
      link: { href: txUrl(ctx.refusedTxHash), label: `Refused tx ${short(ctx.refusedTxHash)} ↗` },
    },
  ];
}

export function buildStoryWitnessFacts(
  kind: AttackKind,
  witness: MultisigComparisonProof,
  ctx: { outcome: Outcome; assetCode: string; failedTxHash: string; simSummary: string },
): StoryWitnessFact[] {
  const phase = kind === 'replay' ? 'post-recovery' : 'pre-recovery';
  const amountLabel = kind === 'drain' ? '500' : kind === 'typo' ? '101' : '+1';
  const rows: StoryWitnessFact[] = [
    {
      tone: simulationTone(ctx.outcome),
      badge: 'Live simulation',
      detail: `Read-only RPC against post-recovery ${ctx.assetCode} (nothing signed): ${ctx.simSummary}.`,
    },
    {
      tone: 'good',
      badge: 'Recorded on-chain',
      detail: `Signed ${amountLabel} ${ctx.assetCode} refusal (${phase} state) failed on testnet.`,
      link: { href: txUrl(ctx.failedTxHash), label: `tx ${short(ctx.failedTxHash)} ↗` },
    },
  ];
  if (kind === 'typo') {
    rows.push({
      tone: 'bad',
      badge: '2-of-2 witness',
      detail: `Separate ${witness.assetCode} 2-of-2 multisig: 1 sig ${witness.oneSignature.result}, 2 sigs took 101 (500 → 399).`,
      link: { href: txUrl(witness.twoSignatures.txHash), label: `MSIGUSD tx ${short(witness.twoSignatures.txHash)} ↗` },
    });
  }
  return rows;
}
