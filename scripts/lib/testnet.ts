// Shared testnet plumbing for the scripts that record disposable witnesses.
// Testnet only. Keys are generated per run and stay in memory.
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
import { checkIssuerLocked, getAssetBalanceStroops, type HorizonAccountLike } from './verify-core.js';

export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const RPC_URL = 'https://soroban-testnet.stellar.org';
const FRIENDBOT_URL = 'https://friendbot.stellar.org';
const NETWORK_PASSPHRASE = Networks.TESTNET;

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

export async function submitClassicTx(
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

export async function simulateSorobanOperation(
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

export async function submitSorobanOperation(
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

/** Simulates a call that must be valid now, to budget a refusal recorded later. */
export async function simulateBudget(
  rpcServer: rpc.Server,
  source: Keypair,
  operation: xdr.Operation,
): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
  const budget = await simulateSorobanOperation(rpcServer, source.publicKey(), operation);
  if (!rpc.Api.isSimulationSuccess(budget)) throw new Error(`Budget simulation failed: ${budget.error}`);
  return budget;
}

/**
 * Records a signed transaction that the contract refuses. A failed simulation returns no
 * footprint, so `budget` comes from a call on the same entries simulated while it was valid.
 */
export async function recordRefusedOperation(
  rpcServer: rpc.Server,
  source: Keypair,
  refusedOp: xdr.Operation,
  budget: rpc.Api.SimulateTransactionSuccessResponse,
  expectedCode: number,
  cosigner?: Keypair,
): Promise<{ hash: string; ledger: number }> {
  if (!budget.result) throw new Error('Budget simulation returned no result');
  if (refusedOp.body.type !== 'invokeHostFunction') throw new Error('Expected invokeHostFunction');
  const fn = refusedOp.body.invokeHostFunctionOp.hostFunction;
  if (fn.type !== 'hostFunctionTypeInvokeContract') throw new Error('Expected invokeContract');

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
      if (entry.credentials.type === 'sorobanCredentialsSourceAccount') return updated;
      if (!cosigner) throw new Error('This call needs a cosigner');
      return authorizeEntry(updated, cosigner, budget.latestLedger + 100, NETWORK_PASSPHRASE);
    }),
  );

  const account = await rpcServer.getAccount(source.publicKey());
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(refusedOp)
    .setTimeout(60)
    .build();
  const tx = rpc.assembleTransaction(raw, { ...budget, result: { ...budget.result, auth } }).build();
  tx.sign(source);

  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error(`Refused transaction not admitted: ${sent.status}`);
  for (let i = 0; i < 40; i += 1) {
    await sleep(1200);
    const result = await rpcServer.getTransaction(sent.hash);
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      // ScVal encoding of the `Error(Contract, #n)` topic: scvError, sceContract, code.
      const topic = `0000000200000000${expectedCode.toString(16).padStart(8, '0')}`;
      const events = result.diagnosticEventsXdr ?? [];
      if (!events.some((event) => Buffer.from(event.toXDR()).toString('hex').includes(topic))) {
        throw new Error(`${sent.hash} failed for another reason than Error(Contract, #${expectedCode})`);
      }
      return { hash: sent.hash, ledger: result.ledger };
    }
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`Refused call unexpectedly succeeded: ${sent.hash}`);
    }
  }
  throw new Error(`Timed out confirming ${sent.hash}`);
}

export interface DisposableDeployment {
  horizon: Horizon.Server;
  rpcServer: rpc.Server;
  issuerPublicKey: string;
  clawcap: Contract;
  sacContractId: string;
  clawcapContractId: string;
  opener: Keypair;
  executorA: Keypair;
  executorB: Keypair;
  holder: Keypair;
  /** Hashes of the payments made to the holder before the issuer was locked, in order. */
  paymentHashes: string[];
  readHolderBalance: () => Promise<bigint>;
  readCase: (caseId: Buffer) => Promise<{ cap: bigint; used: bigint }>;
}

/**
 * Funds throwaway accounts, pays the holder, hands the asset to a fresh ClawCap contract
 * and locks the issuer. Touches no existing deployment.
 */
export async function deployDisposable(options: {
  wasm: Buffer;
  assetCode: string;
  payments: readonly string[];
  maxCaseCap: bigint;
  maxWindowCap: bigint;
  windowLedgers: number;
}): Promise<DisposableDeployment> {
  const horizon = new Horizon.Server(HORIZON_URL);
  const rpcServer = new rpc.Server(RPC_URL);
  const issuer = Keypair.random();
  const opener = Keypair.random();
  const executorA = Keypair.random();
  const executorB = Keypair.random();
  const holder = Keypair.random();
  await Promise.all(
    Object.entries({ issuer, opener, executorA, executorB, holder }).map(([label, keypair]) =>
      fundWithFriendbot(keypair.publicKey(), label),
    ),
  );

  const asset = new Asset(options.assetCode, issuer.publicKey());
  await submitClassicTx(horizon, issuer, [
    Operation.setOptions({
      setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 1 | 2 | 4 | 8,
    }),
  ]);
  await submitClassicTx(horizon, holder, [Operation.changeTrust({ asset })]);
  const paymentHashes: string[] = [];
  for (const amount of options.payments) {
    const sent = await submitClassicTx(horizon, issuer, [
      Operation.payment({ destination: holder.publicKey(), asset, amount }),
    ]);
    paymentHashes.push(sent.hash);
  }

  const sacContractId = asset.contractId(NETWORK_PASSPHRASE);
  await submitSorobanOperation(rpcServer, issuer, Operation.createStellarAssetContract({ asset }));
  const upload = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.uploadContractWasm({ wasm: options.wasm }),
  );
  if (!upload.result.returnValue) throw new Error('uploadContractWasm returned no wasmHash');
  const deployed = await submitSorobanOperation(
    rpcServer,
    issuer,
    Operation.createCustomContract({
      address: Address.fromString(issuer.publicKey()),
      wasmHash: scValToNative(upload.result.returnValue) as Uint8Array,
    }),
  );
  if (!deployed.result.returnValue) throw new Error('createCustomContract returned no address');
  const clawcapContractId = String(scValToNative(deployed.result.returnValue));
  const clawcap = new Contract(clawcapContractId);
  console.log(`[deploy] SAC=${sacContractId} ClawCap=${clawcapContractId}`);

  await submitSorobanOperation(
    rpcServer,
    issuer,
    clawcap.call(
      'init',
      new Address(sacContractId).toScVal(),
      new Address(opener.publicKey()).toScVal(),
      new Address(executorA.publicKey()).toScVal(),
      new Address(executorB.publicKey()).toScVal(),
      nativeToScVal(options.maxCaseCap, { type: 'i128' }),
      nativeToScVal(options.maxWindowCap, { type: 'i128' }),
      nativeToScVal(options.windowLedgers, { type: 'u32' }),
    ),
  );
  await submitSorobanOperation(
    rpcServer,
    issuer,
    new Contract(sacContractId).call('set_admin', new Address(clawcapContractId).toScVal()),
  );
  await submitClassicTx(horizon, issuer, [Operation.setOptions({ masterWeight: 0 })]);
  const lock = checkIssuerLocked(
    (await horizon.loadAccount(issuer.publicKey())) as unknown as HorizonAccountLike,
  );
  if (!lock.locked) throw new Error(`Issuer lock check failed: ${lock.reason}`);

  return {
    horizon,
    rpcServer,
    issuerPublicKey: issuer.publicKey(),
    clawcap,
    sacContractId,
    clawcapContractId,
    opener,
    executorA,
    executorB,
    holder,
    paymentHashes,
    readHolderBalance: async () => {
      const account = await horizon.loadAccount(holder.publicKey());
      const balance = getAssetBalanceStroops(
        account as unknown as HorizonAccountLike,
        options.assetCode,
        issuer.publicKey(),
      );
      if (balance === null) throw new Error(`Holder has no ${options.assetCode} trustline`);
      return balance;
    },
    readCase: async (caseId) => {
      const sim = await simulateSorobanOperation(
        rpcServer,
        holder.publicKey(),
        clawcap.call('get_case', nativeToScVal(caseId, { type: 'bytes' })),
      );
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('get_case simulation failed');
      const raw = scValToNative(sim.result.retval) as { cap: bigint; used: bigint };
      return { cap: raw.cap, used: raw.used };
    },
  };
}
