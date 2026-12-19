import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_WIN_BY_RULE,
  DEFAULT_SETTINGS,
  RoomSnapshotSchema,
  createEmptyTournament,
  deriveBestOf,
  labelSlots,
  winBySnapshot,
  type DesktopEvent,
  type MatchSession,
  type Tournament,
} from '@osmaref/contracts';
import {
  applyAction,
  createSession,
  diffSessionConfig,
  recordResult,
  setFirstTeams,
  syncSessionConfig,
} from '@osmaref/domain';
import { ConnectionManager } from '../apps/desktop/src/main/connections';
import { createAppStore } from '../apps/desktop/src/main/store';
import type { SettingsStore } from '../apps/desktop/src/main/settings';
import type { ServerClient } from '../apps/desktop/src/main/server-client';
import type { AppLogger } from '../apps/desktop/src/main/logger';
import { WinByStore } from '../apps/desktop/src/main/winby-store';

function makeTournament(): Tournament {
  const tournament = createEmptyTournament('Sync Cup');
  tournament.teams = [
    {
      id: 0,
      name: 'Alpha',
      captainUserId: 1001,
      members: [{ userId: 1001, username: 'AlphaCap' }],
      seed: 1,
    },
    {
      id: 1,
      name: 'Beta',
      captainUserId: 2001,
      members: [{ userId: 2001, username: 'BetaCap' }],
      seed: 2,
    },
    {
      id: 2,
      name: 'Gamma',
      captainUserId: 3001,
      members: [{ userId: 3001, username: 'GammaCap' }],
      seed: 3,
    },
  ];
  const stage = tournament.stages[0]!;
  stage.flow = {
    phases: [
      { action: 'ban', countPerTeam: 1, order: 'abab' },
      { action: 'pick', countPerTeam: 2, order: 'abab' },
    ],
    triggers: [],
  };
  stage.slots = [
    {
      category: 'NM',
      beatmapId: 1111,
      rulesetId: 0,
      requiredMods: [],
      freemod: false,
      beatmap: null,
    },
    {
      category: 'NM',
      beatmapId: 2222,
      rulesetId: 0,
      requiredMods: [],
      freemod: false,
      beatmap: null,
    },
    {
      category: 'NM',
      beatmapId: 3333,
      rulesetId: 0,
      requiredMods: [],
      freemod: false,
      beatmap: null,
    },
  ];
  stage.matches = [
    {
      type: 'match',
      id: 'match00a',
      groupId: null,
      refereeIds: [],
      scheduledAt: '2026-01-02T12:00:00.000Z',
      result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
      teamRedId: 0,
      teamBlueId: 1,
      roomMode: 'team_versus',
    },
    {
      type: 'match',
      id: 'match00b',
      groupId: null,
      refereeIds: [],
      scheduledAt: '2026-01-02T13:00:00.000Z',
      result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
      teamRedId: 1,
      teamBlueId: 2,
      roomMode: 'team_versus',
    },
  ];
  return tournament;
}

function makeOpenSession(tournament: Tournament): MatchSession {
  const stage = tournament.stages[0]!;
  const match = stage.matches[0]!;
  const session = createSession(
    {
      id: 'sess_sync',
      tournamentId: tournament.id,
      matchId: match.id,
      matchName: 'Alpha vs Beta',
      matchKind: 'match',
      participantIds: ['0', '1'],
      teamOneId: '0',
      teamTwoId: '1',
      tournamentRevision: tournament.revision,
      rulesetId: 0,
      matchType: 'team_versus',
      transport: 'irc',
      bestOf: deriveBestOf(stage.flow),
      configSnapshot: structuredClone(tournament),
      winBy: winBySnapshot(BUILTIN_WIN_BY_RULE),
      firstTeamsSet: false,
      now: '2026-01-01T00:00:00.000Z',
    },
    stage.flow,
  );
  return { ...session, roomId: '900', roomName: 'SC: (Alpha) vs (Beta)' };
}

async function setupManager() {
  const dir = mkdtempSync(join(tmpdir(), 'osmaref-sync-config-'));
  const store = await createAppStore(dir);
  const events: DesktopEvent[] = [];
  const settings = { get: () => DEFAULT_SETTINGS } as unknown as SettingsStore;
  const server = {
    status: async () => ({ authenticated: false, userId: null, username: null, expiresAt: null }),
    getAccessToken: async () => null,
  } as unknown as ServerClient;
  const logger = { runtime: () => undefined, diagnostic: () => undefined } as unknown as AppLogger;
  const winby = new WinByStore(dir);
  const manager = new ConnectionManager({
    store,
    settings,
    winby,
    server,
    logger,
    emit: (event) => {
      events.push(event);
    },
  });
  return { dir, store, winby, manager, events };
}

describe('session config diff and sync (domain)', () => {
  it('ignores match result edits and unrelated match changes', () => {
    const tournament = makeTournament();
    const session = makeOpenSession(tournament);

    const updated = structuredClone(tournament);
    updated.revision += 3;
    updated.stages[0]!.matches[0]!.result.roomIds = [900];
    updated.stages[0]!.matches[0]!.result.activeRoomId = 900;
    if (updated.stages[0]!.matches[1]!.type === 'match') {
      updated.stages[0]!.matches[1]!.result.scoreRed = 3;
    }
    updated.teams[2]!.name = 'Gamma Renamed';

    const diff = diffSessionConfig(session, updated);
    expect(diff.hasChanges).toBe(false);
    expect(diff.changedSections).toEqual([]);
    expect(diff.blockingReasons).toEqual([]);
  });

  it('detects changes across tournament, teams, mappool, flow, winBy, automation and match', () => {
    const tournament = makeTournament();
    const session = makeOpenSession(tournament);

    const updated = structuredClone(tournament);
    updated.teamSize = 2;
    updated.teams[0]!.members.push({ userId: 1002, username: 'AlphaSub' });
    updated.stages[0]!.slots[0]!.beatmapId = 9999;
    updated.stages[0]!.flow!.phases[1]!.countPerTeam = 3;
    updated.stages[0]!.winByRuleId = 'winby_custom';
    updated.automation.match_finished = [{ type: 'chat', template: 'GG!' }];
    updated.stages[0]!.name = 'Quarterfinals';

    const diff = diffSessionConfig(session, updated);
    expect(diff.hasChanges).toBe(true);
    expect(diff.blockingReasons).toEqual([]);
    expect(diff.changedSections).toEqual([
      'tournament',
      'teams',
      'mappool',
      'flow',
      'winBy',
      'automation',
      'match',
    ]);
  });

  it('blocks structural conflicts (platform, match type, teams after start)', () => {
    const tournament = makeTournament();
    const session = makeOpenSession(tournament);

    const wrongPlatform = structuredClone(tournament);
    wrongPlatform.platform = 'lazer';
    expect(diffSessionConfig(session, wrongPlatform).blockingReasons).toContain(
      'platform cannot be changed for an open room',
    );

    const wrongType = structuredClone(tournament);
    wrongType.stages[0]!.matches[0] = {
      type: 'lobby',
      id: 'match00a',
      groupId: null,
      refereeIds: [],
      scheduledAt: '2026-01-02T12:00:00.000Z',
      result: { roomIds: [], activeRoomId: null, beatmaps: [] },
      teamIds: [0, 1],
      roomMode: 'head_to_head',
    };
    expect(diffSessionConfig(session, wrongType).blockingReasons).toContain(
      'match type cannot be changed for an open room',
    );

    // Changing teams before any actions is allowed.
    const changedTeams = structuredClone(tournament);
    if (changedTeams.stages[0]!.matches[0]!.type === 'match') {
      changedTeams.stages[0]!.matches[0]!.teamBlueId = 2;
    }
    expect(diffSessionConfig(session, changedTeams).blockingReasons).toEqual([]);

    // Changing teams after an action is blocked.
    const started = applyAction(session, {
      kind: 'ban',
      teamId: '0',
      slotLabel: 'NM1',
      beatmapId: 1111,
      byUserId: null,
      at: '2026-01-01T00:01:00.000Z',
    });
    expect(diffSessionConfig(started, changedTeams).blockingReasons).toContain(
      'teams cannot be changed after the match has started',
    );
    expect(() =>
      syncSessionConfig(started, changedTeams, session.winBy, '2026-01-01T00:02:00.000Z'),
    ).toThrow(/teams cannot be changed/);
  });

  it('merges flow expansion mid-match while preserving consumed actions and first-team sides', () => {
    const tournament = makeTournament();
    let session = makeOpenSession(tournament);
    // Assign team_two (Beta) first for both phases.
    session = setFirstTeams(session, [
      { stepId: 'phase:0', teamId: '1' },
      { stepId: 'phase:1', teamId: '1' },
    ]);
    // Consume both bans and first pick (cursor -> 3), currently playing NM3.
    session = applyAction(session, {
      kind: 'ban',
      teamId: '1',
      slotLabel: 'NM1',
      beatmapId: 1111,
      byUserId: null,
      at: '2026-01-01T00:01:00.000Z',
    });
    session = applyAction(session, {
      kind: 'ban',
      teamId: '0',
      slotLabel: 'NM2',
      beatmapId: 2222,
      byUserId: null,
      at: '2026-01-01T00:02:00.000Z',
    });
    session = applyAction(session, {
      kind: 'pick',
      teamId: '1',
      slotLabel: 'NM3',
      beatmapId: 3333,
      byUserId: null,
      at: '2026-01-01T00:03:00.000Z',
    });

    // Expand pick phase from 2 per team (BO5) to 3 per team (BO7).
    const updated = structuredClone(tournament);
    updated.stages[0]!.flow!.phases[1]!.countPerTeam = 3;

    const synced = syncSessionConfig(session, updated, session.winBy, '2026-01-01T00:04:00.000Z');
    expect(synced.bestOf).toBe(7);
    expect(synced.cursor).toBe(3);
    expect(synced.phase).toBe('playing');
    expect(synced.currentSlotLabel).toBe('NM3');
    expect(synced.firstTeamsSet).toBe(true);
    // Consumed prefix stays untouched; remaining picks start with team_one (next after team_two's pick).
    expect(synced.queue).toHaveLength(8);
    expect(synced.queue.slice(0, 3)).toEqual(session.queue.slice(0, 3));
    expect(synced.queue.slice(3).map((entry) => `${entry.kind}:${entry.side}`)).toEqual([
      'pick:team_one',
      'pick:team_two',
      'pick:team_one',
      'pick:team_two',
      'pick:team_one',
    ]);
  });

  it('reopens a finished open room when bestOf increases and finishes immediately when bestOf shrinks', () => {
    const tournament = makeTournament();
    tournament.stages[0]!.flow = {
      phases: [{ action: 'pick', countPerTeam: 1, order: 'abab' }],
      triggers: [],
    };
    let session = makeOpenSession(tournament);
    session = setFirstTeams(session, [{ stepId: 'phase:0', teamId: '0' }]);
    session = applyAction(session, {
      kind: 'pick',
      teamId: '0',
      slotLabel: 'NM1',
      beatmapId: 1111,
      byUserId: null,
      at: '2026-01-01T00:01:00.000Z',
    });
    session = recordResult(session, {
      id: 'NM1:1',
      slotLabel: 'NM1',
      beatmapId: 1111,
      scores: [],
      winner: 'team_one',
      teamMapScores: { team_one: 1, team_two: 0 },
      source: 'skip',
      recordedAt: '2026-01-01T00:02:00.000Z',
      winByRuleId: null,
      needsReview: false,
    });
    session = applyAction(session, {
      kind: 'pick',
      teamId: '1',
      slotLabel: 'NM2',
      beatmapId: 2222,
      byUserId: null,
      at: '2026-01-01T00:03:00.000Z',
    });
    session = recordResult(session, {
      id: 'NM2:2',
      slotLabel: 'NM2',
      beatmapId: 2222,
      scores: [],
      winner: 'team_one',
      teamMapScores: { team_one: 1, team_two: 0 },
      source: 'skip',
      recordedAt: '2026-01-01T00:04:00.000Z',
      winByRuleId: null,
      needsReview: false,
    });
    session = { ...session, committedAt: '2026-01-01T00:04:30.000Z' };
    expect(session.status).toBe('finished');

    // Increase BO3 -> BO5: finished open room resumes active and clears committedAt.
    const toBo5 = structuredClone(tournament);
    toBo5.stages[0]!.flow!.phases[0]!.countPerTeam = 2;
    const resumed = syncSessionConfig(session, toBo5, session.winBy, '2026-01-01T00:05:00.000Z');
    expect(resumed.status).toBe('active');
    expect(resumed.phase).toBe('pick');
    expect(resumed.committedAt).toBeNull();
    expect(resumed.wins).toEqual({ team_one: 2, team_two: 0 });

    // Shrink BO5 -> BO3 again: immediately becomes finished.
    const finishedAgain = syncSessionConfig(
      resumed,
      tournament,
      resumed.winBy,
      '2026-01-01T00:06:00.000Z',
    );
    expect(finishedAgain.status).toBe('finished');
    expect(finishedAgain.phase).toBe('finished');
  });

  it('syncs lobby participant list and updates team names without touching flow', () => {
    const tournament = makeTournament();
    tournament.stages[0]!.matches = [
      {
        type: 'lobby',
        id: 'mobby001',
        groupId: null,
        refereeIds: [],
        scheduledAt: '2026-01-02T12:00:00.000Z',
        result: { roomIds: [], activeRoomId: null, beatmaps: [] },
        teamIds: [0, 1],
        roomMode: 'head_to_head',
      },
    ];
    const lobbySession = {
      ...createSession(
        {
          id: 'sess_lobby',
          tournamentId: tournament.id,
          matchId: 'mobby001',
          matchName: 'Stage 1 Lobby',
          matchKind: 'lobby',
          participantIds: ['0', '1'],
          teamOneId: '0',
          teamTwoId: '1',
          tournamentRevision: tournament.revision,
          rulesetId: 0,
          matchType: 'head_to_head',
          transport: 'irc',
          bestOf: 5,
          configSnapshot: structuredClone(tournament),
          winBy: null,
          firstTeamsSet: false,
          now: '2026-01-01T00:00:00.000Z',
        },
        null,
      ),
      roomId: '901',
      roomName: 'SC: (Lobby) vs (#1)',
    };

    const updated = structuredClone(tournament);
    updated.stages[0]!.name = 'Qualifiers';
    if (updated.stages[0]!.matches[0]!.type === 'lobby') {
      updated.stages[0]!.matches[0]!.teamIds = [0, 1, 2];
    }

    const diff = diffSessionConfig(lobbySession, updated);
    expect(diff.hasChanges).toBe(true);
    expect(diff.changedSections).toEqual(['teams', 'match']);

    const synced = syncSessionConfig(lobbySession, updated, null, '2026-01-01T00:05:00.000Z');
    expect(synced.participantIds).toEqual(['0', '1', '2']);
    expect(synced.matchName).toBe('Qualifiers Lobby');
  });

  it('prunes removed score triggers while preserving active trigger counts', () => {
    const tournament = makeTournament();
    tournament.stages[0]!.flow!.triggers = [
      { subject: 'red', threshold: 1, grantTo: 'opponent', action: 'ban', count: 1, repeatEvery: 0 },
      { subject: 'blue', threshold: 1, grantTo: 'opponent', action: 'ban', count: 1, repeatEvery: 0 },
    ];
    let session = makeOpenSession(tournament);
    session = {
      ...session,
      cursor: 1,
      triggerCounts: { '0': 1, '1': 1 },
      queue: [
        session.queue[0]!,
        {
          id: `${session.id}:trigger:0:0:1`,
          stepId: 'trigger:0',
          grantedByResultId: 'r1',
          kind: 'ban',
          side: 'team_two',
          index: 1,
          count: 1,
        },
        {
          id: `${session.id}:trigger:1:0:1`,
          stepId: 'trigger:1',
          grantedByResultId: 'r2',
          kind: 'ban',
          side: 'team_one',
          index: 1,
          count: 1,
        },
        ...session.queue.slice(1),
      ],
    };

    const updated = structuredClone(tournament);
    updated.stages[0]!.flow!.triggers = [tournament.stages[0]!.flow!.triggers[0]!];

    const synced = syncSessionConfig(session, updated, session.winBy, '2026-01-01T00:05:00.000Z');
    expect(synced.triggerCounts).toEqual({ '0': 1 });
    expect(synced.flowTriggers).toHaveLength(1);
    expect(synced.flowTriggers[0]?.subject).toBe('red');
    expect(synced.queue.some((item) => item.stepId === 'trigger:0')).toBe(true);
    expect(synced.queue.some((item) => item.stepId === 'trigger:1')).toBe(false);
  });

  it('maps duplicate triggers to distinct indices and keeps consumed trigger counts consistent', () => {
    const tournament = makeTournament();
    const trigger = { subject: 'red' as const, threshold: 1, grantTo: 'opponent' as const, action: 'ban' as const, count: 1, repeatEvery: 0 };
    tournament.stages[0]!.flow!.triggers = [trigger, { ...trigger }];
    let session = makeOpenSession(tournament);
    session = {
      ...session,
      cursor: 2,
      triggerCounts: { '0': 1, '1': 2 },
      queue: [
        { id: `${session.id}:trigger:0:0:1`, stepId: 'trigger:0', grantedByResultId: 'r1', kind: 'ban', side: 'team_two', index: 1, count: 1 },
        { id: `${session.id}:trigger:1:1:1`, stepId: 'trigger:1', grantedByResultId: 'r2', kind: 'ban', side: 'team_two', index: 1, count: 1 },
        ...session.queue,
      ],
    };

    const synced = syncSessionConfig(session, tournament, session.winBy, '2026-01-01T00:05:00.000Z');
    expect(synced.triggerCounts).toEqual({ '0': 1, '1': 2 });
    expect(synced.queue[0]?.stepId).toBe('trigger:0');
    expect(synced.queue[1]?.stepId).toBe('trigger:1');

    // Insert a new trigger before existing ones and verify consumed trigger steps remap cleanly.
    const shifted = structuredClone(tournament);
    shifted.stages[0]!.flow!.triggers.unshift({
      subject: 'blue',
      threshold: 2,
      grantTo: 'opponent',
      action: 'protect',
      count: 1,
      repeatEvery: 0,
    });
    const shiftedSynced = syncSessionConfig(synced, shifted, synced.winBy, '2026-01-01T00:06:00.000Z');
    expect(shiftedSynced.triggerCounts).toEqual({ '1': 1, '2': 2 });
    expect(shiftedSynced.queue[0]?.stepId).toBe('trigger:1');
    expect(shiftedSynced.queue[1]?.stepId).toBe('trigger:2');
  });

  it('normalizes default winCondition and slot mod fields in diffSessionConfig and blocks match with null flow', () => {
    const tournament = makeTournament();
    const session = makeOpenSession(tournament);
    const equiv = structuredClone(tournament);
    delete equiv.stages[0]!.winCondition;
    equiv.stages[0]!.slots = equiv.stages[0]!.slots.map((slot) => {
      const next = { ...slot };
      delete next.freemod;
      return next;
    });
    expect(diffSessionConfig(session, equiv).hasChanges).toBe(false);

    const noFlow = structuredClone(tournament);
    noFlow.stages[0]!.flow = null;
    expect(diffSessionConfig(session, noFlow).blockingReasons).toContain('match stage requires a flow');
  });

  it('aligns phase indices when a new phase is inserted before existing progress', () => {
    const tournament = makeTournament();
    tournament.stages[0]!.flow!.phases = [
      { action: 'ban', countPerTeam: 1, order: 'abab' },
      { action: 'pick', countPerTeam: 2, order: 'abab' },
    ];
    let session = makeOpenSession(tournament);
    // Consume the ban phase (phase:0).
    session = { ...session, cursor: 2, actions: [] };

    const updated = structuredClone(tournament);
    updated.stages[0]!.flow!.phases.unshift({ action: 'protect', countPerTeam: 1, order: 'abab' });

    const synced = syncSessionConfig(session, updated, session.winBy, '2026-01-01T00:05:00.000Z');
    const remaining = synced.queue.slice(synced.cursor);
    expect(remaining.some((item) => item.kind === 'ban')).toBe(false);
    expect(remaining.some((item) => item.kind === 'protect')).toBe(true);
  });
});

describe('ConnectionManager.syncSessionConfig', () => {
  it('syncs updated mappool, teams and Win-by rule while preserving scores, and keeps synced snapshot on mid-match reopen', async () => {
    const { dir, store, winby, manager, events } = await setupManager();
    try {
      const saved = store.saveTournament(makeTournament());
      let roomNumber = 900;
      Object.assign(manager, {
        irc: {
          createRoom: async (input: { name: string }) => {
            roomNumber += 1;
            return RoomSnapshotSchema.parse({
              roomId: String(roomNumber),
              name: input.name,
              updatedAt: new Date().toISOString(),
            });
          },
          closeRoom: async () => undefined,
          editBeatmap: async () => undefined,
        },
      });

      const opened = await manager.openRoom({ tournamentId: saved.id, matchId: 'match00a' });
      // Progress the match: set first teams, complete bans, pick & skip NM1 so team_one leads 1-0.
      await manager.setFirstTeams({
        sessionId: opened.id,
        assignments: [
          { stepId: 'phase:0', teamId: '0' },
          { stepId: 'phase:1', teamId: '0' },
        ],
      });
      await manager.applyAction({ sessionId: opened.id, kind: 'ban', teamId: '0', slotLabel: 'NM2' });
      await manager.applyAction({ sessionId: opened.id, kind: 'ban', teamId: '1', slotLabel: 'NM3' });
      await manager.applyAction({ sessionId: opened.id, kind: 'pick', teamId: '0', slotLabel: 'NM1' });
      await manager.skipScore({ sessionId: opened.id, slotLabel: 'NM1', winner: 'team_one' });

      // Update the stored tournament: add a Win-by rule, rename team, add a mappool slot, change BO5 -> BO7.
      const customRule = winby.add(
        '// @name Always Blue\n// @scoreboard enable\nexport default function () { return "blue"; }\n',
      );
      const latest = structuredClone(store.getTournament(saved.id)!);
      latest.teams[0]!.name = 'Alpha Prime';
      latest.stages[0]!.flow!.phases[1]!.countPerTeam = 3;
      latest.stages[0]!.winByRuleId = customRule.id;
      latest.stages[0]!.slots.push({
        category: 'HD',
        beatmapId: 4444,
        rulesetId: 0,
        requiredMods: ['HD'],
        freemod: false,
        beatmap: null,
      });
      const updatedTournament = store.saveTournament(latest);

      const synced = await manager.syncSessionConfig(opened.id);
      expect(synced.tournamentRevision).toBe(updatedTournament.revision);
      expect(synced.matchName).toBe('Alpha Prime vs Beta');
      expect(synced.bestOf).toBe(7);
      expect(synced.winBy?.ruleId).toBe(customRule.id);
      expect(synced.wins).toEqual({ team_one: 1, team_two: 0 });
      expect(synced.results).toHaveLength(1);
      expect(labelSlots(synced.configSnapshot!.stages[0]!.slots).map((slot) => slot.label)).toContain('HD');
      // Snapshot retains projected runtime score.
      const projected = synced.configSnapshot!.stages[0]!.matches[0]!;
      expect(projected.type).toBe('match');
      if (projected.type === 'match') {
        expect(projected.result.scoreRed).toBe(1);
      }
      expect(
        store
          .listEvents(opened.id)
          .some(
            (event) =>
              event.type === 'room_settings_changed' &&
              event.summary === 'synced tournament configuration',
          ),
      ).toBe(true);
      expect(events.some((event) => event.type === 'session_updated' && event.session.bestOf === 7)).toBe(
        true,
      );

      // Now close mid-match and make another unsynced edit to the stored tournament.
      await manager.closeSession(opened.id);
      const laterEdit = structuredClone(store.getTournament(saved.id)!);
      laterEdit.teams[0]!.name = 'Alpha Unsynced';
      store.saveTournament(laterEdit);

      // Reopening mid-match keeps the synced snapshot (Alpha Prime, BO7, HD), not the later unsynced edit.
      const reopened = await manager.openRoom({ tournamentId: saved.id, matchId: 'match00a' });
      expect(reopened.id).toBe(opened.id);
      expect(reopened.roomName).toBe('SYNC CUP: (Alpha Prime) vs (Beta)');
      expect(reopened.bestOf).toBe(7);
      expect(reopened.wins).toEqual({ team_one: 1, team_two: 0 });
      expect(reopened.configSnapshot!.teams[0]!.name).toBe('Alpha Prime');
      expect(labelSlots(reopened.configSnapshot!.stages[0]!.slots).map((slot) => slot.label)).toContain('HD');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects syncing quick rooms', async () => {
    const { dir, store, manager } = await setupManager();
    try {
      Object.assign(manager, {
        irc: {
          createRoom: async (input: { name: string }) =>
            RoomSnapshotSchema.parse({
              roomId: '950',
              name: input.name,
              updatedAt: new Date().toISOString(),
            }),
        },
      });
      const quick = await manager.openQuickRoom({
        name: 'Quick',
        beatmapId: null,
        rulesetId: 0,
        matchType: 'team_versus',
        transport: 'irc',
        maxParticipants: 8,
        bestOf: 5,
      });
      await expect(manager.syncSessionConfig(quick.id)).rejects.toThrow(/quick rooms/i);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
