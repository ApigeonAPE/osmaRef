import { describe, expect, it } from 'vitest';
import { computeSlotLabels, labelSlots, type MappoolSlot } from '@osmaref/contracts';

function slot(category: string, beatmapId = 1): MappoolSlot {
  return {
    category,
    beatmapId,
    beatmap: null,
    rulesetId: null,
    requiredMods: [],
    freemod: false,
  };
}

describe('computeSlotLabels & labelSlots', () => {
  it('drops the number when a category holds one beatmap', () => {
    expect(computeSlotLabels([slot('TB')])).toEqual(['TB']);
  });

  it('numbers categories with several beatmaps from one', () => {
    expect(computeSlotLabels([slot('NM', 1), slot('TB', 2), slot('NM', 3)])).toEqual([
      'NM1',
      'TB',
      'NM2',
    ]);
  });

  it('renumbers after a beatmap is removed', () => {
    const slots = [slot('NM', 1), slot('NM', 2)];
    expect(computeSlotLabels(slots)).toEqual(['NM1', 'NM2']);
    slots.splice(0, 1);
    expect(computeSlotLabels(slots)).toEqual(['NM']);
  });

  it('uses the trimmed upper-case category', () => {
    const slots = [slot(' hd ', 1), slot('HD', 2)];
    expect(computeSlotLabels(slots)).toEqual(['HD1', 'HD2']);
    expect(slots[0]?.category).toBe(' hd ');
  });

  it('blanks the label while the category is empty', () => {
    expect(computeSlotLabels([slot('')])).toEqual(['']);
  });

  it('keeps key-count categories intact', () => {
    expect(computeSlotLabels([slot('4K', 1), slot('4K', 2), slot('7K', 3)])).toEqual([
      '4K1',
      '4K2',
      '7K',
    ]);
  });

  it('attaches derived labels without mutating the source slots', () => {
    const slots = [slot('NM', 10), slot('NM', 11), slot('TB', 20)];
    const labeled = labelSlots(slots);
    expect(labeled.map((entry) => entry.label)).toEqual(['NM1', 'NM2', 'TB']);
    expect('label' in slots[0]!).toBe(false);
  });
});
