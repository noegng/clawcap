// Plain-multisig witness: a fresh, disposable testnet asset whose issuer is a true 2-of-2.
// Shows that one signature cannot claw back, but two signatures take 101 on a 100 dispute,
// which ClawCap refuses (Error(Contract, #11), deployments/testnet-proof.json).
// Testnet only. Creates new accounts; touches no existing account or deployment.
// Secret keys stay in memory and are never printed or written.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Asset,
  AuthClawbackEnabledFlag,
  AuthRevocableFlag,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  type xdr,
} from '@stellar/stellar-sdk';
import { checkMultisigComparisonProof, checkTwoOfTwoIssuer, type MultisigComparisonProof } from './lib/multisig-core.js';
import { getAssetBalanceStroops, type HorizonAccountLike, type TestnetProof } from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(REPO_ROOT, 'deployments/multisig-comparison.json');
const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const ASSET_CODE = 'MSIGUSD';
const CASE_CAP_STROOPS = 1_000_000_000n; // 100
const REQUESTED = '101';
const REQUESTED_STROOPS = 1_010_000_000n;
const INITIAL = '500';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fund(publicKey: string): Promise<void> {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
    if (res.ok) return;
    if (attempt === 4) throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status}`);
    await sleep(1500 * attempt);
  }
}

function resultCode(err: unknown): string {
  const code = (err as { response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } })
    ?.response?.data?.extras?.result_codes?.transaction;
  return code ?? (err instanceof Error ? err.message : String(err));
}

async function buildTx(horizon: Horizon.Server, source: string, ops: xdr.Operation[]) {
  const builder = new TransactionBuilder(await horizon.loadAccount(source), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  });
  for (const op of ops) builder.addOperation(op);
  return builder.setTimeout(60).build();
}

async function submit(horizon: Horizon.Server, source: string, ops: xdr.Operation[], signers: Keypair[]) {
  const tx = await buildTx(horizon, source, ops);
  for (const signer of signers) tx.sign(signer);
  return horizon.submitTransaction(tx);
}

async function main(): Promise<void> {
  const repeat = process.argv.includes('--repeat');
  const horizon = new Horizon.Server(HORIZON_URL);
  const clawcapProof = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, 'deployments/testnet-proof.json'), 'utf8'),
  ) as TestnetProof;

  const issuer = Keypair.random();
  const signerA = Keypair.random();
  const signerB = Keypair.random();
  const holder = Keypair.random();
  await Promise.all([issuer, signerA, signerB, holder].map((kp) => fund(kp.publicKey())));
  console.log(`[fund] issuer ${issuer.publicKey()}, holder ${holder.publicKey()}`);

  const asset = new Asset(ASSET_CODE, issuer.publicKey());
  const balance = async () =>
    getAssetBalanceStroops(
      (await horizon.loadAccount(holder.publicKey())) as unknown as HorizonAccountLike,
      ASSET_CODE,
      issuer.publicKey(),
    );

  await submit(horizon, issuer.publicKey(), [
    Operation.setOptions({ setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 1 | 2 | 4 | 8 }),
  ], [issuer]);
  await submit(horizon, holder.publicKey(), [Operation.changeTrust({ asset })], [holder]);
  await submit(horizon, issuer.publicKey(), [
    Operation.payment({ destination: holder.publicKey(), asset, amount: INITIAL }),
  ], [issuer]);
  const before = await balance();
  if (before !== 5_000_000_000n) throw new Error(`Expected 500 ${ASSET_CODE}, got ${before}`);

  // Turn the issuer into a 2-of-2: two signers of weight 1, every threshold at 2, master disabled.
  await submit(horizon, issuer.publicKey(), [
    Operation.setOptions({ signer: { ed25519PublicKey: signerA.publicKey(), weight: 1 } }),
    Operation.setOptions({ signer: { ed25519PublicKey: signerB.publicKey(), weight: 1 } }),
    Operation.setOptions({ masterWeight: 0, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
  ], [issuer]);
  const config = checkTwoOfTwoIssuer((await horizon.loadAccount(issuer.publicKey())) as unknown as HorizonAccountLike);
  if (!config.valid) throw new Error(`Issuer is not a 2-of-2: ${config.reason}`);
  console.log('[multisig] issuer is 2-of-2 (master 0, signers 1 + 1, thresholds 2)');

  if (repeat) {
    const receipts = [];
    for (const expected of [400, 300]) {
      const tx = await submit(horizon, issuer.publicKey(), [
        Operation.clawback({ asset, from: holder.publicKey(), amount: '100' }),
      ], [signerA, signerB]);
      if (await balance() !== BigInt(expected) * 10_000_000n) throw new Error('Unexpected balance');
      receipts.push({ hash: tx.hash, ledger: tx.ledger, balance: expected });
    }
    const record = { network: Networks.TESTNET, asset: ASSET_CODE, issuer: issuer.publicKey(), holder: holder.publicKey(), receipts };
    await fs.writeFile(path.join(REPO_ROOT, 'deployments/repeated-correction.json'), JSON.stringify(record, null, 2) + '\n');
    return;
  }

  const clawback101 = [Operation.clawback({ asset, from: holder.publicKey(), amount: REQUESTED })];

  let oneSignatureResult = 'success';
  try {
    await submit(horizon, issuer.publicKey(), clawback101, [signerA]);
  } catch (err) {
    oneSignatureResult = resultCode(err);
  }
  const afterOne = await balance();
  console.log(`[1 signature] clawback ${REQUESTED} -> ${oneSignatureResult}, balance ${afterOne}`);

  const accepted = await submit(horizon, issuer.publicKey(), clawback101, [signerA, signerB]);
  const record = await horizon.transactions().transaction(accepted.hash).call();
  const afterTwo = await balance();
  console.log(`[2 signatures] clawback ${REQUESTED} -> ${accepted.hash}, balance ${afterTwo}`);

  const proof: MultisigComparisonProof = {
    network: 'testnet',
    assetCode: ASSET_CODE,
    issuerPublicKey: issuer.publicKey(),
    signerPublicKeys: [signerA.publicKey(), signerB.publicKey()],
    holderPublicKey: holder.publicKey(),
    caseCapStroops: CASE_CAP_STROOPS.toString(),
    requestedStroops: REQUESTED_STROOPS.toString(),
    balanceBeforeStroops: before.toString(),
    oneSignature: { result: oneSignatureResult, balanceAfterStroops: String(afterOne) },
    twoSignatures: {
      txHash: accepted.hash,
      ledger: record.ledger_attr,
      signatureCount: record.signatures.length,
      balanceAfterStroops: String(afterTwo),
    },
    clawcapReference: { failedTxHash: clawcapProof.failedTransactions.typo, error: clawcapProof.reject101Error },
    recordedAt: new Date().toISOString(),
  };
  const check = checkMultisigComparisonProof(proof);
  if (!check.valid) throw new Error(`Comparison did not hold: ${check.reason}`);

  await fs.writeFile(OUTPUT, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  console.log(`\n[DONE] ${path.relative(REPO_ROOT, OUTPUT)} written. Verify with: pnpm verify:multisig`);
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});
