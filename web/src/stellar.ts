// Read-only access to Stellar testnet: Horizon REST + Soroban RPC `simulateTransaction`.
// Nothing here signs or submits a transaction; no key material exists in the browser.
import {
  Account,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk/base';
import deploymentJson from '../../deployments/testnet.json';
import multisigComparisonJson from '../../deployments/multisig-comparison.json';
import fractionalJson from '../../deployments/fractional-correction.json';
import paymentJson from '../../deployments/payment-case.json';
import proofJson from '../../deployments/testnet-proof.json';
import type { FractionalCorrectionProof } from '../../scripts/lib/fractional-core';
import type { MultisigComparisonProof } from '../../scripts/lib/multisig-core';
import type { PaymentCaseProof } from '../../scripts/lib/payment-case-core';
import {
  extractContractErrorCode,
  type HorizonAccountLike,
  type TestnetDeployment,
  type TestnetProof,
} from '../../scripts/lib/verify-core';

/** Kofi's case in the comic: one payment sent twice, recovered once. */
export const payment = paymentJson as PaymentCaseProof;
/** A separate case with 60 of its 100 already recovered. */
export const partialCase = fractionalJson as FractionalCorrectionProof;
/** The earlier BONUSD run, kept for its boundary refusals. */
export const deployment = deploymentJson as TestnetDeployment;
export const proof = proofJson as TestnetProof;
export const multisigComparison = multisigComparisonJson as MultisigComparisonProof;

const REQUEST_TIMEOUT_MS = 15_000;

/** Raised when Horizon or the RPC cannot be reached or answers with a transport error. */
export class NetworkError extends Error {}

export const CONTRACT_ERRORS: Record<number, string> = {
  1: 'AlreadyInitialized',
  2: 'NotInitialized',
  3: 'InvalidConfig',
  4: 'InvalidAmount',
  5: 'InvalidExpiry',
  6: 'CaseAlreadyExists',
  7: 'CaseNotFound',
  8: 'CaseExpired',
  9: 'ExceedsMaxCaseCap',
  10: 'ExceedsWindowCap',
  11: 'ExceedsCaseCap',
};

async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new NetworkError(`${new URL(url).host} unreachable (${reason})`);
  }
  if (!response.ok) {
    throw new NetworkError(`${new URL(url).host} answered HTTP ${response.status}`);
  }
  return response.json();
}

export function horizonAccount(accountId: string): Promise<HorizonAccountLike> {
  return fetchJson(`${payment.horizonUrl}/accounts/${accountId}`) as Promise<HorizonAccountLike>;
}

export interface HorizonTx {
  hash: string;
  successful: boolean;
  ledger: number;
  created_at: string;
  signatures?: string[];
}

export function horizonTransaction(hash: string): Promise<HorizonTx> {
  return fetchJson(`${payment.horizonUrl}/transactions/${hash}`) as Promise<HorizonTx>;
}

interface RawSimulation {
  latestLedger: number;
  error?: string;
  results?: { xdr: string }[];
}

export type Simulation =
  | { ok: true; latestLedger: number; latencyMs: number; retval: xdr.ScVal }
  | {
      ok: false;
      latestLedger: number;
      latencyMs: number;
      error: string;
      code: number | null;
    };

async function simulate(sourcePublicKey: string, operation: xdr.Operation): Promise<Simulation> {
  // Sequence "0" is fine: simulation never checks or consumes the source sequence number.
  const tx = new TransactionBuilder(new Account(sourcePublicKey, '0'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(30)
    .build();

  const started = performance.now();
  const body = (await fetchJson(payment.rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'simulateTransaction',
      params: { transaction: tx.toXDR() },
    }),
  })) as { result?: RawSimulation; error?: { message?: string } };
  const latencyMs = Math.round(performance.now() - started);

  if (!body.result) {
    throw new NetworkError(`RPC error: ${body.error?.message ?? 'empty response'}`);
  }
  const { latestLedger, error, results } = body.result;
  if (error) {
    return { ok: false, latestLedger, latencyMs, error, code: extractContractErrorCode(error) };
  }
  const first = results?.[0];
  if (!first) {
    throw new NetworkError('RPC simulation returned no result');
  }
  return { ok: true, latestLedger, latencyMs, retval: xdr.ScVal.fromXDR(first.xdr, 'base64') };
}

type CaseRecord = Pick<PaymentCaseProof, 'clawcapContractId' | 'caseIdHex' | 'executorAPublicKey'>;
const caseIdScVal = (caseIdHex: string): xdr.ScVal => xdr.ScVal.scvBytes(hexToBytes(caseIdHex));

export async function readSacAdmin(): Promise<{ admin: string; sim: Simulation }> {
  const sim = await simulate(payment.holderPublicKey, new Contract(payment.sacContractId).call('admin'));
  if (!sim.ok) {
    throw new Error(`sac.admin() simulation failed: ${sim.error}`);
  }
  return { admin: String(scValToNative(sim.retval)), sim };
}

export interface LiveCase {
  cap: bigint;
  used: bigint;
  openedLedger: number;
  expiryLedger: number;
  latestLedger: number;
}

export async function readCase(): Promise<LiveCase> {
  const call = new Contract(payment.clawcapContractId).call('get_case', caseIdScVal(payment.caseIdHex));
  const sim = await simulate(payment.holderPublicKey, call);
  if (!sim.ok) {
    const name = sim.code === null ? sim.error : `#${sim.code} ${CONTRACT_ERRORS[sim.code] ?? ''}`;
    throw new Error(`get_case failed: ${name}`);
  }
  const raw = scValToNative(sim.retval) as Record<string, unknown>;
  return {
    cap: BigInt(raw.cap as bigint),
    used: BigInt(raw.used as bigint),
    openedLedger: Number(raw.opened_ledger),
    expiryLedger: Number(raw.expiry_ledger),
    latestLedger: sim.latestLedger,
  };
}

/** Simulates `execute_clawback(case_id, amount)` as executor A. Never submitted. */
export function simulateClawback(amountStroops: bigint, record: CaseRecord = payment): Promise<Simulation> {
  return simulate(
    record.executorAPublicKey,
    new Contract(record.clawcapContractId).call(
      'execute_clawback',
      caseIdScVal(record.caseIdHex),
      nativeToScVal(amountStroops, { type: 'i128' }),
    ),
  );
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

const EXPERT = 'https://stellar.expert/explorer/testnet';
export const explorer = {
  account: (id: string) => `${EXPERT}/account/${id}`,
  contract: (id: string) => `${EXPERT}/contract/${id}`,
  tx: (hash: string) => `${EXPERT}/tx/${hash}`,
};
