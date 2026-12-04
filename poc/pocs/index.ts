import type { PocId } from '../lib/report';
import { poc1 } from './poc1';
import { poc2 } from './poc2';
import { poc3 } from './poc3';
import { poc4 } from './poc4';
import { poc5 } from './poc5';
import { poc6 } from './poc6';
import { poc7 } from './poc7';
import type { PocDefinition } from './types';

export const POCS: PocDefinition[] = [poc1, poc2, poc3, poc4, poc5, poc6, poc7];

/**
 * "Run all" order: the interactive PoCs (mic / sound) first while the user is at the screen,
 * then the long unattended PoC-2, then PoC-4 (which reuses PoC-2's Japanese passages).
 */
export const RUN_ALL_ORDER: PocId[] = ['poc1', 'poc3', 'poc5', 'poc6', 'poc7', 'poc2', 'poc4'];

/** Rough duration shown on screen (model already downloaded). */
export const ESTIMATES: Record<PocId, string> = {
  poc1: '1〜3 分',
  poc2: '既定設定で 10〜60 分（離席可。タブは前面のまま）',
  poc3: '2〜5 分（話す）',
  poc4: '数秒',
  poc5: '1 分（音が出る）',
  poc6: '1〜2 分（話す）',
  poc7: '2〜4 分（話す）',
};

export function orderForRunAll(selected: ReadonlySet<PocId>): PocId[] {
  return RUN_ALL_ORDER.filter((id) => selected.has(id));
}
