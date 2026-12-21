// Cumulative cap witness on a fresh, disposable Stellar testnet environment.
// Proves that on a case capped at 100, a first clawback of 60 succeeds (500 -> 440),
// and a second clawback of 60 fails with Error(Contract, #11) [ExceedsCaseCap] (60 + 60 = 120 > 100)
// without moving the holder balance (remains 440) or case usage (remains 60).
// Testnet only. Touches no existing deployment or account. Secret keys stay in memory only.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRevocableFlag,
  authorizeEntry,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  nativeToScVal,
  Networks,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  checkFractionalCorrectionProof,
  checkFractionalLiveCase,
  type FractionalCorrectionProof,
} from './lib/fractional-core.js';
import {
  assertNoSecretLeaks,
  checkBalanceTransition,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  getAssetBalanceStroops,
  hasContractErrorCode,
  type HorizonAccountLike,
} from './lib/verify-core.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(REPO_ROOT, 'deployments/fractional-correction.json');
const WASM_PATH = path.join(REPO_ROOT, 'target/wasm32v1-none/release/clawcap.wasm');

const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const RPC_URL = 'https://soroban-testnet.stellar.org';
const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;

const ASSET_CODE = 'FRACUSD';
const INITIAL_MINT_DISPLAY = '500';
const INITIAL_MINT_STROOPS = 5_000_000_000n;
const CASE_CAP_STROOPS = 1_000_000_000n; // 100 FRACUSD
const MAX_WINDOW_CAP_STROOPS = 2_000_000_000n; // 200 FRACUSD
const WINDOW_LEDGERS = 17_280;
const FIRST_CLAWBACK_STROOPS = 600_000_000n; // 60 FRACUSD
const SECOND_CLAWBACK_STROOPS = 600_000_000n; // 60 FRACUSD (60 + 60 = 120 > 100)
const REMAINING_CAP_STROOPS = 400_000_000n; // 40 FRACUSD (valid sibling call for footprint budget)

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function fundWithFriendbot(publicKey: string, label: string): Promise<void> {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
    if (res.ok) {
      console.log(`[fund] ${label} (${publicKey})`);
      return;
    }
    const body = await res.text();
    if (attempt === 4) {
      throw new Error(`Friendbot failed for ${label} (${publicKey}): HTTP ${res.status} ${body}`);
    }
    await sleep(1500 * attempt);
  }
}

async function submitClassicTx(
  horizon: Horizon.Server,
  sourceKeypair: Keypair,
  operations: xdr.Operation[],
): Promise<Horizon.HorizonApi.SubmitTransactionResponse> {
  const account = await horizon.loadAccount(sourceKeypair.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  for (const op of operations) {
    builder.addOperation(op);
  }
  const tx = builder.setTimeout(60).build();
  tx.sign(sourceKeypair);
  return horizon.submitTransaction(tx);
}

async function pollSorobanTx(
  rpcServer: rpc.Server,
  hash: string,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const res = await rpcServer.getTransaction(hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return res;
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Soroban transaction ${hash} failed on-chain`);
    }
    await sleep(1500);
  }
  throw new Error(`Timed out waiting for Soroban transaction ${hash}`);
}

async function simulateSorobanOperation(
  rpcServer: rpc.Server,
  sourcePublicKey: string,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionResponse> {
  const sourceAccount = await rpcServer.getAccount(sourcePublicKey);
  const rawTx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  return rpcServer.simulateTransaction(rawTx);
}

async function submitSorobanOperation(
  rpcServer: rpc.Server,
  sourceKeypair: Keypair,
  operation: xdr.Operation,
  extraSigners: Keypair[] = [],
): Promise<{ hash: string; result: rpc.Api.GetSuccessfulTransactionResponse }> {
  const sourceAccount = await rpcServer.getAccount(sourceKeypair.publicKey());
  const rawTx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(rawTx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Soroban simulation failed: ${'error' in sim ? sim.error : JSON.stringify(sim)}`);
  }

  let preparedSim: rpc.Api.SimulateTransactionSuccessResponse = sim;

  if (extraSigners.length > 0 && sim.result?.auth && sim.result.auth.length > 0) {
    const signerMap = new Map(extraSigners.map((kp) => [kp.publicKey(), kp]));
    const latestLedger = (await rpcServer.getLatestLedger()).sequence;
    const validUntilLedger = latestLedger + 100;

    const signedAuth = await Promise.all(
      sim.result.auth.map(async (entry) => {
        const creds = entry.credentials;
        if (
          creds.type === 'sorobanCredentialsAddress' ||
          creds.type === 'sorobanCredentialsAddressV2'
        ) {
          const addrStr = Address.fromScAddress(creds.value.address).toString();
          const signer = signerMap.get(addrStr);
          if (signer) {
            return authorizeEntry(entry, signer, validUntilLedger, NETWORK_PASSPHRASE);
          }
        }
        return entry;
      }),
    );

    preparedSim = {
      ...sim,
      result: {
        ...sim.result,
        auth: signedAuth,
      },
    };
  }

  const assembled = rpc.assembleTransaction(rawTx, preparedSim).build();
  assembled.sign(sourceKeypair);

  const sent = await rpcServer.sendTransaction(assembled);
  if (sent.status === 'ERROR') {
    throw new Error(`sendTransaction rejected: ${JSON.stringify(sent.errorResult ?? sent)}`);
  }

  const confirmed = await pollSorobanTx(rpcServer, sent.hash);
  return { hash: sent.hash, result: confirmed };
}

/**
 * Records a genuinely signed failed Soroban transaction on testnet:
 * estimates resource footprint on a valid sibling call (remaining cap 40),
 * swaps in the over-cap call (60), signs executorB's auth entry, and submits.
 */
async function recordFailedSecondClawback(
  rpcServer: rpc.Server,
  clawcap: Contract,
  caseIdBytes: Buffer,
  executorA: Keypair,
  executorB: Keypair,
): Promise<{ hash: string; ledger: number }> {
  const validSiblingOp = clawcap.call(
    'execute_clawback',
    nativeToScVal(caseIdBytes, { type: 'bytes' }),
    nativeToScVal(REMAINING_CAP_STROOPS, { type: 'i128' }),
  );
  const budget = await simulateSorobanOperation(rpcServer, executorA.publicKey(), validSiblingOp);
  if (!rpc.Api.isSimulationSuccess(budget) || !budget.result) {
    throw new Error('Failed to estimate footprint from valid sibling call (40 FRACUSD)');
  }

  const rejectedOp = clawcap.call(
    'execute_clawback',
    nativeToScVal(caseIdBytes, { type: 'bytes' }),
    nativeToScVal(SECOND_CLAWBACK_STROOPS, { type: 'i128' }),
  );
  if (rejectedOp.body.type !== 'invokeHostFunction') {
    throw new Error('Expected invokeHostFunction operation');
  }
  const fn = rejectedOp.body.invokeHostFunctionOp.hostFunction;
  if (fn.type !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Expected invokeContract host function');
  }

  const expiry = budget.latestLedger + 100;
  const auth = await Promise.all(
    budget.result.auth.map(async (entry) => {
      const updated = new xdr.SorobanAuthorizationEntry({
        credentials: entry.credentials,
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            fn.invokeContract,
          ),
          subInvocations: [],
        }),
      });
      return entry.credentials.type === 'sorobanCredentialsSourceAccount'
        ? updated
        : authorizeEntry(updated, executorB, expiry, NETWORK_PASSPHRASE);
    }),
  );

  const account = await rpcServer.getAccount(executorA.publicKey());
  const raw = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(rejectedOp)
    .setTimeout(60)
    .build();
  const tx = rpc.assembleTransaction(raw, { ...budget, result: { ...budget.result, auth } }).build();
  tx.sign(executorA);

  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status !== 'PENDING') {
    throw new Error(`Rejected transaction not admitted to mempool: ${sent.status}`);
  }
  for (let i = 0; i < 40; i += 1) {
    await sleep(1200);
    const result = await rpcServer.getTransaction(sent.hash);
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      return { hash: sent.hash, ledger: result.ledger };
    }
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`Second 60 FRACUSD clawback unexpectedly succeeded: ${sent.hash}`);
    }
  }
  throw new Error(`Timed out confirming failed transaction ${sent.hash}`);
}

async function readCaseUsedAndCap(
  rpcServer: rpc.Server,
  clawcap: Contract,
  sourcePublicKey: string,
  caseIdBytes: Buffer,
): Promise<{ cap: bigint; used: bigint }> {
  const sim = await simulateSorobanOperation(
    rpcServer,
    sourcePublicKey,
    clawcap.call('get_case', nativeToScVal(caseIdBytes, { type: 'bytes' })),
  );
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`get_case simulation failed: ${'error' in sim ? sim.error : 'unknown'}`);
  }
  const raw = scValToNative(sim.result.retval) as Record<string, unknown>;
  return {
    cap: BigInt(raw.cap as bigint),
    used: BigInt(raw.used as bigint),
  };
}

async function main(): Promise<void> {
  let wasmBytes: Buffer;
  try {
    wasmBytes = await fs.readFile(WASM_PATH);
  } catch {
    throw new Error(
      `Missing ${path.relative(REPO_ROOT, WASM_PATH)}. Build it first with: cargo build --target wasm32v1-none --release`,
    );
  }

  const horizon = new Horizon.Server(HORIZON_URL);
  const rpcServer = new rpc.Server(RPC_URL);

  const issuer = Keypair.random();
  const opener = Keypair.random();
  const executorA = Keypair.random();
  const executorB = Keypair.random();
  const holder = Keypair.random();

  await Promise.all([
    fundWithFriendbot(issuer.publicKey(), 'issuer'),
    fundWithFriendbot(opener.publicKey(), 'opener'),
    fundWithFriendbot(executorA.publicKey(), 'executorA'),
    fundWithFriendbot(executorB.publicKey(), 'executorB'),
    fundWithFriendbot(holder.publicKey(), 'holder'),
  ]);

  const asset = new Asset(ASSET_CODE, issuer.publicKey());
  const readHolderBalance = async (): Promise<bigint> => {
    const account = (await horizon.loadAccount(holder.publicKey())) as unknown as HorizonAccountLike;
    const balance = getAssetBalanceStroops(account, ASSET_CODE, issuer.publicKey());
    if (balance === null) throw new Error(`Holder has no ${ASSET_CODE} trustline`);
    return balance;
  };

  console.log('[asset] Enabling clawback flags, trustline, and minting 500 FRACUSD...');
  await submitClassicTx(horizon, issuer, [
    Operation.setOptions({
      setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 1 | 2 | 4 | 8,
    }),
  ]);
  await submitClassicTx(horizon, holder, [Operation.changeTrust({ asset })]);
  await submitClassicTx(horizon, issuer, [
    Operation.payment({
      destination: holder.publicKey(),
      asset,
      amount: INITIAL_MINT_DISPLAY,
    }),
  ]);
  const balanceBefore = await readHolderBalance();
  if (balanceBefore !== INITIAL_MINT_STROOPS) {
    throw new Error(`Expected initial balance ${INITIAL_MINT_STROOPS}, got ${balanceBefore}`);
  }

  console.log('[deploy] Deploying disposable SAC and ClawCap contract...');
  const sacContractId = asset.contractId(NETWORK_PASSPHRASE);
  await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.createStellarAssetContract({ asset }),
  );
  const uploadRes = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.uploadContractWasm({ wasm: wasmBytes }),
  );
  if (!uploadRes.result.returnValue) throw new Error('uploadContractWasm returned no wasmHash');
  const wasmHash = scValToNative(uploadRes.result.returnValue) as Uint8Array;

  const deployRes = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.createCustomContract({
      address: Address.fromString(issuer.publicKey()),
      wasmHash,
    }),
  );
  if (!deployRes.result.returnValue) throw new Error('createCustomContract returned no address');
  const clawcapContractId = String(scValToNative(deployRes.result.returnValue));
  console.log(`[deploy] SAC=${sacContractId} ClawCap=${clawcapContractId}`);

  const clawcap = new Contract(clawcapContractId);
  const sac = new Contract(sacContractId);

  await submitSorobanOperation(
    rpcServer,
    issuer,
    clawcap.call(
      'init',
      new Address(sacContractId).toScVal(),
      new Address(opener.publicKey()).toScVal(),
      new Address(executorA.publicKey()).toScVal(),
      new Address(executorB.publicKey()).toScVal(),
      nativeToScVal(CASE_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(MAX_WINDOW_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(WINDOW_LEDGERS, { type: 'u32' }),
    ),
  );
  await submitSorobanOperation(
    rpcServer,
    issuer,
    sac.call('set_admin', new Address(clawcapContractId).toScVal()),
  );

  console.log('[lock] Locking disposable Classic issuer (masterWeight = 0)...');
  await submitClassicTx(horizon, issuer, [Operation.setOptions({ masterWeight: 0 })]);
  const lockCheck = checkIssuerLocked(
    (await horizon.loadAccount(issuer.publicKey())) as unknown as HorizonAccountLike,
  );
  if (!lockCheck.locked) throw new Error(`Issuer lock check failed: ${lockCheck.reason}`);

  // Open a cap-100 case expiring ~35 days out so judges can verify live RPC simulations.
  const caseIdBytes = crypto.randomBytes(32);
  const caseIdHex = caseIdBytes.toString('hex');
  const latestLedger = (await rpcServer.getLatestLedger()).sequence;
  const expiryLedger = latestLedger + 600_000;

  console.log(`[case] Opening case with cap=100 FRACUSD, expiry=${expiryLedger}...`);
  const openRes = await submitSorobanOperation(
    rpcServer,
    opener,
    clawcap.call(
      'open_case',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      new Address(holder.publicKey()).toScVal(),
      nativeToScVal(CASE_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(expiryLedger, { type: 'u32' }),
    ),
  );

  // Step 1: Execute 60 FRACUSD (500 -> 440, used = 60)
  console.log('[1/2] Executing first clawback of 60 FRACUSD (2/2 executors)...');
  const firstRes = await submitSorobanOperation(
    rpcServer,
    executorA,
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(FIRST_CLAWBACK_STROOPS, { type: 'i128' }),
    ),
    [executorB],
  );
  const balanceAfterFirst = await readHolderBalance();
  const transition = checkBalanceTransition(balanceBefore, balanceAfterFirst, FIRST_CLAWBACK_STROOPS);
  if (!transition.valid) throw new Error(`First clawback balance mismatch: ${transition.reason}`);
  const caseAfterFirst = await readCaseUsedAndCap(rpcServer, clawcap, holder.publicKey(), caseIdBytes);
  console.log(
    `[1/2] Confirmed tx=${firstRes.hash} ledger=${firstRes.result.ledger} balance=${balanceAfterFirst} used=${caseAfterFirst.used}/${caseAfterFirst.cap}`,
  );

  // Step 2: Simulate second 60 FRACUSD -> Error(Contract, #11), then record real failed tx on-chain
  console.log('[2/2] Simulating second clawback of 60 FRACUSD (60 + 60 = 120 > 100)...');
  const simSecond = await simulateSorobanOperation(
    rpcServer,
    executorA.publicKey(),
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(SECOND_CLAWBACK_STROOPS, { type: 'i128' }),
    ),
  );
  if (!hasContractErrorCode(simSecond, EXCEEDS_CASE_CAP_ERROR_CODE)) {
    throw new Error(
      `Expected Error(Contract, #11) for second 60 FRACUSD, got: ${JSON.stringify(simSecond)}`,
    );
  }

  console.log('[2/2] Recording signed failed transaction on testnet for second 60 FRACUSD...');
  const failedSecond = await recordFailedSecondClawback(
    rpcServer,
    clawcap,
    caseIdBytes,
    executorA,
    executorB,
  );
  const balanceAfterSecond = await readHolderBalance();
  const caseAfterSecond = await readCaseUsedAndCap(rpcServer, clawcap, holder.publicKey(), caseIdBytes);
  if (balanceAfterSecond !== balanceAfterFirst) {
    throw new Error(
      `Balance moved after failed second clawback: ${balanceAfterFirst} -> ${balanceAfterSecond}`,
    );
  }
  console.log(
    `[2/2] Recorded failed tx=${failedSecond.hash} ledger=${failedSecond.ledger} balance=${balanceAfterSecond} (unchanged) used=${caseAfterSecond.used}/${caseAfterSecond.cap}`,
  );

  const proof: FractionalCorrectionProof = {
    network: 'testnet',
    horizonUrl: HORIZON_URL,
    rpcUrl: RPC_URL,
    assetCode: ASSET_CODE,
    issuerPublicKey: issuer.publicKey(),
    sacContractId,
    clawcapContractId,
    openerPublicKey: opener.publicKey(),
    executorAPublicKey: executorA.publicKey(),
    executorBPublicKey: executorB.publicKey(),
    holderPublicKey: holder.publicKey(),
    caseIdHex,
    caseCapStroops: CASE_CAP_STROOPS.toString(),
    balanceBeforeStroops: balanceBefore.toString(),
    openCase: {
      txHash: openRes.hash,
      ledger: openRes.result.ledger,
      expiryLedger,
    },
    firstClawback: {
      amountStroops: FIRST_CLAWBACK_STROOPS.toString(),
      txHash: firstRes.hash,
      ledger: firstRes.result.ledger,
      balanceAfterStroops: balanceAfterFirst.toString(),
      usedAfterStroops: caseAfterFirst.used.toString(),
    },
    secondClawbackAttempt: {
      amountStroops: SECOND_CLAWBACK_STROOPS.toString(),
      failedTxHash: failedSecond.hash,
      ledger: failedSecond.ledger,
      error: 'Error(Contract, #11)',
      balanceAfterStroops: balanceAfterSecond.toString(),
      usedAfterStroops: caseAfterSecond.used.toString(),
    },
    recordedAt: new Date().toISOString(),
  };

  assertNoSecretLeaks(proof, 'deployments/fractional-correction.json');
  const artifactCheck = checkFractionalCorrectionProof(proof);
  if (!artifactCheck.valid) throw new Error(`Artifact invalid: ${artifactCheck.reason}`);
  const liveCaseCheck = checkFractionalLiveCase(proof, caseAfterSecond);
  if (!liveCaseCheck.valid) throw new Error(`Live case invalid: ${liveCaseCheck.reason}`);

  await fs.writeFile(OUTPUT, `${JSON.stringify(proof, null, 2)}\n`, 'utf8');
  console.log(`\n[DONE] ${path.relative(REPO_ROOT, OUTPUT)} written. Verify with: pnpm verify:fractional`);
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : err);
  process.exit(1);
});
