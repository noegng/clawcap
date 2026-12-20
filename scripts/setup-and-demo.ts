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
  assertNoSecretLeaks,
  checkBalanceTransition,
  checkIssuerLocked,
  EXCEEDS_CASE_CAP_ERROR_CODE,
  getAssetBalanceStroops,
  hasContractErrorCode,
  type HorizonAccountLike,
  type TestnetDeployment,
  type TestnetProof,
} from './lib/verify-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const HORIZON_URL = process.env.STELLAR_HORIZON_URL ?? 'https://horizon-testnet.stellar.org';
const RPC_URL = process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE ?? Networks.TESTNET;
const FRIENDBOT_URL = 'https://friendbot.stellar.org';

const ASSET_CODE = 'BONUSD';
const INITIAL_MINT_DISPLAY = '500';
const INITIAL_MINT_STROOPS = 5_000_000_000n;
const MAX_CASE_CAP_STROOPS = 1_000_000_000n; // 100 BONUSD
const MAX_WINDOW_CAP_STROOPS = 2_000_000_000n; // 200 BONUSD
const WINDOW_LEDGERS = 17_280;
const OVER_CAP_STROOPS = 1_010_000_000n; // 101 BONUSD
const REPLAY_STROOPS = 10_000_000n; // 1 BONUSD
const WASM_PATH = path.join(REPO_ROOT, 'target/wasm32v1-none/release/clawcap.wasm');
const DEPLOYMENTS_DIR = path.join(REPO_ROOT, 'deployments');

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


// Failed simulations contain no footprint. Estimate on a valid sibling call,
// then assemble and sign the actual rejected operation on testnet only.
async function recordFailure(server: rpc.Server, signer: Keypair, op: xdr.Operation,
  budget: rpc.Api.SimulateTransactionSuccessResponse): Promise<string> {
  if (NETWORK_PASSPHRASE !== Networks.TESTNET) throw new Error('Testnet only');
  const account = await server.getAccount(signer.publicKey());
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
  const tx = rpc.assembleTransaction(raw, budget).build();
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error('Not admitted: ' + sent.status);
  for (let i = 0; i < 40; i++) {
    await sleep(1200);
    const result = await server.getTransaction(sent.hash);
    if (result.status === 'FAILED') {
      console.log('Recorded failure', sent.hash, result.ledger);
      return sent.hash;
    }
    if (result.status === 'SUCCESS') throw new Error('Unexpected success: ' + sent.hash);
  }
  throw new Error('Unconfirmed: ' + sent.hash);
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

function extractHorizonErrorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const maybeResp = (err as { response?: { data?: { extras?: { result_codes?: { transaction?: string } } } } })
      .response;
    const txCode = maybeResp?.data?.extras?.result_codes?.transaction;
    if (typeof txCode === 'string') {
      return txCode;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

async function main(): Promise<void> {
  const horizon = new Horizon.Server(HORIZON_URL);
  const rpcServer = new rpc.Server(RPC_URL);

  // 1) Ephemeral testnet keypairs + Friendbot funding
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

  const bonusdAsset = new Asset(ASSET_CODE, issuer.publicKey());

  // 2) Enable AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED, create trustline, mint 500 BONUSD
  console.log('[asset] Enabling AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED on issuer...');
  await submitClassicTx(horizon, issuer, [
    Operation.setOptions({
      setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 1 | 2 | 4 | 8,
    }),
  ]);

  console.log('[asset] Creating BONUSD trustline on holder...');
  await submitClassicTx(horizon, holder, [
    Operation.changeTrust({
      asset: bonusdAsset,
    }),
  ]);

  console.log('[asset] Issuing 500 BONUSD to holder...');
  await submitClassicTx(horizon, issuer, [
    Operation.payment({
      destination: holder.publicKey(),
      asset: bonusdAsset,
      amount: INITIAL_MINT_DISPLAY,
    }),
  ]);

  const holderBeforeAccount = (await horizon.loadAccount(
    holder.publicKey(),
  )) as unknown as HorizonAccountLike;
  const holderBalanceBefore = getAssetBalanceStroops(
    holderBeforeAccount,
    ASSET_CODE,
    issuer.publicKey(),
  );
  if (holderBalanceBefore !== INITIAL_MINT_STROOPS) {
    throw new Error(
      `Expected initial holder balance ${INITIAL_MINT_STROOPS}, got ${String(holderBalanceBefore)}`,
    );
  }

  // 3) Deploy SAC, upload & deploy clawcap.wasm, call clawcap.init(...)
  console.log('[deploy] Deploying Stellar Asset Contract (SAC) for BONUSD...');
  const sacContractId = bonusdAsset.contractId(NETWORK_PASSPHRASE);
  await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.createStellarAssetContract({ asset: bonusdAsset }),
  );
  console.log(`[deploy] SAC deployed: ${sacContractId}`);

  console.log(`[deploy] Uploading ${WASM_PATH}...`);
  const wasmBytes = await fs.readFile(WASM_PATH);
  const uploadRes = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.uploadContractWasm({ wasm: wasmBytes }),
  );
  if (!uploadRes.result.returnValue) {
    throw new Error('uploadContractWasm returned no wasmHash');
  }
  const wasmHash = scValToNative(uploadRes.result.returnValue) as Uint8Array;

  console.log('[deploy] Instantiating clawcap contract...');
  const deployRes = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.createCustomContract({
      address: Address.fromString(issuer.publicKey()),
      wasmHash,
    }),
  );
  if (!deployRes.result.returnValue) {
    throw new Error('createCustomContract returned no contract address');
  }
  const clawcapContractId = String(scValToNative(deployRes.result.returnValue));
  console.log(`[deploy] ClawCap deployed: ${clawcapContractId}`);

  const clawcap = new Contract(clawcapContractId);
  const sac = new Contract(sacContractId);

  console.log('[init] Initializing clawcap config...');
  await submitSorobanOperation(
    rpcServer,
    issuer,
    clawcap.call(
      'init',
      new Address(sacContractId).toScVal(),
      new Address(opener.publicKey()).toScVal(),
      new Address(executorA.publicKey()).toScVal(),
      new Address(executorB.publicKey()).toScVal(),
      nativeToScVal(MAX_CASE_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(MAX_WINDOW_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(WINDOW_LEDGERS, { type: 'u32' }),
    ),
  );

  // 4) Transfer SAC admin to clawcap
  console.log('[admin] Transferring SAC admin to clawcap...');
  await submitSorobanOperation(
    rpcServer,
    issuer,
    sac.call('set_admin', new Address(clawcapContractId).toScVal()),
  );

  const adminSim = await simulateSorobanOperation(rpcServer, holder.publicKey(), sac.call('admin'));
  if (!rpc.Api.isSimulationSuccess(adminSim) || !adminSim.result) {
    throw new Error('Failed to verify SAC admin');
  }
  const sacAdminContractId = String(scValToNative(adminSim.result.retval));
  if (sacAdminContractId !== clawcapContractId) {
    throw new Error(`SAC admin mismatch: expected ${clawcapContractId}, got ${sacAdminContractId}`);
  }

  // 5) Permanently lock Classic issuer account (masterWeight = 0)
  console.log('[lock] Locking Classic issuer account (masterWeight = 0)...');
  await submitClassicTx(horizon, issuer, [
    Operation.setOptions({
      masterWeight: 0,
    }),
  ]);

  const lockedIssuerAccount = (await horizon.loadAccount(
    issuer.publicKey(),
  )) as unknown as HorizonAccountLike;
  const lockCheck = checkIssuerLocked(lockedIssuerAccount);
  if (!lockCheck.locked) {
    throw new Error(`Issuer lock verification failed: ${lockCheck.reason}`);
  }

  // 6) Execute full testnet proof scenario
  const caseIdBytes = crypto.randomBytes(32);
  const caseIdHex = caseIdBytes.toString('hex');
  const latestLedger = (await rpcServer.getLatestLedger()).sequence;
  // ~35 days at ~5s/ledger so the case stays active for judges through January 2027.
  const expiryLedger = latestLedger + 600_000;

  console.log(`[proof] 6a. open_case(cap=100 BONUSD, expiry=${expiryLedger}) by opener...`);
  const openCaseRes = await submitSorobanOperation(
    rpcServer,
    opener,
    clawcap.call(
      'open_case',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      new Address(holder.publicKey()).toScVal(),
      nativeToScVal(MAX_CASE_CAP_STROOPS, { type: 'i128' }),
      nativeToScVal(expiryLedger, { type: 'u32' }),
    ),
  );

  console.log('[proof] 6b. execute_clawback(101 BONUSD) -> expect Error(Contract, #11)...');
  const sim101 = await simulateSorobanOperation(
    rpcServer,
    executorA.publicKey(),
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(OVER_CAP_STROOPS, { type: 'i128' }),
    ),
  );
  if (!hasContractErrorCode(sim101, EXCEEDS_CASE_CAP_ERROR_CODE)) {
    throw new Error(`Expected Error(Contract, #11) for 101 BONUSD, got: ${JSON.stringify(sim101)}`);
  }

  const attempt = (amount: bigint) => clawcap.call('execute_clawback',
    nativeToScVal(caseIdBytes, { type: 'bytes' }), nativeToScVal(amount, { type: 'i128' }));
  async function prepareAttempt(amount: bigint) {
    const budget = await simulateSorobanOperation(rpcServer, executorA.publicKey(), attempt(MAX_CASE_CAP_STROOPS));
    if (!rpc.Api.isSimulationSuccess(budget) || !budget.result) throw new Error('Missing execution budget');
    const op = attempt(amount);
    if (op.body.type !== 'invokeHostFunction') throw new Error('Expected host function');
    const fn = op.body.invokeHostFunctionOp.hostFunction;
    if (fn.type !== 'hostFunctionTypeInvokeContract') throw new Error('Expected invocation');
    const expiry = budget.latestLedger + 100;
    const auth = await Promise.all(budget.result.auth.map(async (entry) => {
      const updated = new xdr.SorobanAuthorizationEntry({
        credentials: entry.credentials,
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(fn.invokeContract),
          subInvocations: [],
        }),
      });
      return entry.credentials.type === 'sorobanCredentialsSourceAccount' ? updated :
        authorizeEntry(updated, executorB, expiry, NETWORK_PASSPHRASE);
    }));
    return () => recordFailure(rpcServer, executorA, op, { ...budget, result: { ...budget.result!, auth } });
  }
  const typo = await (await prepareAttempt(OVER_CAP_STROOPS))();
  const drain = await (await prepareAttempt(INITIAL_MINT_STROOPS))();
  const recordReplay = await prepareAttempt(REPLAY_STROOPS);

  console.log('[proof] 6c. execute_clawback(100 BONUSD) signed by executorA + executorB -> expect SUCCESS...');
  const accept100Res = await submitSorobanOperation(
    rpcServer,
    executorA,
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(MAX_CASE_CAP_STROOPS, { type: 'i128' }),
    ),
    [executorB],
  );

  const holderAfterAccount = (await horizon.loadAccount(
    holder.publicKey(),
  )) as unknown as HorizonAccountLike;
  const holderBalanceAfter = getAssetBalanceStroops(
    holderAfterAccount,
    ASSET_CODE,
    issuer.publicKey(),
  );
  if (holderBalanceAfter === null) {
    throw new Error('Could not read holder BONUSD balance after clawback');
  }
  const balanceCheck = checkBalanceTransition(
    holderBalanceBefore,
    holderBalanceAfter,
    MAX_CASE_CAP_STROOPS,
  );
  if (!balanceCheck.valid) {
    throw new Error(`Balance transition invalid: ${balanceCheck.reason}`);
  }

  console.log('[proof] 6d. execute_clawback(1 BONUSD replay) -> expect Error(Contract, #11)...');
  const simReplay1 = await simulateSorobanOperation(
    rpcServer,
    executorA.publicKey(),
    clawcap.call(
      'execute_clawback',
      nativeToScVal(caseIdBytes, { type: 'bytes' }),
      nativeToScVal(REPLAY_STROOPS, { type: 'i128' }),
    ),
  );
  if (!hasContractErrorCode(simReplay1, EXCEEDS_CASE_CAP_ERROR_CODE)) {
    throw new Error(
      `Expected Error(Contract, #11) for +1 BONUSD replay, got: ${JSON.stringify(simReplay1)}`,
    );
  }

  console.log('[proof] 6e. Classic Operation.clawback from locked issuer -> expect tx_bad_auth...');
  const replay = await recordReplay();
  let rejectClassicBypassError = '';
  try {
    await submitClassicTx(horizon, issuer, [
      Operation.clawback({
        asset: bonusdAsset,
        from: holder.publicKey(),
        amount: '1',
      }),
    ]);
    throw new Error('Classic clawback unexpectedly succeeded on locked issuer!');
  } catch (err) {
    rejectClassicBypassError = extractHorizonErrorCode(err);
    if (rejectClassicBypassError !== 'tx_bad_auth') {
      throw new Error(`Expected tx_bad_auth for classic bypass, got: ${rejectClassicBypassError}`);
    }
  }

  console.log('[proof] 6f. open_case attempted by executorA (wrong role) -> expect failure...');
  const unauthorizedCaseId = crypto.randomBytes(32);
  let rejectExecutorOpenCaseError = '';
  try {
    await submitSorobanOperation(
      rpcServer,
      executorA,
      clawcap.call(
        'open_case',
        nativeToScVal(unauthorizedCaseId, { type: 'bytes' }),
        new Address(holder.publicKey()).toScVal(),
        nativeToScVal(MAX_CASE_CAP_STROOPS, { type: 'i128' }),
        nativeToScVal(expiryLedger, { type: 'u32' }),
      ),
    );
    throw new Error('Unauthorized open_case by executorA unexpectedly succeeded!');
  } catch (err) {
    rejectExecutorOpenCaseError = err instanceof Error ? err.message : String(err);
  }

  // 6g) Side-by-side baseline: standard Classic issuer WITHOUT ClawCap allows 101 on a 100 dispute
  console.log('[baseline] 6g. Standard issuer (no ClawCap): 101 UNCAPUSD clawback -> expect SUCCESS...');
  const baselineIssuer = Keypair.random();
  await fundWithFriendbot(baselineIssuer.publicKey(), 'baselineIssuer');
  const baselineAssetCode = 'UNCAPUSD';
  const baselineAsset = new Asset(baselineAssetCode, baselineIssuer.publicKey());

  await submitClassicTx(horizon, baselineIssuer, [
    Operation.setOptions({
      setFlags: AuthRevocableFlag | AuthClawbackEnabledFlag,
    }),
  ]);
  await submitClassicTx(horizon, holder, [
    Operation.changeTrust({ asset: baselineAsset }),
  ]);
  await submitClassicTx(horizon, baselineIssuer, [
    Operation.payment({
      destination: holder.publicKey(),
      asset: baselineAsset,
      amount: '500',
    }),
  ]);
  const baselineBefore = getAssetBalanceStroops(
    (await horizon.loadAccount(holder.publicKey())) as unknown as HorizonAccountLike,
    baselineAssetCode,
    baselineIssuer.publicKey(),
  );
  if (baselineBefore !== INITIAL_MINT_STROOPS) {
    throw new Error(`Expected 500 ${baselineAssetCode} before baseline clawback, got ${baselineBefore}`);
  }
  const baselineClawback101Res = await submitClassicTx(horizon, baselineIssuer, [
    Operation.clawback({
      asset: baselineAsset,
      from: holder.publicKey(),
      amount: '101',
    }),
  ]);
  const baselineAfter = getAssetBalanceStroops(
    (await horizon.loadAccount(holder.publicKey())) as unknown as HorizonAccountLike,
    baselineAssetCode,
    baselineIssuer.publicKey(),
  );
  if (baselineAfter !== 3_990_000_000n) {
    throw new Error(`Expected 399 ${baselineAssetCode} after baseline 101 clawback, got ${baselineAfter}`);
  }

  // 7) Write public deployment & proof artifacts (zero secrets)
  const deployment: TestnetDeployment = {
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
    maxCaseCap: MAX_CASE_CAP_STROOPS.toString(),
    maxWindowCap: MAX_WINDOW_CAP_STROOPS.toString(),
    windowLedgers: WINDOW_LEDGERS,
    deployedAt: new Date().toISOString(),
  };

  const proof: TestnetProof = {
    failedTransactions: { typo, drain, replay },
    caseIdHex,
    caseCap: MAX_CASE_CAP_STROOPS.toString(),
    holderBalanceBefore: holderBalanceBefore.toString(),
    holderBalanceAfter: holderBalanceAfter.toString(),
    issuerMasterWeight: lockCheck.masterWeight,
    issuerSignersCount: lockCheck.activeSignersCount,
    sacAdminContractId,
    openCaseTxHash: openCaseRes.hash,
    reject101Error: 'Error(Contract, #11)',
    accept100TxHash: accept100Res.hash,
    accept100Ledger: accept100Res.result.ledger,
    rejectReplay1Error: 'Error(Contract, #11)',
    rejectClassicBypassError,
    rejectExecutorOpenCaseError: rejectExecutorOpenCaseError.includes('HostError')
      ? 'HostError'
      : rejectExecutorOpenCaseError,
    baselineAssetCode,
    baselineIssuerPublicKey: baselineIssuer.publicKey(),
    baselineAccept101TxHash: baselineClawback101Res.hash,
    baselineBalanceBefore: baselineBefore.toString(),
    baselineBalanceAfter: baselineAfter.toString(),
  };

  assertNoSecretLeaks(deployment, 'deployments/testnet.json');
  assertNoSecretLeaks(proof, 'deployments/testnet-proof.json');

  await fs.mkdir(DEPLOYMENTS_DIR, { recursive: true });
  await fs.writeFile(
    path.join(DEPLOYMENTS_DIR, 'testnet.json'),
    `${JSON.stringify(deployment, null, 2)}\n`,
    'utf8',
  );
  await fs.writeFile(
    path.join(DEPLOYMENTS_DIR, 'testnet-proof.json'),
    `${JSON.stringify(proof, null, 2)}\n`,
    'utf8',
  );

  console.log('\n[DONE] Testnet deployment and proof artifacts written to deployments/.');
}

main().catch((err) => {
  console.error('[ERROR]', err);
  process.exit(1);
});
