// Records one mistaken payment end to end on a disposable testnet asset:
// payroll sends the same 100 twice, two teams report it, ClawCap lets it be recovered once.
// The case ID comes from the payment itself, so the contract refuses the second ticket (#6).
// Testnet only. Touches no existing deployment or account. Secret keys stay in memory only.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Address, nativeToScVal, Networks } from '@stellar/stellar-sdk';
import { createHorizonLookup } from '../examples/payment-reference/horizon-lookup.js';
import { PaymentCaseRegistry } from '../examples/payment-reference/payment-reference.js';
import { findPaymentCaseProblem, type PaymentCaseProof } from './lib/payment-case-core.js';
import {
  deployDisposable,
  HORIZON_URL,
  recordRefusedOperation,
  RPC_URL,
  simulateBudget,
  submitSorobanOperation,
} from './lib/testnet.js';
import {
  CASE_ALREADY_EXISTS_ERROR_CODE,
  decimalToStroops,
  EXCEEDS_CASE_CAP_ERROR_CODE,
} from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(REPO_ROOT, 'deployments/payment-case.json');
const WASM_PATH = path.join(REPO_ROOT, 'target/wasm32v1-none/release/clawcap.wasm');

const ASSET_CODE = 'PAYUSD';
const PAYMENTS = ['300', '100', '100'] as const;
const PAID_STROOPS = 5_000_000_000n;
const DUPLICATE_STROOPS = 1_000_000_000n;
const LIMITS = { maxCaseCap: DUPLICATE_STROOPS, maxWindowCap: 2_000_000_000n, windowLedgers: 17_280 };

async function main(): Promise<void> {
  const wasm = await fs.readFile(WASM_PATH).catch(() => {
    throw new Error('Missing the contract Wasm. Build it first with: stellar contract build');
  });
  const d = await deployDisposable({ wasm, assetCode: ASSET_CODE, payments: PAYMENTS, ...LIMITS });
  const duplicatePayment = { txHash: d.paymentHashes.at(-1)!, operationIndex: 0 };

  // Each team runs its own client, with no shared database.
  const report = async (ticket: string): Promise<string> => {
    const client = new PaymentCaseRegistry(createHorizonLookup(HORIZON_URL));
    const result = await client.registerCase({
      externalCaseId: ticket,
      reference: { networkPassphrase: Networks.TESTNET, ...duplicatePayment },
      assetCode: ASSET_CODE,
      assetIssuer: d.issuerPublicKey,
      target: d.holder.publicKey(),
      capStroops: DUPLICATE_STROOPS,
    });
    if (result.status !== 'accepted') throw new Error(`${ticket}: ${result.status}`);
    return result.caseIdHex;
  };
  const caseIdHex = await report('payroll-42');
  if ((await report('support-73')) !== caseIdHex) throw new Error('Both tickets must derive one case ID');

  const caseId = Buffer.from(caseIdHex, 'hex');
  // About 100 days, so the case outlives the judging period.
  const expiryLedger = (await d.rpcServer.getLatestLedger()).sequence + 1_730_000;
  const open = d.clawcap.call(
    'open_case',
    nativeToScVal(caseId, { type: 'bytes' }),
    new Address(d.holder.publicKey()).toScVal(),
    nativeToScVal(DUPLICATE_STROOPS, { type: 'i128' }),
    nativeToScVal(expiryLedger, { type: 'u32' }),
  );
  const clawback = (amount: bigint) =>
    d.clawcap.call(
      'execute_clawback',
      nativeToScVal(caseId, { type: 'bytes' }),
      nativeToScVal(amount, { type: 'i128' }),
    );
  const recover = clawback(DUPLICATE_STROOPS);

  const openBudget = await simulateBudget(d.rpcServer, d.opener, open);
  const opened = await submitSorobanOperation(d.rpcServer, d.opener, open);
  const recoverBudget = await simulateBudget(d.rpcServer, d.executorA, recover);
  const wholeBalance = await recordRefusedOperation(
    d.rpcServer,
    d.executorA,
    clawback(PAID_STROOPS),
    recoverBudget,
    EXCEEDS_CASE_CAP_ERROR_CODE,
    d.executorB,
  );
  const recovered = await submitSorobanOperation(d.rpcServer, d.executorA, recover, [d.executorB]);
  const secondRecovery = await recordRefusedOperation(
    d.rpcServer,
    d.executorA,
    recover,
    recoverBudget,
    EXCEEDS_CASE_CAP_ERROR_CODE,
    d.executorB,
  );
  const secondTicket = await recordRefusedOperation(
    d.rpcServer,
    d.opener,
    open,
    openBudget,
    CASE_ALREADY_EXISTS_ERROR_CODE,
  );

  const proof: PaymentCaseProof = {
    network: 'testnet',
    horizonUrl: HORIZON_URL,
    rpcUrl: RPC_URL,
    assetCode: ASSET_CODE,
    issuerPublicKey: d.issuerPublicKey,
    sacContractId: d.sacContractId,
    clawcapContractId: d.clawcapContractId,
    openerPublicKey: d.opener.publicKey(),
    executorAPublicKey: d.executorA.publicKey(),
    executorBPublicKey: d.executorB.publicKey(),
    holderPublicKey: d.holder.publicKey(),
    maxCaseCap: LIMITS.maxCaseCap.toString(),
    maxWindowCap: LIMITS.maxWindowCap.toString(),
    windowLedgers: LIMITS.windowLedgers,
    payments: PAYMENTS.map((amount, i) => ({
      txHash: d.paymentHashes[i]!,
      amountStroops: decimalToStroops(amount).toString(),
    })),
    duplicatePayment,
    caseIdHex,
    openCase: { txHash: opened.hash, expiryLedger },
    wholeBalance: {
      failedTxHash: wholeBalance.hash,
      amountStroops: PAID_STROOPS.toString(),
      errorCode: EXCEEDS_CASE_CAP_ERROR_CODE,
    },
    recovery: { txHash: recovered.hash, amountStroops: DUPLICATE_STROOPS.toString() },
    secondRecovery: {
      failedTxHash: secondRecovery.hash,
      amountStroops: DUPLICATE_STROOPS.toString(),
      errorCode: EXCEEDS_CASE_CAP_ERROR_CODE,
    },
    secondTicket: { failedTxHash: secondTicket.hash, errorCode: CASE_ALREADY_EXISTS_ERROR_CODE },
    balanceAfterStroops: (await d.readHolderBalance()).toString(),
    recordedAt: new Date().toISOString(),
  };
  const problem = findPaymentCaseProblem(proof, caseIdHex);
  if (problem) throw new Error(`Record invalid: ${problem}`);

  await fs.writeFile(OUTPUT, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  console.log(`[DONE] ${path.relative(REPO_ROOT, OUTPUT)} written. Verify with: pnpm verify`);
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});
