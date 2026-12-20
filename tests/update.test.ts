import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DesktopEventSchema,
  UpdateChannelSchema,
  UpdateStateSchema,
} from '@osmaref/contracts';
import { isNewerVersion } from '@osmaref/domain';
import {
  INITIAL_UPDATE_STATE,
  mergeInitialUpdateState,
  reduceUpdateState,
} from '../apps/desktop/src/renderer/src/update-state';

describe('isNewerVersion', () => {
  it('compares dotted versions by numeric segment', () => {
    expect(isNewerVersion('0.1.7', '0.1.6')).toBe(true);
    expect(isNewerVersion('0.1.6', '0.1.7')).toBe(false);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.6', '0.1.6')).toBe(false);
  });

  it('ignores the v prefix and pre-release or build suffixes', () => {
    expect(isNewerVersion('v0.1.7', '0.1.6')).toBe(true);
    expect(isNewerVersion('0.1.8-preview', '0.1.7')).toBe(true);
    expect(isNewerVersion('0.1.7+build.3', '0.1.7')).toBe(false);
    expect(isNewerVersion('v1.2.3-preview.4', '1.2.2')).toBe(true);
  });

  it('pads missing segments with zero', () => {
    expect(isNewerVersion('1.2', '1.1.9')).toBe(true);
    expect(isNewerVersion('1.0', '1.0.0')).toBe(false);
  });

  it('treats unparsable segments as zero', () => {
    expect(isNewerVersion('1.x.0', '1.0.0')).toBe(false);
  });
});

describe('update channel', () => {
  it('accepts release and preview only', () => {
    expect(UpdateChannelSchema.safeParse('release').success).toBe(true);
    expect(UpdateChannelSchema.safeParse('preview').success).toBe(true);
    expect(UpdateChannelSchema.safeParse('beta').success).toBe(false);
    expect(UpdateChannelSchema.safeParse('').success).toBe(false);
  });

  it('defaults to the release channel', () => {
    expect(DEFAULT_SETTINGS.updateChannel).toBe('release');
  });
});

describe('update state schema', () => {
  it('validates update state and update_state desktop events', () => {
    const state = {
      supported: true,
      mode: 'auto' as const,
      status: 'downloading' as const,
      update: { version: '0.9.0', size: 1024, notes: 'notes' },
      progress: { percent: 45, transferred: 460, total: 1024, bytesPerSecond: 100 },
    };
    expect(UpdateStateSchema.parse(state)).toEqual(state);
    expect(
      UpdateStateSchema.parse({
        ...state,
        mode: 'manual',
      }),
    ).toEqual({
      ...state,
      mode: 'manual',
    });
    expect(
      UpdateStateSchema.parse({
        supported: true,
        status: 'idle',
        update: null,
        progress: null,
      }).mode,
    ).toBe('auto');
    expect(DesktopEventSchema.parse({ type: 'update_state', state })).toEqual({
      type: 'update_state',
      state,
    });
    expect(
      UpdateStateSchema.safeParse({ ...state, mode: 'browser' }).success,
    ).toBe(false);
    expect(
      UpdateStateSchema.safeParse({ ...state, status: 'installing' }).success,
    ).toBe(false);
    expect(
      UpdateStateSchema.safeParse({
        ...state,
        progress: { ...state.progress, percent: 120 },
      }).success,
    ).toBe(false);
  });
});

describe('update state reducer', () => {
  it('tracks available, progress, downloaded and error recovery transitions', () => {
    const supported = { ...INITIAL_UPDATE_STATE, supported: true };
    const available = reduceUpdateState(supported, {
      type: 'update_available',
      version: '0.9.0',
      size: 2048,
      notes: '<p>Release notes</p>',
    });
    expect(available).toEqual({
      supported: true,
      mode: 'auto',
      status: 'available',
      update: { version: '0.9.0', size: 2048, notes: '<p>Release notes</p>' },
      progress: null,
    });

    const manualAvailable = reduceUpdateState(
      { ...INITIAL_UPDATE_STATE, supported: true, mode: 'manual' },
      {
        type: 'update_available',
        version: '0.9.0',
        size: 0,
        notes: '<p>Manual notes</p>',
      },
    );
    expect(manualAvailable).toEqual({
      supported: true,
      mode: 'manual',
      status: 'available',
      update: { version: '0.9.0', size: 0, notes: '<p>Manual notes</p>' },
      progress: null,
    });

    const downloading = reduceUpdateState(available, {
      type: 'update_progress',
      percent: 50,
      transferred: 1024,
      total: 2048,
      bytesPerSecond: 512,
    });
    expect(downloading.status).toBe('downloading');
    expect(downloading.progress?.percent).toBe(50);

    const recovered = reduceUpdateState(downloading, {
      type: 'update_error',
      message: 'network error',
    });
    expect(recovered).toEqual(available);

    const downloaded = reduceUpdateState(downloading, { type: 'update_downloaded' });
    expect(downloaded.status).toBe('downloaded');
    expect(downloaded.progress).toEqual({
      percent: 100,
      transferred: 2048,
      total: 2048,
      bytesPerSecond: 0,
    });

    const reannounced = reduceUpdateState(downloaded, {
      type: 'update_available',
      version: '0.9.0',
      size: 2048,
      notes: '<p>Release notes</p>',
    });
    expect(reannounced.status).toBe('downloaded');
    expect(reannounced.progress).toEqual(downloaded.progress);

    const newer = reduceUpdateState(downloaded, {
      type: 'update_available',
      version: '1.0.0',
      size: 4096,
      notes: null,
    });
    expect(newer.status).toBe('available');
    expect(newer.progress).toBeNull();
  });

  it('keeps in-flight progress when initial snapshot resolves late', () => {
    const snapshot = {
      supported: true,
      mode: 'auto' as const,
      status: 'downloading' as const,
      update: { version: '0.9.0', size: 2048, notes: 'notes' },
      progress: { percent: 10, transferred: 200, total: 2048, bytesPerSecond: 100 },
    };
    const current = {
      ...INITIAL_UPDATE_STATE,
      status: 'downloading' as const,
      progress: { percent: 60, transferred: 1200, total: 2048, bytesPerSecond: 300 },
    };
    expect(mergeInitialUpdateState(snapshot, current)).toEqual({
      ...snapshot,
      progress: current.progress,
    });

    const idleCurrent = INITIAL_UPDATE_STATE;
    expect(mergeInitialUpdateState(snapshot, idleCurrent)).toEqual(snapshot);
  });
});
