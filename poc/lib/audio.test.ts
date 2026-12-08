import { describe, expect, it } from 'vitest';
import { audioLevels } from './audio';

describe('audioLevels', () => {
  it('computes peak and RMS', () => {
    expect(audioLevels([0, 0.5, -1, 0.5])).toEqual({ peak: 1, rms: 0.6124 });
    expect(audioLevels([])).toEqual({ peak: 0, rms: 0 });
    expect(audioLevels(new Float32Array(100)).peak).toBe(0);
  });
});
