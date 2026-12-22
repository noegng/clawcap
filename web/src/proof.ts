import repeat from '../../deployments/repeated-correction.json';
import { decimalToStroops, EXCEEDS_CASE_CAP_ERROR_CODE, STROOPS_PER_UNIT } from '../../scripts/lib/verify-core';
import {
  CHECK_NAMES,
  describeRejection,
  DRAIN_STROOPS,
  EXPECTED_HOLDER_AFTER_STROOPS,
  MULTISIG_CHECK_NAMES,
  OVER_CAP_STROOPS,
  REPLAY_STROOPS,
  runChecks,
  runMultisigChecks,
  type CheckOutcome,
  type LiveFacts,
} from './checks';
import {
  deployment,
  explorer,
  multisigComparison,
  NetworkError,
  partialCase,
  payment,
  proof,
  readCase,
  simulateClawback,
} from './stellar';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing #${id}`);
  }
  return node as T;
}

const short = (value: string, head = 6, tail = 6): string =>
  value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;

function formatUnits(stroops: bigint): string {
  const sign = stroops < 0n ? '-' : '';
  const abs = stroops < 0n ? -stroops : stroops;
  const whole = abs / STROOPS_PER_UNIT;
  const frac = (abs % STROOPS_PER_UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  return `${sign}${whole}${frac ? `.${frac}` : ''}`;
}

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

function setTag(cell: HTMLElement, tone: 'pass' | 'fail' | 'wait', label: string, detail?: string): void {
  const tag = document.createElement('span');
  tag.className = `tag ${tone}`;
  tag.textContent = label;
  cell.replaceChildren(tag);
  if (detail) {
    cell.append(` ${detail}`);
  }
}

// ---------- static recorded facts ----------

const caseLink = el<HTMLAnchorElement>('case-id');
caseLink.textContent = short(payment.caseIdHex, 8, 8);
caseLink.title = `${payment.caseIdHex} (open_case tx ${payment.openCase.txHash})`;
caseLink.href = explorer.tx(payment.openCase.txHash);

const PAYMENT_RECEIPTS: Record<string, string> = {
  earned: payment.payments[1]!.txHash,
  duplicate: payment.duplicatePayment.txHash,
  recovery: payment.recovery.txHash,
  repeat: payment.secondRecovery.failedTxHash,
  ticket: payment.secondTicket.failedTxHash,
};
for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-receipt]')) {
  a.href = explorer.tx(PAYMENT_RECEIPTS[a.dataset.receipt!]!);
}

el('rec-admin').textContent = short(payment.clawcapContractId);
el('rec-tx').replaceChildren(
  link(explorer.tx(payment.recovery.txHash), short(payment.recovery.txHash, 6, 4)),
  document.createElement('br'),
  '500 → 400',
);
const baselineLink = (): HTMLAnchorElement =>
  link(explorer.tx(proof.baselineAccept101TxHash), short(proof.baselineAccept101TxHash, 6, 4));
el('rec-baseline').replaceChildren(baselineLink());
el('rec-bypass').textContent = proof.rejectClassicBypassError;
const wrongRoleHashMatch = /[0-9a-f]{64}/i.exec(proof.rejectExecutorOpenCaseError);
if (wrongRoleHashMatch) {
  const hash = wrongRoleHashMatch[0];
  el('rec-wrong-role').replaceChildren(
    link(explorer.tx(hash), short(hash, 8, 4)),
    ' (failed on-chain)',
  );
} else {
  el('rec-wrong-role').textContent = proof.rejectExecutorOpenCaseError;
}
el('recorded-at').textContent = payment.recordedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

const recordedList = document.querySelector<HTMLUListElement>('.recorded');
if (recordedList) {
  const li = document.createElement('li');
  const tag = document.createElement('span');
  tag.className = 'tag pass';
  tag.textContent = 'CUMULATIVE CAP';
  const mono = document.createElement('span');
  mono.className = 'mono';
  mono.append(
    link(explorer.tx(partialCase.firstClawback.txHash), `60 accepted (${short(partialCase.firstClawback.txHash, 6, 4)})`),
    ' · ',
    link(
      explorer.tx(partialCase.secondClawbackAttempt.failedTxHash),
      `2nd 60 refused #11 (${short(partialCase.secondClawbackAttempt.failedTxHash, 6, 4)})`,
    ),
  );
  li.append(
    tag,
    ' On a separate cap-100 case (',
    partialCase.assetCode,
    ', 500 → 440, balance unchanged on 2nd 60) → ',
    mono,
  );
  recordedList.append(li);
}

const linkItems: [string, string, string][] = [
  ['ClawCap contract (PAYUSD)', explorer.contract(payment.clawcapContractId), payment.clawcapContractId],
  ['PAYUSD asset contract (SAC)', explorer.contract(payment.sacContractId), payment.sacContractId],
  ['Classic issuer account (PAYUSD)', explorer.account(payment.issuerPublicKey), payment.issuerPublicKey],
  ['Kofi (PAYUSD holder)', explorer.account(payment.holderPublicKey), payment.holderPublicKey],
  ['open_case tx (PAYUSD)', explorer.tx(payment.openCase.txHash), payment.openCase.txHash],
  ['500 · recorded failed tx (PAYUSD)', explorer.tx(payment.wholeBalance.failedTxHash), payment.wholeBalance.failedTxHash],
  ['ClawCap contract (earlier BONUSD run)', explorer.contract(deployment.clawcapContractId), deployment.clawcapContractId],
  ['101 · recorded failed tx (BONUSD)', explorer.tx(proof.failedTransactions.typo), proof.failedTransactions.typo],
  ['500 · recorded failed tx (BONUSD)', explorer.tx(proof.failedTransactions.drain), proof.failedTransactions.drain],
  ['+1 · recorded failed tx (BONUSD)', explorer.tx(proof.failedTransactions.replay), proof.failedTransactions.replay],
  ['Cumulative cap: 60 accepted (500 → 440, FRACUSD witness)', explorer.tx(partialCase.firstClawback.txHash), partialCase.firstClawback.txHash],
  ['Cumulative cap: 2nd 60 refused (#11, FRACUSD witness)', explorer.tx(partialCase.secondClawbackAttempt.failedTxHash), partialCase.secondClawbackAttempt.failedTxHash],
  ['Cumulative cap ClawCap contract (FRACUSD witness)', explorer.contract(partialCase.clawcapContractId), partialCase.clawcapContractId],
  ['2-of-2 repeat correction #1 (500 → 400 witness)', explorer.tx(repeat.receipts[0]!.hash), repeat.receipts[0]!.hash],
  ['2-of-2 repeat correction #2 (400 → 300 witness)', explorer.tx(repeat.receipts[1]!.hash), repeat.receipts[1]!.hash],
  ['2-of-2 multisig issuer (MSIGUSD witness)', explorer.account(multisigComparison.issuerPublicKey), multisigComparison.issuerPublicKey],
  ['2-of-2 101 clawback tx (MSIGUSD witness)', explorer.tx(multisigComparison.twoSignatures.txHash), multisigComparison.twoSignatures.txHash],
  ['Holder 399 balance (MSIGUSD witness)', explorer.account(multisigComparison.holderPublicKey), multisigComparison.holderPublicKey],
];
el('links').replaceChildren(
  ...linkItems.map(([label, href, id]) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = label;
    const a = link(href, short(id, 8, 8));
    a.className = 'mono';
    a.title = id;
    li.append(name, a);
    return li;
  }),
);

const checkRows = CHECK_NAMES.map((name) => {
  const li = document.createElement('li');
  const status = document.createElement('span');
  status.className = 'tag idle';
  status.textContent = '[ — ]';
  const body = document.createElement('div');
  const title = document.createElement('p');
  title.className = 'check-name';
  title.textContent = name;
  const detail = document.createElement('p');
  detail.className = 'check-detail mono';
  body.append(title, detail);
  li.append(status, body);
  return { li, status, detail };
});
el('checks').replaceChildren(...checkRows.map((row) => row.li));

// ---------- live verification ----------

const runButton = el<HTMLButtonElement>('run');
const banner = el('banner');

function renderCheck(index: number, result: CheckOutcome): void {
  const row = checkRows[index];
  if (!row) return;
  row.status.className = `tag ${result.status}`;
  row.status.textContent = result.status === 'pass' ? '[PASS]' : '[FAIL]';
  row.detail.textContent = result.detail;
}

function renderFacts(facts: LiveFacts): void {
  const balanceCell = el('live-balance');
  if (facts.holderBalanceStroops !== undefined) {
    const ok = facts.holderBalanceStroops === EXPECTED_HOLDER_AFTER_STROOPS;
    setTag(balanceCell, ok ? 'pass' : 'fail', ok ? 'VERIFIED' : 'MISMATCH', `${formatUnits(facts.holderBalanceStroops)} PAYUSD`);
  }
  if (facts.issuer) {
    const { locked, masterWeight, activeSignersCount } = facts.issuer;
    setTag(el('live-issuer'), locked ? 'pass' : 'fail', locked ? 'LOCKED' : 'NOT LOCKED');
    el('live-issuer').append(document.createElement('br'), `master_weight = ${masterWeight}`, document.createElement('br'), `active_signers = ${activeSignersCount}`);
  }
  if (facts.sacAdmin) {
    const ok = facts.sacAdmin === payment.clawcapContractId;
    setTag(el('live-admin'), ok ? 'pass' : 'fail', ok ? '= ClawCap' : 'OTHER', short(facts.sacAdmin));
  }
  if (facts.tx) {
    setTag(el('live-tx'), facts.tx.successful ? 'pass' : 'fail', facts.tx.successful ? 'CONFIRMED' : 'FAILED', `ledger ${facts.tx.ledger}`);
  }
}

function setMultisigCell(
  id: string,
  tone: 'pass' | 'fail' | 'wait',
  label: string,
  detail: string,
  links: Node[],
): void {
  const cell = el(id);
  setTag(cell, tone, label);
  cell.append(document.createElement('br'), detail, document.createElement('br'), ...links);
}

function renderMultisigResult(index: number, result: CheckOutcome): void {
  const isNetwork = result.status === 'fail' && result.network;
  if (index === 1) {
    const tone = result.status === 'pass' ? 'pass' : isNetwork ? 'wait' : 'fail';
    const label = result.status === 'pass' ? '2/2 VERIFIED' : isNetwork ? 'NO SIGNAL' : 'MISMATCH';
    setMultisigCell('msig-live-1sig', tone, label, result.detail, [
      link(
        explorer.account(multisigComparison.issuerPublicKey),
        `issuer ${short(multisigComparison.issuerPublicKey, 6, 4)} ↗`,
      ),
    ]);
  } else if (index === 2) {
    const tone = result.status === 'pass' ? 'fail' : 'wait';
    const label = result.status === 'pass' ? 'CONFIRMED (101 TAKEN)' : isNetwork ? 'NO SIGNAL' : 'MISMATCH';
    setMultisigCell('msig-live-2sig', tone, label, result.detail, [
      link(
        explorer.tx(multisigComparison.twoSignatures.txHash),
        `tx ${short(multisigComparison.twoSignatures.txHash, 6, 4)} ↗`,
      ),
      document.createTextNode(' · '),
      link(explorer.account(multisigComparison.holderPublicKey), 'holder 399 ↗'),
    ]);
  } else if (index === 3) {
    const tone = result.status === 'pass' ? 'pass' : isNetwork ? 'wait' : 'fail';
    const label = result.status === 'pass' ? 'REFUSED (#11)' : isNetwork ? 'NO SIGNAL' : 'MISMATCH';
    setMultisigCell('msig-live-clawcap', tone, label, result.detail, [
      link(
        explorer.tx(multisigComparison.clawcapReference.failedTxHash),
        `failed tx ${short(multisigComparison.clawcapReference.failedTxHash, 6, 4)} ↗`,
      ),
    ]);
  }
}

async function refreshCase(): Promise<void> {
  const foot = el('cap-foot');
  try {
    const live = await readCase();
    const ratio = live.cap > 0n ? Math.min(Number((live.used * 1000n) / live.cap) / 1000, 1) : 0;
    const spent = live.used >= live.cap;
    el('cap-figure').textContent = spent
      ? `${formatUnits(live.used)} / ${formatUnits(live.cap)} recovered once & burned`
      : `${formatUnits(live.used)} / ${formatUnits(live.cap)} recovered`;
    el('dup-fill').style.transform = `scaleX(${ratio})`;
    const ledgersLeft = live.expiryLedger - live.latestLedger;
    foot.textContent =
      ledgersLeft >= 0
        ? `Live · ledger ${live.latestLedger} · case expires at ledger ${live.expiryLedger} (${ledgersLeft} ledgers left)`
        : `Live · ledger ${live.latestLedger} · case expired at ledger ${live.expiryLedger}`;
    foot.classList.toggle('warn', ledgersLeft < 0);
  } catch (err) {
    foot.textContent = `Could not read the case: ${err instanceof Error ? err.message : String(err)}`;
    foot.classList.add('warn');
    if (err instanceof NetworkError) throw err;
  }
}

async function runVerification(): Promise<void> {
  runButton.disabled = true;
  banner.hidden = true;
  const summary = el('audit-summary');
  summary.textContent = 'Reading testnet…';
  summary.className = 'panel-sub';
  for (const row of checkRows) {
    row.status.className = 'tag wait';
    row.status.textContent = '[ … ]';
    row.detail.textContent = '';
  }

  const facts: LiveFacts = {};
  const results: CheckOutcome[] = [];
  const msigResults: CheckOutcome[] = [];
  const msigSummary = el('msig-summary');
  msigSummary.textContent = `Reading testnet…`;
  msigSummary.className = 'mono panel-sub-inline';
  let caseNetworkError = false;

  await Promise.all([
    runChecks(facts, (index, result) => {
      results[index] = result;
      renderCheck(index, result);
      renderFacts(facts);
    }),
    runMultisigChecks((index, result) => {
      msigResults[index] = result;
      renderMultisigResult(index, result);
    }),
    refreshCase().catch(() => {
      caseNetworkError = true;
    }),
  ]);

  const passed = results.filter((r) => r.status === 'pass').length;
  const msigPassed = msigResults.filter((r) => r.status === 'pass').length;
  const networkFailures =
    results.some((r) => r.status === 'fail' && r.network) ||
    msigResults.some((r) => r.status === 'fail' && r.network) ||
    caseNetworkError;
  summary.textContent = passed === CHECK_NAMES.length ? 'Recovery and issuer policy verified' : 'Review the recovery evidence';
  summary.className = `panel-sub ${passed === CHECK_NAMES.length ? 'ok' : 'bad'}`;
  msigSummary.textContent = msigPassed === MULTISIG_CHECK_NAMES.length ? 'Signatures and balance verified' : 'Review the multisig evidence';
  msigSummary.className = `mono panel-sub-inline ${msigPassed === MULTISIG_CHECK_NAMES.length ? 'ok' : 'bad'}`;

  if (networkFailures) {
    el('banner-text').textContent =
      'Some Stellar testnet endpoints could not be reached. Missing results are not refusals. Check your connection and retry.';
    banner.hidden = false;
  }
  runButton.disabled = false;
}

runButton.addEventListener('click', () => void runVerification());
el('retry').addEventListener('click', () => void runVerification());
el<HTMLButtonElement>('jump-to-sim').addEventListener('click', () => {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  el('sim').scrollIntoView({ behavior, block: 'start' });
  document.querySelector<HTMLButtonElement>('[data-attack="repeat"]')?.focus({ preventScroll: true });
});

// ---------- simulator ----------

const journal = el('journal-body');
const simError = el('sim-error');
const simButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.sim button'));

const REPEAT_100_STROOPS = 1_000_000_000n;

const ATTACKS = {
  repeat: { label: 'Take 100 again', stroops: REPEAT_100_STROOPS },
  drain: { label: 'Drain all 500', stroops: DRAIN_STROOPS },
  typo: { label: '101 (1% typo)', stroops: OVER_CAP_STROOPS },
  replay: { label: '+1 replay', stroops: REPLAY_STROOPS },
} as const;
type AttackName = keyof typeof ATTACKS;
const isAttack = (name: string | undefined): name is AttackName => name !== undefined && name in ATTACKS;

/** Recorded contrast for a repeated 100 withdrawal on a separate 2-of-2 witness issuer. */
function repeatWitnessContrast(): HTMLElement {
  const second = repeat.receipts[1]!;
  const note = document.createElement('span');
  note.className = 'contrast';
  note.append(
    'Recorded witness (without ClawCap): a second 2-of-2 withdrawal of 100 succeeded (400 → 300) · ',
    link(explorer.tx(second.hash), short(second.hash, 6, 4)),
  );
  return note;
}

/** The same 101 on separate witness assets (2-of-2 MSIGUSD and single-key UNCAPUSD): shown beside the live refusal. */
function baselineContrast(): HTMLElement {
  const note = document.createElement('span');
  note.className = 'contrast';
  note.append(
    'Separate witnesses: 2-of-2 multisig (MSIGUSD) took 101 (500 → 399) · ',
    link(explorer.tx(multisigComparison.twoSignatures.txHash), short(multisigComparison.twoSignatures.txHash, 6, 4)),
    ' · plain single-key (UNCAPUSD) took 101 · ',
    baselineLink(),
  );
  return note;
}

interface Attempt {
  stroops: bigint;
  label: string;
  /** Defaults to Kofi's spent case. */
  record?: typeof partialCase;
  /** Whether the remaining cap covers this amount. */
  fits?: boolean;
}

/** Only the cap refusal counts as a block: an expired case or a reset testnet proves nothing about the cap. */
function showVerdict(cell: HTMLElement, sim: Awaited<ReturnType<typeof simulateClawback>>, fits: boolean): void {
  if (sim.ok) {
    setTag(cell, fits ? 'pass' : 'fail', 'ACCEPTED', fits ? 'within the cap · simulation only' : 'unexpected · simulation only');
  } else if (sim.code === EXCEEDS_CASE_CAP_ERROR_CODE && !fits) {
    setTag(cell, 'pass', 'BLOCKED', `· ${describeRejection(sim)}`);
  } else {
    setTag(cell, 'wait', 'NOT A CAP REFUSAL', `· ${describeRejection(sim)}`);
  }
}

async function attempt({ stroops, label, record, fits = false }: Attempt): Promise<void> {
  simError.hidden = true;
  simButtons.forEach((b) => (b.disabled = true));
  const row = document.createElement('tr');
  const cells = Array.from({ length: 3 }, () => document.createElement('td'));
  cells[0]!.className = 'mono';
  cells[0]!.textContent = label;
  setTag(cells[1]!, 'wait', 'SIMULATING…');
  cells[2]!.className = 'mono';
  row.append(...cells);
  journal.querySelector('.empty')?.remove();
  journal.prepend(row);

  try {
    const sim = await simulateClawback(stroops, record);
    showVerdict(cells[1]!, sim, fits);
    if (!record && stroops === REPEAT_100_STROOPS) cells[1]!.append(repeatWitnessContrast());
    if (!record && stroops === OVER_CAP_STROOPS) cells[1]!.append(baselineContrast());
    cells[2]!.textContent = `${sim.latestLedger} · ${sim.latencyMs} ms`;
  } catch (err) {
    setTag(cells[1]!, 'wait', 'NO ANSWER', err instanceof Error ? err.message : String(err));
    cells[2]!.textContent = '—';
  } finally {
    simButtons.forEach((b) => (b.disabled = false));
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-attack]')) {
  const name = button.dataset.attack;
  if (!isAttack(name)) continue;
  const { label, stroops } = ATTACKS[name];
  button.addEventListener('click', () => void attempt({ stroops, label }));
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-partial]')) {
  const units = Number(button.dataset.partial);
  button.addEventListener('click', () =>
    void attempt({
      stroops: BigInt(units) * STROOPS_PER_UNIT,
      label: `${units} on the open case`,
      record: partialCase,
      fits: units <= 40,
    }),
  );
}

el<HTMLFormElement>('sim-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const raw = el<HTMLInputElement>('sim-amount').value.trim();
  let stroops: bigint;
  try {
    stroops = decimalToStroops(raw);
  } catch {
    simError.textContent = 'Enter a positive amount in PAYUSD, up to 7 decimals (e.g. 0.5 or 250).';
    simError.hidden = false;
    return;
  }
  // Zero is sent as-is: the contract answers #4 InvalidAmount.
  void attempt({ stroops, label: `${formatUnits(stroops)} PAYUSD` });
});

let started = false;

/** Runs the live checks the first time the proof view is opened. */
export function startProof(): void {
  if (started) return;
  started = true;
  void runVerification();
}
