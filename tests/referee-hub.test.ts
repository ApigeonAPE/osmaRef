import { describe, expect, it } from 'vitest';
import {
  RefereeHubTransport,
  activePlaylistItem,
  applyMatchState,
  applyRoomSettings,
  mapCountdownStarted,
  mapCountdownStopped,
  mapPlaylistEvent,
  mapRoomJoined,
  resolvePlaylistRuleset,
} from '@osmaref/adapters';

describe('Referee Hub playlist mapping', () => {
  it('submits non-osu! beatmaps with their native ruleset', () => {
    expect(resolvePlaylistRuleset('taiko', 0)).toBe(1);
    expect(resolvePlaylistRuleset('fruits', 0)).toBe(2);
    expect(resolvePlaylistRuleset('mania', 2)).toBe(3);
    // osu! beatmaps (and unknown modes) keep the mode picked in the UI.
    expect(resolvePlaylistRuleset('osu', 3)).toBe(3);
    expect(resolvePlaylistRuleset('', 2)).toBe(2);
  });

  it('maps the room slot array onto players', () => {
    const snapshot = mapRoomJoined({
      room_id: 1001,
      chat_channel_id: 500,
      name: 'Final',
      password: '',
      max_participants: 4,
      State: { type: 'team_versus', locked: false, slots: [null, 42, 43, null] },
      queue_mode: 'host_only',
      playlist: [],
      players: [
        { user_id: 42, status: 'ready', style: {}, mods: [], team: 'red' },
        { user_id: 43, status: 'idle', style: {}, mods: [], team: 'blue' },
      ],
      referees: [],
    });
    expect(snapshot.players.map((player) => player.slot)).toEqual([1, 2]);
  });

  it('reads PlaylistItemChanged payloads nested under playlist_item', () => {
    const entry = mapPlaylistEvent({
      room_id: 1001,
      playlist_item: {
        id: 7,
        ruleset_id: 3,
        beatmap_id: 3958820,
        required_mods: [{ acronym: 'HD' }],
        allowed_mods: [],
        freestyle: false,
        was_played: false,
        order: 2,
      },
    });
    expect(entry).toEqual({
      id: '7',
      beatmapId: 3958820,
      rulesetId: 3,
      requiredMods: ['HD'],
      allowedMods: [],
      freestyle: false,
      wasPlayed: false,
      order: 2,
    });
  });

  it('maps a joined room playlist and participants', () => {
    const snapshot = mapRoomJoined({
      room_id: 1001,
      chat_channel_id: 500,
      name: 'Final',
      password: 'secret',
      max_participants: 8,
      State: { type: 'team_versus', locked: false, slots: null },
      queue_mode: 'host_only',
      playlist: [
        {
          id: 9,
          ruleset_id: 0,
          beatmap_id: 123,
          required_mods: [],
          allowed_mods: [],
          freestyle: true,
          was_played: true,
          order: 0,
        },
      ],
      players: [{ user_id: 42, status: 'ready', style: {}, mods: [], team: 'red' }],
      referees: [{ user_id: 7 }],
    });

    expect(snapshot.roomId).toBe('1001');
    expect(snapshot.playlist[0]).toMatchObject({ id: '9', beatmapId: 123, freestyle: true });
    expect(snapshot.players[0]).toMatchObject({ userId: 42, team: 'red', status: 'ready' });
    expect(snapshot.referees).toEqual([7]);
    expect(snapshot.currentBeatmapId).toBe(123);
    expect(snapshot.ruleset).toBe('osu!');
    expect(snapshot.mods).toEqual(['Freestyle']);
  });

  it('treats a null max_participants as unlimited', () => {
    const snapshot = mapRoomJoined({
      room_id: 1,
      chat_channel_id: 2,
      name: 'Room',
      password: '',
      max_participants: 8,
      State: { type: 'head_to_head', locked: false, slots: [] },
      queue_mode: 'host_only',
      playlist: [],
      players: [],
      referees: [],
    });
    applyRoomSettings(snapshot, { max_participants: null });
    expect(snapshot.maxParticipants).toBe(0);
    applyRoomSettings(snapshot, { max_participants: 4 });
    expect(snapshot.maxParticipants).toBe(4);
  });

  it('uses the current or first unplayed playlist item as the upcoming map', () => {
    const snapshot = mapRoomJoined({
      room_id: 1,
      chat_channel_id: 2,
      name: 'Room',
      password: '',
      max_participants: 8,
      State: { type: 'head_to_head', locked: false, slots: [] },
      queue_mode: 'host_only',
      playlist: [
        {
          id: 1,
          ruleset_id: 0,
          beatmap_id: 11,
          required_mods: [],
          allowed_mods: [],
          freestyle: false,
          was_played: true,
          order: 0,
        },
        {
          id: 2,
          ruleset_id: 3,
          beatmap_id: 22,
          required_mods: [{ acronym: 'HD' }],
          allowed_mods: [],
          freestyle: false,
          was_played: false,
          order: 1,
        },
      ],
      players: [],
      referees: [],
    });
    expect(activePlaylistItem(snapshot)?.id).toBe('2');
    expect(snapshot.currentBeatmapId).toBe(22);
    expect(snapshot.ruleset).toBe('osu!mania');
    expect(snapshot.mods).toEqual(['HD']);

    applyRoomSettings(snapshot, { playlist_item_id: 1 });
    expect(activePlaylistItem(snapshot)?.id).toBe('1');
    expect(snapshot.currentBeatmapId).toBe(11);
  });

  it('rejects malformed playlist events without an id', () => {
    expect(mapPlaylistEvent({ room_id: 1, playlist_item: { beatmap_id: 5 } })).toBeNull();
  });

  it('clears player teams when switching to head_to_head via room settings or match state', () => {
    const makeSnapshot = () =>
      mapRoomJoined({
        room_id: 1001,
        chat_channel_id: 500,
        name: 'Team Room',
        password: '',
        max_participants: 4,
        State: { type: 'team_versus', locked: false, slots: [10, 20] },
        queue_mode: 'host_only',
        playlist: [],
        players: [
          { user_id: 10, status: 'idle', style: {}, mods: [], team: 'red' },
          { user_id: 20, status: 'idle', style: {}, mods: [], team: 'blue' },
        ],
        referees: [],
      });

    const viaSettings = makeSnapshot();
    applyRoomSettings(viaSettings, { type: 'head_to_head' });
    expect(viaSettings.matchType).toBe('head_to_head');
    expect(viaSettings.players.map((player) => player.team)).toEqual([null, null]);

    const viaMatchState = makeSnapshot();
    applyMatchState(viaMatchState, { state: { type: 'head_to_head' } });
    expect(viaMatchState.matchType).toBe('head_to_head');
    expect(viaMatchState.players.map((player) => player.team)).toEqual([null, null]);
  });

  it('handles UserTeamChanged for red, blue, null, and unknown values', () => {
    const handlers = new Map<string, (info: unknown) => void>();
    const fakeConnection = {
      on: (name: string, handler: (info: unknown) => void) => {
        handlers.set(name, handler);
      },
    };
    const transport = new RefereeHubTransport({ baseUrl: 'https://example.invalid', getAccessToken: async () => '' });
    const internal = transport as unknown as {
      registerHandlers(conn: typeof fakeConnection): void;
      rooms: Map<string, ReturnType<typeof mapRoomJoined>>;
    };
    internal.rooms.set(
      '1001',
      mapRoomJoined({
        room_id: 1001,
        chat_channel_id: 500,
        name: 'Room',
        password: '',
        max_participants: 4,
        State: { type: 'team_versus', locked: false, slots: [42] },
        queue_mode: 'host_only',
        playlist: [],
        players: [{ user_id: 42, status: 'idle', style: {}, mods: [], team: null }],
        referees: [],
      }),
    );
    internal.registerHandlers(fakeConnection);
    const onTeamChanged = handlers.get('UserTeamChanged')!;

    onTeamChanged({ room_id: 1001, user_id: 42, team: 'red' });
    expect(transport.snapshot('1001')?.players[0]?.team).toBe('red');

    onTeamChanged({ room_id: 1001, user_id: 42, team: 'unknown' });
    expect(transport.snapshot('1001')?.players[0]?.team).toBe('red');

    onTeamChanged({ room_id: 1001, user_id: 42, team: 'blue' });
    expect(transport.snapshot('1001')?.players[0]?.team).toBe('blue');

    onTeamChanged({ room_id: 1001, user_id: 42, team: null });
    expect(transport.snapshot('1001')?.players[0]?.team).toBeNull();
  });
});

describe('Referee Hub countdown mapping', () => {
  it('maps a timer with a reason and rounds fractional seconds', () => {
    expect(
      mapCountdownStarted({
        room_id: 1001,
        countdown_id: 7,
        seconds: 29.6,
        type: 'timer',
        reason: 'Pick',
      }),
    ).toEqual({ type: 'countdown', roomId: '1001', seconds: 30, kind: 'timer', reason: 'Pick' });
  });

  it('drops a blank timer reason', () => {
    expect(
      mapCountdownStarted({ room_id: 1001, seconds: 60, type: 'timer', reason: '   ' }),
    ).toEqual({ type: 'countdown', roomId: '1001', seconds: 60, kind: 'timer' });
  });

  it('keeps the remaining countdown kinds', () => {
    expect(mapCountdownStarted({ room_id: 1, seconds: 10, type: 'match_start' })?.kind).toBe(
      'match_start',
    );
    expect(
      mapCountdownStarted({ room_id: 1, seconds: 10, type: 'server_shutting_down' })?.kind,
    ).toBe('server_shutting_down');
  });

  it('ignores countdown payloads without a room id', () => {
    expect(mapCountdownStarted({ seconds: 3 })).toBeNull();
    expect(mapCountdownStopped({ type: 'timer' })).toBeNull();
  });

  it('maps a stopped countdown with its type and reason', () => {
    expect(
      mapCountdownStopped({ room_id: 1001, countdown_id: 7, type: 'timer', reason: 'Pick' }),
    ).toEqual({ type: 'countdown_stopped', roomId: '1001', kind: 'timer', reason: 'Pick' });
  });

  it('tolerates a stopped payload without a type', () => {
    expect(mapCountdownStopped({ room_id: 1001 })).toEqual({
      type: 'countdown_stopped',
      roomId: '1001',
      kind: undefined,
    });
  });
});
