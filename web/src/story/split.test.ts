import { expect, it } from 'vitest';
import { splitSteps } from './split';

it('replays the two recorded attempts without deducting a rejected withdrawal', () => {
  expect(splitSteps.map(s => [s.balance, s.used])).toEqual([[500, 0], [440, 60], [440, 60]]);
  expect(splitSteps[1]!.hash).not.toBe(splitSteps[2]!.hash);
  expect(splitSteps[2]!.message).toContain('Blocked');
});
