import { describe, expect, it } from 'vitest';
import { defaultClim } from '../src/app/layers';

describe('default limits', () => {
  it('opens a value layer on -85 to -45 dB and a difference on -12 to 12 dB', () => {
    expect(defaultClim(undefined)).toEqual([-85, -45]);
    expect(defaultClim(4)).toEqual([-12, 12]);
  });
});
