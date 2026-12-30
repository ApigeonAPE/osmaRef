import { EventEmitter } from 'node:events';
import type net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  LineBuffer,
  parseIrcLine,
  toPrivmsg,
  roomIdFromChannel,
  channelForRoom,
  parseBanchoLine,
  parseModClauses,
  applyBanchoEvent,
  createBanchoRoomState,
  formatIrcLoginFailure,
  IrcClient,
  IrcChatTransport,
  IrcMatchTransport,
  type TransportEvent,
} from '@osmaref/adapters';

describe('IRC line parsing', () => {
  it('parses a private message with prefix', () => {
    const message = parseIrcLine(':Player_One!user@host PRIVMSG #mp_123 :hello world');
    expect(message).not.toBeNull();
    expect(message?.command).toBe('PRIVMSG');
    expect(message?.nick).toBe('Player_One');
    expect(message?.params).toEqual(['#mp_123']);
    expect(message?.trailing).toBe('hello world');
    expect(toPrivmsg(message!)).toEqual({
      from: 'Player_One',
      target: '#mp_123',
      text: 'hello world',
    });
  });

  it('parses tags and notices', () => {
    const message = parseIrcLine('@account=42;msgid=abc :BanchoBot!b@h NOTICE Ref :Hi there');
    expect(message?.tags).toEqual({ account: '42', msgid: 'abc' });
    expect(message?.nick).toBe('BanchoBot');
    expect(message?.command).toBe('NOTICE');
    expect(message?.params).toEqual(['Ref']);
    expect(message?.trailing).toBe('Hi there');
  });

  it('handles an empty trailing parameter', () => {
    const message = parseIrcLine(':X!u@h PRIVMSG #mp_1 :');
    expect(message?.trailing).toBe('');
  });

  it('reassembles lines split across TCP chunks', () => {
    const buffer = new LineBuffer();
    expect(buffer.push('PING :abc\r\n:BanchoBot!b@h PRIVMSG #mp_1 :he')).toHaveLength(1);
    const lines = buffer.push('llo\r\n');
    expect(lines).toEqual([':BanchoBot!b@h PRIVMSG #mp_1 :hello']);
  });

  it('derives room ids and channels', () => {
    expect(roomIdFromChannel('#mp_987654')).toBe('987654');
    expect(roomIdFromChannel('#osu')).toBeNull();
    expect(channelForRoom('987654')).toBe('#mp_987654');
  });
});


describe('IRC countdown events', () => {
  // `!mp start 10` is answered twice: "Queued the match to start in 10 seconds"
  // and "Match starts in 10 seconds". Both describe the same countdown.
  it('collapses the queued and the countdown announcement into one event', () => {
    const transport = new IrcMatchTransport({
      host: 'irc.ppy.sh',
      port: 6667,
      username: 'referee',
      password: 'token',
    });
    const internal = transport as unknown as {
      rooms: Map<string, ReturnType<typeof createBanchoRoomState>>;
      handleBotMessage: (from: string, target: string, text: string) => void;
    };
    internal.rooms.set('123', createBanchoRoomState('123'));
    const events: TransportEvent[] = [];
    transport.onEvent((event) => events.push(event));

    internal.handleBotMessage('BanchoBot', '#mp_123', 'Queued the match to start in 10 seconds');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'Match starts in 10 seconds');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'Match starts in 5 seconds');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'Match starts in 4 seconds');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'Match starts in 3 seconds');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'The match has started!');
    internal.handleBotMessage('BanchoBot', '#mp_123', 'Aborted the match');

    expect(events.filter((event) => event.type === 'countdown')).toEqual([
      { type: 'countdown', roomId: '123', seconds: 10, kind: 'match_start' },
      { type: 'countdown', roomId: '123', seconds: 5, kind: 'match_start' },
      { type: 'countdown', roomId: '123', seconds: 4, kind: 'match_start' },
      { type: 'countdown', roomId: '123', seconds: 3, kind: 'match_start' },
    ]);
    expect(events.filter((event) => event.type === 'match_started')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'match_aborted')).toHaveLength(1);
  });
});

describe('IRC login failures', () => {
  it('surfaces Bancho’s authentication text instead of a bare close', () => {
    const message = formatIrcLoginFailure(
      ['You are required to authenticate before accessing this service.'],
      null,
    );
    expect(message).toContain('You are required to authenticate');
    expect(message).toContain('legacy-api');
  });

  it('mentions throttling and restricted accounts', () => {
    expect(formatIrcLoginFailure([], 'Throttled: too many connections')).toMatch(/throttl/i);
    expect(formatIrcLoginFailure([], 'Your account is restricted')).toMatch(/refused/i);
  });

  it('still gives the password hint when the socket simply closes', () => {
    const message = formatIrcLoginFailure([], null);
    expect(message).toContain('closed before login');
    expect(message).toContain('legacy-api');
  });
});

describe('Bancho bot messages', () => {
  // Sample captured from Bancho in this project:
  // "Created the tournament match https://osu.ppy.sh/mp/122142417 Quick room"
  it('extracts the room id from the observed creation line', () => {
    expect(
      parseBanchoLine('Created the tournament match https://osu.ppy.sh/mp/122142417 Quick room'),
    ).toEqual({ kind: 'match_created', roomId: '122142417' });
  });

  it('parses rolls', () => {
    expect(parseBanchoLine('Player_One rolls 73 point(s)')).toEqual({
      kind: 'roll',
      username: 'Player_One',
      value: 73,
    });
  });

  it('parses finished players', () => {
    expect(parseBanchoLine('Player_One finished playing (Score: 987,654, PASSED)')).toEqual({
      kind: 'player_finished',
      username: 'Player_One',
      score: 987654,
      passed: true,
    });
  });

  it('returns null for unknown lines instead of guessing', () => {
    expect(parseBanchoLine('some new bancho message we do not know')).toBeNull();
    expect(parseBanchoLine('Team Red: lots | Team Blue: some')).toBeNull();
  });

  it('parses the observed lock and unlock confirmations', () => {
    expect(parseBanchoLine('Locked the match')).toEqual({ kind: 'lock_state', locked: true });
    expect(parseBanchoLine('Unlocked the match')).toEqual({ kind: 'lock_state', locked: false });
  });

  it('parses the observed room name update', () => {
    expect(parseBanchoLine('Room name updated to "Test"')).toEqual({
      kind: 'room_name',
      name: 'Test',
    });
  });

  it('parses the observed !mp set and !mp size confirmations', () => {
    expect(parseBanchoLine('Changed match settings to TeamVs, ScoreV2')).toEqual({
      kind: 'room_settings',
      matchType: 'team_versus',
      winCondition: 'ScoreV2',
    });
    expect(parseBanchoLine('Changed match to size 10')).toEqual({ kind: 'room_settings', slots: 10 });
    expect(parseBanchoLine('Room size: 8')).toEqual({ kind: 'room_settings', slots: 8 });
  });

  it('parses the multi-line !mp settings output', () => {
    expect(
      parseBanchoLine(
        'Room name: Quick room, History: https://osu.ppy.sh/mp/122142425',
      ),
    ).toEqual({ kind: 'room_name', name: 'Quick room' });
    expect(
      parseBanchoLine('Team mode: HeadToHead, Win condition: ScoreV2'),
    ).toEqual({
      kind: 'room_settings',
      matchType: 'head_to_head',
      winCondition: 'ScoreV2',
    });
    expect(parseBanchoLine('Players: 0')).toEqual({ kind: 'room_settings', players: 0 });
  });

  it('applies parsed settings to the room state', () => {
    const state = createBanchoRoomState('1');
    applyBanchoEvent(state, {
      kind: 'room_name',
      name: 'Quick room',
    });
    applyBanchoEvent(state, {
      kind: 'room_settings',
      matchType: 'team_versus',
      winCondition: 'ScoreV2',
      slots: 12,
    });
    applyBanchoEvent(state, { kind: 'room_settings', players: 4 });
    expect(state.name).toBe('Quick room');
    expect(state.matchType).toBe('team_versus');
    expect(state.winCondition).toBe('ScoreV2');
    expect(state.size).toBe(12);
    expect(state.playerCount).toBe(4);
  });

  // All samples below are taken from #mp_122128684.messages.ndjson.
  it('parses beatmap info and beatmap changes', () => {
    expect(
      parseBanchoLine('Beatmap: https://osu.ppy.sh/b/5977747 grechka - ty kak vsegda'),
    ).toEqual({ kind: 'beatmap', beatmapId: 5977747, title: 'grechka - ty kak vsegda' });
    expect(
      parseBanchoLine(
        'Changed beatmap to https://osu.ppy.sh/b/2705426 Camellia as "Reverse of Riot" - Completeness Under Incompleteness ("true prooF" Long ver.)',
      ),
    ).toEqual({
      kind: 'beatmap',
      beatmapId: 2705426,
      title:
        'Camellia as "Reverse of Riot" - Completeness Under Incompleteness ("true prooF" Long ver.)',
    });
  });

  it('parses slot lines into roster entries', () => {
    expect(
      parseBanchoLine(
        'Slot 2  Ready     https://osu.ppy.sh/u/3407743 Miyaguni Akari  [Team Red  / NoFail, HardRock]',
      ),
    ).toEqual({
      kind: 'roster',
      player: {
        userId: 3407743,
        username: 'Miyaguni Akari',
        slot: 1,
        team: 'red',
        mods: ['NoFail', 'HardRock'],
        ready: true,
      },
    });
    expect(
      parseBanchoLine(
        'Slot 4  Not Ready https://osu.ppy.sh/u/34934805 NoHaxJustTaiwan [Team Blue]',
      ),
    ).toEqual({
      kind: 'roster',
      player: {
        userId: 34934805,
        username: 'NoHaxJustTaiwan',
        slot: 3,
        team: 'blue',
        mods: [],
        ready: false,
      },
    });
    // Slot lines may carry an "Incorrect slot" warning after the bracket.
    expect(
      parseBanchoLine(
        'Slot 7  Not Ready https://osu.ppy.sh/u/38363768 Vain_ [Team Red ]Incorrect slot, player should be in slot 1, 2 or 3',
      ),
    ).toMatchObject({ kind: 'roster', player: { username: 'Vain_', slot: 6 } });
    // Observed in a HeadToHead lobby: no team or mod suffix.
    expect(
      parseBanchoLine('Slot 5  Ready     https://osu.ppy.sh/u/35792886 NMNMNMU'),
    ).toEqual({
      kind: 'roster',
      player: {
        userId: 35792886,
        username: 'NMNMNMU',
        slot: 4,
        team: null,
        mods: [],
        ready: true,
      },
    });
    // Observed in TeamVS rooms: host flag before the team.
    expect(
      parseBanchoLine(
        'Slot 1  Ready     https://osu.ppy.sh/u/3407743 Host Name  [Host / Team Blue / NoFail]',
      ),
    ).toMatchObject({ kind: 'roster', player: { username: 'Host Name', team: 'blue', mods: ['NoFail'] } });
    // No Map status and usernames containing brackets.
    expect(
      parseBanchoLine(
        'Slot 3  No Map    https://osu.ppy.sh/u/895581 [-GN]  [Team Red / Hidden]',
      ),
    ).toEqual({
      kind: 'roster',
      player: {
        userId: 895581,
        username: '[-GN]',
        slot: 2,
        team: 'red',
        mods: ['Hidden'],
        ready: false,
      },
    });
    expect(
      parseBanchoLine('Slot 6  Ready     https://osu.ppy.sh/u/54321 Player [VN]'),
    ).toEqual({
      kind: 'roster',
      player: {
        userId: 54321,
        username: 'Player [VN]',
        slot: 5,
        team: null,
        mods: [],
        ready: true,
      },
    });
  });

  it('parses joins, leaves, moves and team changes', () => {
    expect(parseBanchoLine('Murasaki Shion joined in slot 1 for team blue.')).toEqual({
      kind: 'player_joined',
      username: 'Murasaki Shion',
      slot: 0,
      team: 'blue',
    });
    expect(parseBanchoLine('Murasaki Shion left the game.')).toEqual({
      kind: 'player_left',
      username: 'Murasaki Shion',
    });
    expect(parseBanchoLine('Nagato moved to slot 8')).toEqual({
      kind: 'player_moved',
      username: 'Nagato',
      slot: 7,
    });
    // Observed in HeadToHead rooms: no team and no trailing period.
    expect(parseBanchoLine('NMNMNMU joined in slot 5.')).toEqual({
      kind: 'player_joined',
      username: 'NMNMNMU',
      slot: 4,
      team: null,
    });
    expect(parseBanchoLine('ruowu moved to slot 1')).toEqual({
      kind: 'player_moved',
      username: 'ruowu',
      slot: 0,
    });
    expect(parseBanchoLine('AkiYukie changed to Team Blue.')).toEqual({
      kind: 'player_team',
      username: 'AkiYukie',
      team: 'blue',
    });
    expect(parseBanchoLine('AkiYukie changed to Blue')).toEqual({
      kind: 'player_team',
      username: 'AkiYukie',
      team: 'blue',
    });
  });

  it('parses countdowns and match lifecycle lines', () => {
    expect(parseBanchoLine('Countdown ends in 30 seconds')).toEqual({
      kind: 'countdown',
      seconds: 30,
      label: 'timer',
    });
    expect(parseBanchoLine('Countdown ends in 2 minutes')).toEqual({
      kind: 'countdown',
      seconds: 120,
      label: 'timer',
    });
    expect(parseBanchoLine('Match starts in 10 seconds')).toEqual({
      kind: 'countdown',
      seconds: 10,
      label: 'match_start',
    });
    expect(parseBanchoLine('Queued the match to start in 10 seconds')).toEqual({
      kind: 'match_starting',
      seconds: 10,
    });
    expect(parseBanchoLine('Countdown finished')).toEqual({
      kind: 'countdown_stopped',
      reason: 'finished',
    });
    expect(parseBanchoLine('Countdown aborted')).toEqual({
      kind: 'countdown_stopped',
      reason: 'aborted',
    });
    expect(parseBanchoLine('The match has started!')).toEqual({ kind: 'match_started' });
    expect(parseBanchoLine('All players are ready')).toEqual({ kind: 'all_ready' });
    expect(parseBanchoLine('The match has finished!')).toEqual({ kind: 'match_finished' });
    expect(parseBanchoLine('Aborted the match')).toEqual({ kind: 'match_aborted' });
    expect(parseBanchoLine('Closed the match')).toEqual({ kind: 'match_closed' });
  });

  it('parses settings changes with slot counts', () => {
    expect(parseBanchoLine('Changed match settings to 12 slots, TeamVs, ScoreV2')).toEqual({
      kind: 'room_settings',
      slots: 12,
      matchType: 'team_versus',
      winCondition: 'ScoreV2',
    });
  });

  it('parses active mods and match mode changes', () => {
    expect(parseBanchoLine('Active mods: NoFail, Hidden')).toEqual({
      kind: 'mods',
      mods: ['NoFail', 'Hidden'],
    });
    expect(parseBanchoLine('Changed match mode to CatchTheBeat')).toEqual({
      kind: 'ruleset',
      ruleset: 'CatchTheBeat',
    });
  });

  it('parses mod toggle lines and applies them', () => {
    const state = createBanchoRoomState('1');
    applyBanchoEvent(state, {
      kind: 'mods',
      mods: ['NoFail', 'HardRock'],
    });
    applyBanchoEvent(state, {
      kind: 'mod_toggle',
      clauses: parseModClauses('Disabled all mods, enabled FreeMod')!,
    });
    expect(state.mods).toEqual(['Freemod']);

    applyBanchoEvent(state, {
      kind: 'mod_toggle',
      clauses: parseModClauses('Enabled NoFail, Hidden, disabled FreeMod')!,
    });
    expect(state.mods).toEqual(['NoFail', 'Hidden']);
  });

  it('replaces the mod set when BanchoBot reports newly enabled mods', () => {
    const state = createBanchoRoomState('1');
    applyBanchoEvent(state, {
      kind: 'mod_toggle',
      clauses: parseModClauses('Enabled NoFail, HardRock, disabled FreeMod')!,
    });
    expect(state.mods).toEqual(['NoFail', 'HardRock']);

    applyBanchoEvent(state, {
      kind: 'mod_toggle',
      clauses: parseModClauses('Enabled DoubleTime, enabled FreeMod')!,
    });
    expect(state.mods).toEqual(['DoubleTime', 'Freemod']);
  });

  it('tracks the mod set across consecutive !mp mods calls', () => {
    const state = createBanchoRoomState('1');
    const steps: Array<[string, string[]]> = [
      ['Enabled NoFail, HardRock, disabled FreeMod', ['NoFail', 'HardRock']],
      ['Disabled all mods, enabled FreeMod', ['Freemod']],
      ['Enabled DoubleTime, enabled FreeMod', ['DoubleTime', 'Freemod']],
      ['Enabled NoFail, DoubleTime, disabled FreeMod', ['NoFail', 'DoubleTime']],
      ['Enabled DoubleTime, enabled FreeMod', ['DoubleTime', 'Freemod']],
    ];
    for (const [line, expected] of steps) {
      const event = parseBanchoLine(line);
      expect(event, line).not.toBeNull();
      applyBanchoEvent(state, event!);
      expect(state.mods, line).toEqual(expected);
    }
  });

  it('keeps the per-player mods from slot lines in the room snapshot', () => {
    const transport = new IrcMatchTransport({
      host: 'irc.ppy.sh',
      port: 6667,
      username: 'referee',
      password: 'token',
    });
    const internal = transport as unknown as {
      rooms: Map<string, ReturnType<typeof createBanchoRoomState>>;
      handleBotMessage: (from: string, target: string, text: string) => void;
    };
    internal.rooms.set('123', createBanchoRoomState('123'));
    internal.handleBotMessage(
      'BanchoBot',
      '#mp_123',
      'Slot 2  Ready     https://osu.ppy.sh/u/3407743 Miyaguni Akari  [Team Red  / NoFail, HardRock]',
    );

    const snapshot = transport.snapshot('123');
    expect(snapshot.players).toHaveLength(1);
    expect(snapshot.players[0]?.mods).toEqual(['NoFail', 'HardRock']);
  });

  it('updates HeadToHead room slots from !mp settings lines', () => {
    const transport = new IrcMatchTransport({
      host: 'irc.ppy.sh',
      port: 6667,
      username: 'referee',
      password: 'token',
    });
    const internal = transport as unknown as {
      rooms: Map<string, ReturnType<typeof createBanchoRoomState>>;
      handleBotMessage: (from: string, target: string, text: string) => void;
    };
    internal.rooms.set('123', createBanchoRoomState('123'));
    internal.handleBotMessage(
      'BanchoBot',
      '#mp_123',
      'Slot 5  Ready     https://osu.ppy.sh/u/35792886 NMNMNMU',
    );
    internal.handleBotMessage(
      'BanchoBot',
      '#mp_123',
      'Slot 2  Not Ready https://osu.ppy.sh/u/33708038 Shinme_72',
    );
    internal.handleBotMessage('BanchoBot', '#mp_123', 'NMNMNMU joined in slot 5.');

    const snapshot = transport.snapshot('123');
    expect(snapshot.players.map((player) => ({ username: player.username, slot: player.slot }))).toEqual([
      { username: 'Shinme_72', slot: 1 },
      { username: 'NMNMNMU', slot: 4 },
    ]);
  });

  it('marks every player ready when Bancho announces all players are ready', () => {
    const state = createBanchoRoomState('1');
    applyBanchoEvent(state, {
      kind: 'roster',
      player: {
        userId: 1,
        username: 'Player_One',
        slot: 0,
        team: null,
        mods: [],
        ready: false,
      },
    });
    applyBanchoEvent(state, {
      kind: 'roster',
      player: { userId: 2, username: 'Player_Two', slot: 1, team: null, mods: [], ready: false },
    });
    applyBanchoEvent(state, { kind: 'all_ready' });
    expect(state.players.get('player_one')?.ready).toBe(true);
    expect(state.players.get('player_two')?.ready).toBe(true);
  });

  it('tracks roster and room state from real events', () => {
    const state = createBanchoRoomState('1');
    applyBanchoEvent(state, { kind: 'room_name', name: 'Cup: A vs B' });
    applyBanchoEvent(state, { kind: 'room_settings', slots: 12, matchType: 'team_versus' });
    applyBanchoEvent(state, {
      kind: 'roster',
      player: {
        userId: 3407743,
        username: 'Miyaguni Akari',
        slot: 2,
        team: 'red',
        mods: ['NoFail'],
        ready: true,
      },
    });
    applyBanchoEvent(state, {
      kind: 'player_joined',
      username: 'Nagato',
      slot: 4,
      team: 'blue',
    });
    applyBanchoEvent(state, { kind: 'player_moved', username: 'Nagato', slot: 6 });
    applyBanchoEvent(state, { kind: 'player_team', username: 'Nagato', team: 'red' });
    applyBanchoEvent(state, { kind: 'beatmap', beatmapId: 5, title: 'x - y' });

    expect(state.name).toBe('Cup: A vs B');
    expect(state.size).toBe(12);
    expect(state.players.get('miyaguni akari')?.ready).toBe(true);
    expect(state.players.get('nagato')).toMatchObject({ slot: 6, team: 'red' });
    expect(state.beatmapId).toBe(5);

    applyBanchoEvent(state, { kind: 'player_left', username: 'Nagato' });
    expect(state.players.has('nagato')).toBe(false);
  });

  it('clears player teams when room_settings switches to head_to_head or tag_coop', () => {
    for (const matchType of ['head_to_head', 'tag_coop'] as const) {
      const state = createBanchoRoomState('1');
      applyBanchoEvent(state, { kind: 'room_settings', matchType: 'team_versus' });
      applyBanchoEvent(state, {
        kind: 'player_joined',
        username: 'Red_One',
        slot: 0,
        team: 'red',
      });
      applyBanchoEvent(state, {
        kind: 'player_joined',
        username: 'Blue_One',
        slot: 1,
        team: 'blue',
      });

      applyBanchoEvent(state, { kind: 'room_settings', matchType });

      expect(state.matchType).toBe(matchType);
      expect(state.players.get('red_one')?.team).toBeNull();
      expect(state.players.get('blue_one')?.team).toBeNull();
    }
  });
});

class FakeIrcSocket extends EventEmitter {
  destroyed = false;
  readonly sent: string[] = [];
  keepAlive = false;

  setEncoding(): this {
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(enable = false): this {
    this.keepAlive = enable;
    return this;
  }

  write(data: string): boolean {
    this.sent.push(data);
    return true;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }

  pushLine(line: string): void {
    this.emit('data', `${line}\r\n`);
  }
}

describe('IRC heartbeat and reconnect', () => {
  it('sends keep-alive PING when idle and resets on PONG or incoming traffic', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const disconnected = vi.fn();
      const client = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        pingIntervalMs: 1000,
        pongTimeoutMs: 500,
        connectSocket: async () => socket as unknown as net.Socket,
      });
      client.on('disconnected', disconnected);

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;

      expect(socket.keepAlive).toBe(true);
      expect(client.isConnected).toBe(true);

      await vi.advanceTimersByTimeAsync(1000);
      expect(socket.sent.some((line) => line.startsWith('PING :osmaref-'))).toBe(true);

      // Server PONG cancels timeout and restarts idle window.
      socket.pushLine(':cho.ppy.sh PONG cho.ppy.sh :osmaref-1');
      await vi.advanceTimersByTimeAsync(900);
      expect(client.isConnected).toBe(true);
      expect(disconnected).not.toHaveBeenCalled();

      // Any incoming line also resets the idle timer.
      socket.pushLine(':Player!a@b PRIVMSG #osu :hi');
      await vi.advanceTimersByTimeAsync(900);
      expect(client.isConnected).toBe(true);
      expect(disconnected).not.toHaveBeenCalled();

      client.disconnect();
      await vi.advanceTimersByTimeAsync(5000);
      expect(disconnected).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disconnects with ping timeout when server stops responding', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const reasons: string[] = [];
      const client = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        pingIntervalMs: 1000,
        pongTimeoutMs: 500,
        connectSocket: async () => socket as unknown as net.Socket,
      });
      client.on('disconnected', (reason: string) => reasons.push(reason));

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;

      await vi.advanceTimersByTimeAsync(1500);
      expect(client.isConnected).toBe(false);
      expect(socket.destroyed).toBe(true);
      expect(reasons).toEqual(['ping timeout']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-reconnects after ping timeout and rebinds IrcChatTransport while keeping history', async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeIrcSocket[] = [];
      const events: TransportEvent[] = [];
      const transport = new IrcMatchTransport({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        channels: ['#osu'],
        pingIntervalMs: 1000,
        pongTimeoutMs: 500,
        connectSocket: async () => {
          const next = new FakeIrcSocket();
          sockets.push(next);
          return next as unknown as net.Socket;
        },
      });
      transport.onEvent((event) => events.push(event));

      const connecting = transport.connect();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]!.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;

      const chat = new IrcChatTransport(transport.irc, 'referee');
      transport.onClientChange((next) => chat.attach(next));
      const received: string[] = [];
      chat.onMessage((msg) => received.push(msg.text));

      // Join a custom channel and receive a message before disconnect.
      sockets[0]!.pushLine(':referee!a@b JOIN #custom');
      sockets[0]!.pushLine(':Player!a@b PRIVMSG #custom :before');
      expect(received).toEqual(['before']);

      // Trigger ping timeout -> disconnected -> reconnecting (1s backoff).
      await vi.advanceTimersByTimeAsync(1500);
      expect(events.some((e) => e.type === 'connection' && e.status === 'disconnected' && e.detail === 'ping timeout')).toBe(true);
      expect(events.some((e) => e.type === 'connection' && e.status === 'reconnecting')).toBe(true);
      await expect(chat.send('#custom', 'during')).rejects.toThrow('IRC is not connected');

      // Advance 1s for first reconnect attempt and welcome the new socket.
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toHaveLength(2);
      sockets[1]!.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await vi.advanceTimersByTimeAsync(0);

      // Rejoined default and custom channels; chat now uses the new socket and kept history.
      expect(sockets[1]!.sent).toContain('JOIN #osu\r\n');
      expect(sockets[1]!.sent).toContain('JOIN #custom\r\n');
      await chat.send('#custom', 'after-out');
      expect(sockets[1]!.sent).toContain('PRIVMSG #custom :after-out\r\n');
      sockets[1]!.pushLine(':Player!a@b PRIVMSG #custom :after-in');
      expect(received).toEqual(['before', 'after-in']);
      expect((await chat.history('#custom', 10)).map((m) => m.text)).toEqual(['before', 'after-in']);

      await transport.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('IRC send rate limiting', () => {
  it('spaces outgoing PRIVMSG and NOTICE lines by 100ms by default and observes right before write', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const observed: string[] = [];
      const client = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        connectSocket: async () => socket as unknown as net.Socket,
        onWireMessage: (message) => observed.push(`${message.command}:${message.text}`),
      });

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;
      socket.sent.length = 0;

      const p1 = client.privmsg('#mp_1', 'first\nsecond');
      const p2 = client.notice('#mp_1', 'third');

      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :first\r\n']);
      expect(observed).toEqual(['PRIVMSG:first']);

      await vi.advanceTimersByTimeAsync(99);
      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :first\r\n']);
      expect(observed).toEqual(['PRIVMSG:first']);

      await vi.advanceTimersByTimeAsync(1);
      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :first\r\n', 'PRIVMSG #mp_1 :second\r\n']);
      expect(observed).toEqual(['PRIVMSG:first', 'PRIVMSG:second']);
      await p1;

      await vi.advanceTimersByTimeAsync(99);
      expect(socket.sent).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1);
      expect(socket.sent).toEqual([
        'PRIVMSG #mp_1 :first\r\n',
        'PRIVMSG #mp_1 :second\r\n',
        'NOTICE #mp_1 :third\r\n',
      ]);
      expect(observed).toEqual(['PRIVMSG:first', 'PRIVMSG:second', 'NOTICE:third']);
      await p2;

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends immediately after being idle for at least 100ms', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const client = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        connectSocket: async () => socket as unknown as net.Socket,
      });

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;
      socket.sent.length = 0;

      await client.privmsg('#mp_1', 'one');
      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :one\r\n']);

      await vi.advanceTimersByTimeAsync(100);
      await client.privmsg('#mp_1', 'two');
      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :one\r\n', 'PRIVMSG #mp_1 :two\r\n']);

      client.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('respects custom sendIntervalMs and allows disabling with 0', async () => {
    vi.useFakeTimers();
    try {
      const customSocket = new FakeIrcSocket();
      const customClient = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        sendIntervalMs: 250,
        connectSocket: async () => customSocket as unknown as net.Socket,
      });
      const connecting = customClient.connect();
      await vi.advanceTimersByTimeAsync(0);
      customSocket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;
      customSocket.sent.length = 0;

      const pCustom = Promise.all([
        customClient.privmsg('#mp_1', 'a'),
        customClient.privmsg('#mp_1', 'b'),
      ]);
      expect(customSocket.sent).toEqual(['PRIVMSG #mp_1 :a\r\n']);
      await vi.advanceTimersByTimeAsync(249);
      expect(customSocket.sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await pCustom;
      expect(customSocket.sent).toEqual(['PRIVMSG #mp_1 :a\r\n', 'PRIVMSG #mp_1 :b\r\n']);
      customClient.disconnect();

      const fastSocket = new FakeIrcSocket();
      const fastClient = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        sendIntervalMs: 0,
        connectSocket: async () => fastSocket as unknown as net.Socket,
      });
      const fastConnecting = fastClient.connect();
      await vi.advanceTimersByTimeAsync(0);
      fastSocket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await fastConnecting;
      fastSocket.sent.length = 0;

      await Promise.all([
        fastClient.privmsg('#mp_1', 'x'),
        fastClient.privmsg('#mp_1', 'y'),
      ]);
      expect(fastSocket.sent).toEqual(['PRIVMSG #mp_1 :x\r\n', 'PRIVMSG #mp_1 :y\r\n']);
      fastClient.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects queued messages without writing or observing when disconnected', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const observed: string[] = [];
      const client = new IrcClient({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        connectSocket: async () => socket as unknown as net.Socket,
        onWireMessage: (message) => observed.push(message.text),
      });

      const connecting = client.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;
      socket.sent.length = 0;

      const p1 = client.privmsg('#mp_1', 'sent-now');
      const p2 = client.privmsg('#mp_1', 'dropped-1');
      const p3 = client.notice('#mp_1', 'dropped-2');
      await p1;

      client.disconnect();
      await expect(p2).rejects.toThrow('IRC socket is not connected');
      await expect(p3).rejects.toThrow('IRC socket is not connected');

      await vi.advanceTimersByTimeAsync(500);
      expect(socket.sent).toEqual(['PRIVMSG #mp_1 :sent-now\r\n', 'QUIT :leaving\r\n']);
      expect(observed).toEqual(['sent-now']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shares the FIFO 100ms queue across IrcChatTransport and IrcMatchTransport', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const transport = new IrcMatchTransport({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        connectSocket: async () => socket as unknown as net.Socket,
      });

      const connecting = transport.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;
      const chat = new IrcChatTransport(transport.irc, 'referee');
      socket.sent.length = 0;

      const editTask = transport.editBeatmap('42', {
        beatmapId: 12345,
        rulesetId: 0,
        requiredMods: ['NF'],
        freemod: true,
      });
      const chatTask = chat.send('#mp_42', 'glhf');

      expect(socket.sent).toEqual(['PRIVMSG #mp_42 :!mp map 12345 0\r\n']);

      await vi.advanceTimersByTimeAsync(100);
      expect(socket.sent).toEqual([
        'PRIVMSG #mp_42 :!mp map 12345 0\r\n',
        'PRIVMSG #mp_42 :!mp mods NF Freemod\r\n',
      ]);
      await editTask;

      await vi.advanceTimersByTimeAsync(100);
      expect(socket.sent).toEqual([
        'PRIVMSG #mp_42 :!mp map 12345 0\r\n',
        'PRIVMSG #mp_42 :!mp mods NF Freemod\r\n',
        'PRIVMSG #mp_42 :glhf\r\n',
      ]);
      await chatTask;

      await transport.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a single !mp set when updating teamMode/winCondition with size, or !mp size for size only', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeIrcSocket();
      const transport = new IrcMatchTransport({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        connectSocket: async () => socket as unknown as net.Socket,
      });

      const connecting = transport.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;

      const internal = transport as unknown as {
        rooms: Map<string, ReturnType<typeof createBanchoRoomState>>;
      };
      const state = createBanchoRoomState('99');
      state.matchType = 'team_versus';
      state.winCondition = 'ScoreV2';
      state.size = 8;
      state.players.set('alice', {
        userId: 1,
        username: 'Alice',
        slot: 0,
        team: 'red',
        mods: [],
        ready: false,
      });
      internal.rooms.set('99', state);
      socket.sent.length = 0;

      // Size-only patch sends only `!mp size`.
      await transport.changeSettings('99', { maxParticipants: 12 });
      expect(socket.sent).toEqual(['PRIVMSG #mp_99 :!mp size 12\r\n']);
      expect(transport.snapshot('99').maxParticipants).toBe(12);

      socket.sent.length = 0;
      await vi.advanceTimersByTimeAsync(100);

      // Team mode + win condition + size sends a single `!mp set` command.
      await transport.changeSettings('99', {
        teamMode: 'head_to_head',
        winCondition: 'accuracy',
        maxParticipants: 6,
      });
      expect(socket.sent).toEqual(['PRIVMSG #mp_99 :!mp set 0 1 6\r\n']);
      const updated = transport.snapshot('99');
      expect(updated.matchType).toBe('head_to_head');
      expect(updated.winCondition).toBe('Accuracy');
      expect(updated.maxParticipants).toBe(6);
      expect(updated.players[0]?.team).toBeNull();

      // syncRoom sends `!mp settings` and the resulting Players/Slot burst prunes departed players.
      socket.sent.length = 0;
      await vi.advanceTimersByTimeAsync(100);
      await transport.syncRoom('99');
      expect(socket.sent).toEqual(['PRIVMSG #mp_99 :!mp settings\r\n']);

      const internalBot = transport as unknown as {
        handleBotMessage: (from: string, target: string, text: string) => void;
      };
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'Players: 1');
      // Still keeps the existing roster until all expected slots arrive.
      expect(transport.snapshot('99').players.map((p) => p.username)).toEqual(['Alice']);
      internalBot.handleBotMessage(
        'BanchoBot',
        '#mp_99',
        'Slot 2  Ready     https://osu.ppy.sh/u/2 Bob [Team Blue]',
      );
      expect(transport.snapshot('99').players.map((p) => p.username)).toEqual(['Bob']);

      // Players: 0 clears stale players immediately.
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'Players: 0');
      expect(transport.snapshot('99').players).toEqual([]);

      // Interleaved BanchoBot notices and joins during `!mp settings` do not cancel stale pruning.
      state.players.set('ghost', {
        userId: 9,
        username: 'Ghost',
        slot: 0,
        team: null,
        mods: [],
        ready: false,
      });
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'Players: 2');
      internalBot.handleBotMessage(
        'BanchoBot',
        '#mp_99',
        'Slot 1  Ready     https://osu.ppy.sh/u/1 Alice',
      );
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'Countdown ends in 10 seconds');
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'All players are ready');
      internalBot.handleBotMessage('BanchoBot', '#mp_99', 'Charlie joined in slot 3.');
      internalBot.handleBotMessage(
        'BanchoBot',
        '#mp_99',
        'Slot 2  Not Ready https://osu.ppy.sh/u/2 Bob',
      );
      expect(transport.snapshot('99').players.map((p) => p.username)).toEqual([
        'Alice',
        'Bob',
        'Charlie',
      ]);

      await transport.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cleans up timed-out createRoom entries without unhandled rejections', async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const socket = new FakeIrcSocket();
      const transport = new IrcMatchTransport({
        host: 'irc.ppy.sh',
        port: 6667,
        username: 'referee',
        password: 'token',
        sendIntervalMs: 30_000,
        pingIntervalMs: 600_000,
        connectSocket: async () => socket as unknown as net.Socket,
      });

      const connecting = transport.connect();
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(':cho.ppy.sh 001 referee :Welcome');
      await connecting;

      // Occupy the send interval so `!mp make` waits longer than the 25s timeout.
      await transport.irc!.privmsg('#lobby', 'occupy');
      const firstCreate = transport.createRoom({
        name: 'First',
        rulesetId: 0,
        teamMode: 'team_versus',
        winCondition: 'score_v2',
        maxParticipants: 8,
      });
      const firstAssertion = expect(firstCreate).rejects.toThrow(
        'Bancho did not confirm room creation.',
      );

      await vi.advanceTimersByTimeAsync(30_000);
      await firstAssertion;
      expect(unhandled).toEqual([]);

      // A subsequent room creation must not consume the expired pending entry.
      await vi.advanceTimersByTimeAsync(30_000);
      const secondCreate = transport.createRoom({
        name: 'Second',
        rulesetId: 0,
        teamMode: 'team_versus',
        winCondition: 'score_v2',
        maxParticipants: 8,
      });
      await vi.advanceTimersByTimeAsync(0);
      socket.pushLine(
        ':BanchoBot!cho@ppy.sh PRIVMSG referee :Created the tournament match https://osu.ppy.sh/mp/55555 Second',
      );
      await vi.advanceTimersByTimeAsync(60_000);
      const snapshot = await secondCreate;
      expect(snapshot.roomId).toBe('55555');

      await transport.disconnect();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      vi.useRealTimers();
    }
  });
});