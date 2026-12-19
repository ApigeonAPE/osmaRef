import { describe, expect, it } from 'vitest';
import { computeSlotLabels } from '@osmaref/contracts';
import { parseMappoolTable } from '../apps/desktop/src/renderer/src/mappool-paste';

const GOOGLE_SHEET_SAMPLE = `"Grand Finals\t2840685\tFreemod\tAC\t1\t\t\tRC
Grand Finals\t4242535\tFreemod\tAC\t2\t\t\tLN
Grand Finals\t4621573\tFreemod\tAC\t3\t\t\tHB
Grand Finals\t4545255\tFreemod\tRC\t1\t\t\t7
Grand Finals\t3181691\tFreemod\tRC\t2\t\t\t7+他耐耐
Grand Finals\t4750475\tFreemod\tRC\t3\t\t\t7
Grand Finals\t5881767\tFreemod\tRC\t4\t\t\t7
Grand Finals\t1281033\tFreemod\tRC\t5\t\t\t谁能绷住
Grand Finals\t2856150\tFreemod\tRC\t6\t\t\t7+
Grand Finals\t4031878\tFreemod\tLN\t1\t\t\t
Grand Finals\t4853515\tFreemod\tLN\t2\t\t\t
Grand Finals\t5730659\tFreemod\tLN\t3\t\t\t
Grand Finals\t5224161\tFreemod\tHB\t1\t\t\t
Grand Finals\t3400503\tFreemod\tHB\t2\t\t\t
Grand Finals\t4266321\tFreemod\tSV\t1\t\t\tcustom
Grand Finals\t5965244\tFreemod\tSV\t2\t\t\t
Grand Finals\t5826030\tFreemod\tTB\t\t\t\t"`;

describe('parseMappoolTable', () => {
  it('parses the Google Sheet sample with outer quotes and trailing notes', () => {
    const rows = parseMappoolTable(GOOGLE_SHEET_SAMPLE, 'stable');
    expect(rows).toHaveLength(17);

    const labels = computeSlotLabels(rows);
    const labeled = rows.map((row, index) => ({
      ...row,
      label: labels[index]!,
      beatmap: null,
      rulesetId: null,
    }));

    expect(labeled[0]).toMatchObject({
      label: 'AC1',
      category: 'AC',
      beatmapId: 2840685,
      freemod: true,
      freestyle: false,
      requiredMods: [],
    });
    expect(labeled[8]).toMatchObject({
      label: 'RC6',
      category: 'RC',
      beatmapId: 2856150,
      freemod: true,
    });
    expect(labeled[16]).toMatchObject({
      label: 'TB',
      category: 'TB',
      beatmapId: 5826030,
      freemod: true,
    });
  });

  it('maps Freemod to freestyle on lazer', () => {
    const rows = parseMappoolTable('Grand Finals\t2840685\tFreemod\tAC\t1', 'lazer');
    expect(rows).toEqual([
      {
        beatmapId: 2840685,
        category: 'AC',
        requiredMods: [],
        allowedMods: [],
        freemod: false,
        freestyle: true,
      },
    ]);
  });

  it('handles partial columns, beatmap URLs, combined slot labels and packed mods', () => {
    const input = [
      'Slot\tBeatmap\tMods',
      'NM1\thttps://osu.ppy.sh/b/2840685',
      'HD2\t4242535\tHDHR',
      '4K1\thttps://osu.ppy.sh/beatmapsets/100#mania/4621573\tNF + DT',
      '4545255',
      'TB\t5826030',
    ].join('\n');

    const rows = parseMappoolTable(input, 'stable');
    expect(rows).toEqual([
      {
        beatmapId: 2840685,
        category: 'NM',
        requiredMods: [],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 4242535,
        category: 'HD',
        requiredMods: ['HD', 'HR'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 4621573,
        category: '4K',
        requiredMods: ['NF', 'DT'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 4545255,
        category: '',
        requiredMods: [],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 5826030,
        category: 'TB',
        requiredMods: [],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
    ]);
  });

  it('preserves per-cell quotes in standard quoted CSV and TSV tables', () => {
    const csv = ['"NM1","123456","HD"', '"HD1","234567","HR"'].join('\n');
    expect(parseMappoolTable(csv, 'stable')).toEqual([
      {
        beatmapId: 123456,
        category: 'NM',
        requiredMods: ['HD'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 234567,
        category: 'HD',
        requiredMods: ['HR'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
    ]);

    const tsv = ['"NM1"\t"123456"\t"NM"', '"HR1"\t"345678"\t"HR"'].join('\n');
    expect(parseMappoolTable(tsv, 'stable')).toEqual([
      {
        beatmapId: 123456,
        category: 'NM',
        requiredMods: [],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
      {
        beatmapId: 345678,
        category: 'HR',
        requiredMods: ['HR'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
    ]);

    const singleLine = '"NM1","123456","HD"';
    expect(parseMappoolTable(singleLine, 'stable')).toEqual([
      {
        beatmapId: 123456,
        category: 'NM',
        requiredMods: ['HD'],
        allowedMods: [],
        freemod: false,
        freestyle: false,
      },
    ]);
  });
});
