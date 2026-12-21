import receipt from '../../../deployments/fractional-correction.json';

const units = (stroops: string) => Number(stroops) / 10_000_000;
const first = receipt.firstClawback;
const second = receipt.secondClawbackAttempt;
const limit = units(receipt.caseCapStroops);

export const splitSteps = [
  { label: 'Take 60', used: 0, balance: units(receipt.balanceBeforeStroops),
    message: 'Can two smaller withdrawals get past a limit of 100?', hash: '' },
  { label: 'Take another 60', used: units(first.usedAfterStroops), balance: units(first.balanceAfterStroops),
    message: 'Accepted. Only 40 left on this case.', hash: first.txHash },
  { label: 'Replay', used: units(second.usedAfterStroops), balance: units(second.balanceAfterStroops),
    message: 'Blocked. 60 + 60 would exceed 100. The balance stays at 440.', hash: second.failedTxHash },
];

export function mountSplit(panel: HTMLElement) {
  const button = panel.querySelector('button')!;
  const meter = panel.querySelector('progress')!;
  const status = panel.querySelector('output')!;
  const link = panel.querySelector('a')!;
  let index = 0;
  function show() {
    const step = splitSteps[index]!;
    meter.max = limit;
    meter.value = step.used;
    button.textContent = step.label;
    status.textContent = `Balance ${step.balance} · ${step.used}/${limit} used. ${step.message}`;
    link.hidden = !step.hash;
    if (step.hash) link.href = 'https://stellar.expert/explorer/testnet/tx/' + step.hash;
  }
  button.addEventListener('click', () => {
    index = (index + 1) % splitSteps.length;
    show();
  });
  show();
}
