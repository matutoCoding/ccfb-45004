/** 中文标签与配色。 */

import type { CellState, GrainSize, Alteration, RockStrength } from '../core/types';

export function stateLabel(s: CellState): { text: string; cls: string } {
  switch (s) {
    case 'core':
      return { text: '完整', cls: 'ok' };
    case 'noground':
      return { text: '缺芯', cls: 'bad' };
    case 'rubble':
      return { text: '破碎', cls: 'warn' };
    case 'gap':
      return { text: '空箱', cls: 'warn' };
    case 'recut':
      return { text: '补取', cls: 'accent' };
    default:
      return { text: String(s), cls: '' };
  }
}

export const GRAIN_LABEL: Record<GrainSize, string> = {
  clay: '泥质',
  silt: '粉砂',
  sand: '砂',
  gravel: '砾/晶',
  breccia: '角砾',
};

export const ALTER_LABEL: Record<Alteration, string> = {
  none: '无',
  weak: '弱',
  moderate: '中等',
  strong: '强',
};

export const STRENGTH_LABEL: Record<RockStrength, string> = {
  very_weak: '极软',
  weak: '软',
  moderate: '中等',
  strong: '硬',
  very_strong: '坚硬',
};

export const KIND_LABEL: Record<string, string> = {
  joint: '节理',
  bedding: '层面',
  shear: '剪切',
  broken: '破碎带',
};

export function rqdClass(v: number): string {
  if (v >= 90) return 'ok';
  if (v >= 75) return '';
  if (v >= 50) return 'warn';
  return 'bad';
}

export function rqdGrade(v: number): string {
  if (v >= 90) return 'I';
  if (v >= 75) return 'II';
  if (v >= 50) return 'III';
  if (v >= 25) return 'IV';
  return 'V';
}
