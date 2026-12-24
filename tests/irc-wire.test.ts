import { describe, expect, it } from 'vitest';
import type { IrcWireMessage } from '@osmaref/contracts';
import { IrcClient, unwrapCtcpAction } from '@osmaref/adapters';

function connectFake(client: IrcClient) {
  const sent: string[] = [];
  const socket = {
    destroyed: false,
    setEncoding: () => undefined,
    setNoDelay: () => undefined,
    write: (line: string) => {
      sent.push(line);
      return true;
    },
  };
  (client as unknown as { socket: unknown }).socket = socket;
  return sent;
}

function internals(client: IrcClient): { handleLine(line: string): void } {
  return client as unknown as { handleLine(line: string): void };
}

describe('IRC wire observer', () => {
  it('observes each outgoing line before it reaches the socket', () => {
    const seen: IrcWireMessage[] = [];
    const sentOrder: number[] = [];
    const client = new IrcClient({
      host: 'example',
      port: 6667,
      username: 'Me',
      password: 'token',
      sendIntervalMs: 0,
      onWireMessage: (message) => {
        seen.push(message);
        sentOrder.push(seen.length);
      },
    });
    const sent = connectFake(client);
    client.privmsg('#mp_1', 'hello\nworld');
    expect(seen.map((message) => message.text)).toEqual(['hello', 'world']);
    expect(seen.every((message) => message.direction === 'out')).toBe(true);
    expect(seen.every((message) => message.channel === '#mp_1')).toBe(true);
    expect(sent).toHaveLength(2);
    expect(seen).toHaveLength(2);
  });

  it('does not record private messages but records NOTICE in channels', () => {
    const seen: IrcWireMessage[] = [];
    const client = new IrcClient({
      host: 'example',
      port: 6667,
      username: 'Me',
      password: 'token',
      sendIntervalMs: 0,
      onWireMessage: (message) => seen.push(message),
    });
    connectFake(client);
    client.privmsg('BanchoBot', 'private');
    client.notice('#mp_1', 'notice text');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ command: 'NOTICE', channel: '#mp_1' });
  });

  it('records incoming channel messages and keeps ACTION markers', () => {
    const seen: IrcWireMessage[] = [];
    const client = new IrcClient({
      host: 'example',
      port: 6667,
      username: 'Me',
      password: 'token',
      sendIntervalMs: 0,
      onWireMessage: (message) => seen.push(message),
    });
    connectFake(client);
    internals(client).handleLine(':Player!a@b PRIVMSG #mp_1 :hi there');
    internals(client).handleLine(':Player!a@b PRIVMSG Me :private');
    internals(client).handleLine(':Player!a@b NOTICE #mp_1 :notice');
    internals(client).handleLine(':Player!a@b PRIVMSG #mp_1 :\u0001ACTION waves\u0001');

    expect(seen).toHaveLength(3);
    expect(seen[0]).toMatchObject({ direction: 'in', nick: 'Player', text: 'hi there' });
    expect(seen[1]).toMatchObject({ command: 'NOTICE', channel: '#mp_1' });
    expect(seen[2]!.action).toBe(true);
    expect(seen[2]!.text).toBe('\u0001ACTION waves\u0001');
  });

  it('requires a leading CTCP control byte when unwrapping ACTION messages', () => {
    expect(unwrapCtcpAction('\u0001ACTION waves\u0001')).toEqual({ text: 'waves', action: true });
    expect(unwrapCtcpAction('\u0001ACTION waves')).toEqual({ text: 'waves', action: true });
    expect(unwrapCtcpAction('Action required')).toBeNull();
    expect(unwrapCtcpAction('ACTION shot')).toBeNull();
    expect(unwrapCtcpAction('action waves\u0001')).toBeNull();
  });
});
