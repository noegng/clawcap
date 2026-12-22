// Reads the raw transaction Horizon keeps: why it failed, and who authorized the contract call.
import { Address, buildAuthorizationEntryPreimage, hash, Keypair, scValToNative, xdr } from '@stellar/stellar-sdk';

/** True when the single contract call was stopped by the contract, not by missing resources, fees or a bad envelope. */
export function isContractRefusal(resultXdr: string): boolean {
  const { result } = xdr.TransactionResult.fromXDR(resultXdr, 'base64');
  if (result.type !== 'txFailed' || result.results.length !== 1) return false;
  const [op] = result.results;
  return (
    op?.type === 'opInner' &&
    op.tr.type === 'invokeHostFunction' &&
    op.tr.invokeHostFunctionResult.type === 'invokeHostFunctionTrapped'
  );
}

/** True when `account` signed an authorization entry for exactly the contract call this transaction makes. */
export function hasValidAuthorization(envelopeXdr: string, account: string, passphrase: string): boolean {
  const envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
  if (envelope.type !== 'envelopeTypeTx') return false;
  const body = envelope.v1.tx.operations[0]?.body;
  if (body?.type !== 'invokeHostFunction') return false;
  const { hostFunction, auth } = body.invokeHostFunctionOp;
  if (hostFunction.type !== 'hostFunctionTypeInvokeContract') return false;
  const call = hostFunction.invokeContract.toXDR('base64');

  return auth.some((entry) => {
    const { credentials, rootInvocation } = entry;
    const signed =
      credentials.type === 'sorobanCredentialsAddress' ? credentials.address
      : credentials.type === 'sorobanCredentialsAddressV2' ? credentials.addressV2
      : undefined;
    if (!signed || Address.fromScAddress(signed.address).toString() !== account) return false;
    const fn = rootInvocation.function;
    if (fn.type !== 'sorobanAuthorizedFunctionTypeContractFn' || fn.contractFn.toXDR('base64') !== call) return false;
    const signatures: unknown = scValToNative(signed.signature);
    if (!Array.isArray(signatures)) return false;
    const payload = hash(buildAuthorizationEntryPreimage(entry, signed.signatureExpirationLedger, passphrase).toXDR());
    const key = Keypair.fromPublicKey(account);
    return signatures.some(
      (s: { public_key: Uint8Array; signature: Uint8Array }) =>
        Buffer.from(s.public_key).equals(Buffer.from(key.rawPublicKey())) && key.verify(payload, s.signature),
    );
  });
}
