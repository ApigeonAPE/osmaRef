import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, LabeledMappoolSlot, MappoolSlot, RoomPlayer } from '@osmaref/contracts';
import { checkBanchoSlotMessage, type SlotCheckContext } from '@osmaref/domain';
import { buildSlotMatcher } from '../chat-slots';
import { buildChatTeamResolver } from '../chat-team';
import { mergeChatMessages } from '../chat-merge';
import { formatSlotIssue } from '../slot-warning';
import { useModel } from '../useOsmaRef';
import { useI18n } from '../i18n';
import { useSettings } from '../settings';
import { errorText } from '../errors';
import { Icon } from './Icon';
import { formatTime } from '../ui';

export function ChatPanel({
  sessionId,
  transport,
  slots,
  players,
  onSelectSlot,
  slotHint,
  slotCheckContext,
}: {
  sessionId: string;
  transport: 'irc' | 'referee_hub';
  slots?: readonly MappoolSlot[];
  players?: readonly RoomPlayer[];
  onSelectSlot?: (slot: LabeledMappoolSlot) => void;
  slotHint?: (slot: LabeledMappoolSlot) => string;
  slotCheckContext?: SlotCheckContext | null;
}) {
  const model = useModel();
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [inputHistory, setInputHistory] = useState<string[]>([]);
  const inputHistoryIndex = useRef(-1);
  const inputDraft = useRef('');
  const { settings } = useSettings();
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const lastClientHeight = useRef<number | null>(null);
  const splitText = useMemo(() => buildSlotMatcher(slots ?? []), [slots]);
  const resolveAuthorTeam = useMemo(
    () => buildChatTeamResolver(players ?? [], transport),
    [players, transport],
  );
  // IRC sessions chat over Bancho; hub sessions chat over the osu!web API.
  const chatConnected =
    model.state?.connections.find(
      (entry) => entry.kind === (transport === 'irc' ? 'irc' : 'chat'),
    )?.status === 'connected';

  useEffect(() => {
    let cancelled = false;
    setHistory([]);
    void (async () => {
      try {
        const loaded = await window.osmaRef.chat.history(sessionId, 100);
        if (!cancelled) setHistory(loaded);
      } catch {
        // History is best effort; live messages still work.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, chatConnected, transport]);

  const messages = useMemo(
    () =>
      mergeChatMessages(
        history,
        model.messages.filter((message) => message.sessionId === sessionId),
      ),
    [history, model.messages, sessionId],
  );

  const lastHistoryIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]!.id.startsWith('hist:')) return i;
    }
    return -1;
  }, [messages]);

  useLayoutEffect(() => {
    stickToBottom.current = true;
    lastClientHeight.current = listRef.current?.clientHeight ?? null;
  }, [sessionId]);

  useEffect(() => {
    inputHistoryIndex.current = -1;
    inputDraft.current = '';
    try {
      const raw = window.localStorage.getItem(`osmaRef.chat.input.${sessionId}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setInputHistory(
        Array.isArray(parsed)
          ? parsed.filter((value): value is string => typeof value === 'string').slice(-50)
          : [],
      );
    } catch {
      setInputHistory([]);
    }
  }, [sessionId]);

  useLayoutEffect(() => {
    const element = listRef.current;
    if (!element) return;
    lastClientHeight.current = element.clientHeight;
    if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, sessionId, slotCheckContext]);

  useEffect(() => {
    const element = listRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    lastClientHeight.current = element.clientHeight;
    const observer = new ResizeObserver(() => {
      lastClientHeight.current = element.clientHeight;
      if (stickToBottom.current) {
        element.scrollTop = element.scrollHeight;
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const submit = async () => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setError(null);
    try {
      await model.sendChat(sessionId, value);
      const next = [...inputHistory, value].slice(-50);
      setInputHistory(next);
      inputHistoryIndex.current = -1;
      inputDraft.current = '';
      try {
        window.localStorage.setItem(
          `osmaRef.chat.input.${sessionId}`,
          JSON.stringify(next),
        );
      } catch {
        // Input history is best effort.
      }
      setText('');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSending(false);
    }
  };

  const walkHistory = (direction: 1 | -1) => {
    if (inputHistory.length === 0) return;
    if (direction === 1) {
      if (inputHistoryIndex.current === -1) {
        inputDraft.current = text;
      }
      const next = Math.min(inputHistory.length - 1, inputHistoryIndex.current + 1);
      inputHistoryIndex.current = next;
      setText(inputHistory[inputHistory.length - 1 - next]!);
      return;
    }
    if (inputHistoryIndex.current === -1) return;
    const next = inputHistoryIndex.current - 1;
    inputHistoryIndex.current = next;
    setText(next < 0 ? inputDraft.current : inputHistory[inputHistory.length - 1 - next]!);
  };

  return (
    <section className="chat card">
      <div
        className="chat-log"
        ref={listRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          const heightChanged =
            lastClientHeight.current !== null && element.clientHeight !== lastClientHeight.current;
          lastClientHeight.current = element.clientHeight;
          if (heightChanged && stickToBottom.current) {
            element.scrollTop = element.scrollHeight;
            return;
          }
          stickToBottom.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
      >
        {messages.length === 0 ? <p className="muted small pad">{t('No messages yet.')}</p> : null}
        {messages.map((message, index) => {
          const slotResult =
            slotCheckContext &&
            !message.action &&
            !message.system &&
            message.username === 'BanchoBot'
              ? checkBanchoSlotMessage(message.text, slotCheckContext)
              : null;
          const slotWarning = slotResult ? formatSlotIssue(slotResult, t) : null;
          const authorTeam = resolveAuthorTeam(message);
          return (
          <Fragment key={message.id}>
            <div
              className={`chat-line${message.system ? ' system' : ''}${
                message.username === 'BanchoBot' ? ' bot' : ''
              }${message.self ? ' self' : ''}`}
              style={{
                fontFamily: settings.chatFontFamily,
                fontSize: `${settings.chatFontSize}px`,
                lineHeight: settings.chatLineHeight,
              }}
            >
              <span style={{ minWidth: 0 }}>
                <span className="chat-time">{formatTime(message.at)}</span>{' '}
                <span className={`chat-author${authorTeam ? ` ${authorTeam}` : ''}`}>
                  &lt;{message.system ? 'osmaRef' : message.username}&gt;:
                </span>{' '}
                <span className="chat-text">
                  {message.action ? (
                    <ActionText text={message.text} />
                  ) : message.system || !onSelectSlot ? (
                    message.text
                  ) : (
                    splitText(message.text).map((part, partIndex) =>
                      part.type === 'slot' ? (
                        <button
                          key={partIndex}
                          type="button"
                          className="chat-slot"
                          title={slotHint?.(part.slot)}
                          onClick={() => onSelectSlot(part.slot)}
                        >
                          {part.text}
                        </button>
                      ) : (
                        <span key={partIndex}>{part.text}</span>
                      ),
                    )
                  )}
                  {slotWarning ? (
                    <>
                      {' '}
                      <span className="chat-slot-warning">{slotWarning}</span>
                    </>
                  ) : null}
                </span>
              </span>
            </div>
            {index === lastHistoryIndex ? (
              <div className="chat-history-divider" role="separator">
                <span>{t('New message')}</span>
              </div>
            ) : null}
          </Fragment>
          );
        })}
      </div>

      {error ? <div className="banner error small">{error}</div> : null}

      <form
        className="chat-input"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            inputHistoryIndex.current = -1;
            inputDraft.current = event.target.value;
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp' && inputHistory.length > 0) {
              event.preventDefault();
              walkHistory(1);
            } else if (event.key === 'ArrowDown' && inputHistory.length > 0) {
              event.preventDefault();
              walkHistory(-1);
            }
          }}
          aria-label={t('Message')}
          readOnly={sending}
        />
        <button
          type="submit"
          className="primary chat-send"
          disabled={sending || text.trim().length === 0}
          aria-label={t('Send')}
          title={t('Send')}
        >
          <Icon name="send" size="md" />
        </button>
      </form>
    </section>
  );
}

function ActionText({ text }: { text: string }) {
  const match = /^(.+?)\s+\[(https?:\/\/\S+)\s+(.+)\]\s*(.*)$/i.exec(text);
  if (!match) return <em>{text}</em>;
  const [, verb, url, title, suffix] = match;
  return (
    <>
      <em>{verb}</em> [
      <a
        href={url}
        className="chat-link"
        onClick={(event) => {
          event.preventDefault();
          void window.osmaRef.app.openExternal(url!);
        }}
      >
        {title}
      </a>
      ]
      {suffix?.trim() ? ` ${suffix.trim()}` : ''}
    </>
  );
}