import { useEffect, useMemo, useState } from 'react';
import {
  sessionEventDisplayCategory,
  sessionEventIsProblem,
  type SessionEvent,
  type SessionEventCategory,
} from '@osmaref/contracts';
import { useModel } from '../useOsmaRef';
import { useI18n } from '../i18n';
import { Empty, formatDateTime } from '../ui';
import { useToast } from '../toast';
import { errorText } from '../errors';

type CategoryFilter = 'all' | 'operation' | 'message' | 'game';

const CATEGORY_FILTERS: CategoryFilter[] = ['all', 'operation', 'message', 'game'];
const EVENT_WINDOW = 5000;

export function LogsPage() {
  const model = useModel();
  const { t } = useI18n();
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(
    model.lobbyLogs[0]?.sessionId ?? null,
  );
  const [events, setEvents] = useState<SessionEvent[]>([]);
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (selectedId && model.lobbyLogs.some((entry) => entry.sessionId === selectedId)) return;
    setSelectedId(model.lobbyLogs[0]?.sessionId ?? null);
  }, [model.lobbyLogs, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setEvents([]);
      return;
    }
    setEvents([]);
    let cancelled = false;
    void (async () => {
      try {
        const next = await window.osmaRef.sessions.getEvents(selectedId, EVENT_WINDOW);
        if (!cancelled) setEvents(next);
      } catch (cause) {
        if (!cancelled) toast.error(errorText(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  useEffect(() => {
    return window.osmaRef.app.onEvent((event) => {
      if (event.type !== 'session_event' || event.event.sessionId !== selectedId) return;
      setEvents((previous) =>
        previous.some((entry) => entry.id === event.event.id)
          ? previous
          : [...previous, event.event].sort((left, right) => left.at.localeCompare(right.at)),
      );
      if (!model.lobbyLogs.some((entry) => entry.sessionId === event.event.sessionId)) {
        void model.refreshLobbyLogs();
      }
    });
  }, [selectedId, model.lobbyLogs, model.refreshLobbyLogs]);

  const selected = model.lobbyLogs.find((entry) => entry.sessionId === selectedId) ?? null;

  const counts = useMemo(() => {
    const result: Record<CategoryFilter, number> = {
      all: events.length,
      operation: 0,
      message: 0,
      game: 0,
    };
    for (const event of events) result[tabCategory(event)] += 1;
    return result;
  }, [events]);

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    return events.filter((event) => {
      if (category !== 'all' && tabCategory(event) !== category) return false;
      if (problemsOnly && !sessionEventIsProblem(event.type)) return false;
      if (!query) return true;
      const haystack = `${event.type}\n${event.summary}\n${payloadText(event.payload)}`;
      return haystack.toLowerCase().includes(query);
    });
  }, [events, category, problemsOnly, search]);

  const exportLog = async () => {
    if (!selectedId) return;
    setBusy(true);
    try {
      const path = await window.osmaRef.sessions.exportLog(selectedId);
      if (path) toast.success(t('exported logs to {path}', { path }));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const deleteLog = async () => {
    if (!selectedId) return;
    const name = selected?.matchName ?? selectedId;
    if (
      !window.confirm(
        t(
          'Delete the room log for "{name}"? This cannot be undone. If the room is still active, new events are recorded in a fresh log.',
          { name },
        ),
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await window.osmaRef.sessions.deleteLog(selectedId);
      setEvents([]);
      setSelectedId(null);
      await model.refreshLobbyLogs();
      toast.success(t('Room log deleted.'));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  if (model.lobbyLogs.length === 0) {
    return (
      <div className="page logs-page">
        <header className="page-head">
          <h1>{t('Lobby logs')}</h1>
        </header>
        <Empty title={t('No room logs yet')} />
      </div>
    );
  }

  return (
    <div className="page logs-page">
      <header className="page-head">
        <div>
          <h1>{t('Lobby logs')}</h1>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className="ghost"
            disabled={!selectedId || busy}
            onClick={() => void exportLog()}
          >
            {t('Export room log')}
          </button>
          <button
            type="button"
            className="ghost danger"
            disabled={!selectedId || busy}
            onClick={() => void deleteLog()}
          >
            {t('Delete room log')}
          </button>
        </div>
      </header>

            
      <div className="audit-layout">
        <aside className="session-list">
          {model.lobbyLogs.map((entry) => (
            <button
              key={entry.sessionId}
              type="button"
              className={`session-item${entry.sessionId === selectedId ? ' active' : ''}`}
              onClick={() => {
                setCategory('all');
                setSelectedId(entry.sessionId);
              }}
            >
              <strong>{entry.matchName}</strong>
              <span className="session-meta muted small">
                <span>{t(entry.status)}</span>
                <span>{entry.transport}</span>
                <span>{t('{count} entries', { count: entry.entryCount })}</span>
              </span>
            </button>
          ))}
        </aside>

        <div className="audit-body">
          {selected ? (
            <div className="card">
              <header className="card-head">
                <div>
                  <h2>{selected.matchName}</h2>
                  <p className="muted small">
                    {t('room {room} ({transport}, best of {bestOf})', {
                      room: selected.roomId ?? '—',
                      transport: selected.transport,
                      bestOf: selected.bestOf,
                    })}
                  </p>
                </div>
                <span className={`pill ${selected.status}`}>{t(selected.status)}</span>
              </header>

              <div className="log-filters">
                {CATEGORY_FILTERS.map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    className={`tab${category === filter ? ' active' : ''}`}
                    onClick={() => setCategory(filter)}
                  >
                    {filter === 'all' ? t('All') : t(categoryLabel(filter))}
                    <span className="tab-count">{counts[filter]}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className={`tab${problemsOnly ? ' active' : ''}`}
                  onClick={() => setProblemsOnly((value) => !value)}
                >
                  {t('Problems')}
                </button>
                <input
                  className="log-search"
                  value={search}
                  aria-label={t('Search')}
                  placeholder={t('Search')}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>

              <div className="timeline">
                {visible.length === 0 ? <p className="muted">{t('No log entries.')}</p> : null}
                {visible.map((event) => {
                  const eventCategory = sessionEventDisplayCategory(event);
                  return (
                    <div key={event.id} className="timeline-row">
                      <span className={`log-category log-category-${eventCategory}`}>
                        {t(categoryLabel(eventCategory))}
                      </span>
                      <span className={`timeline-type ${event.type}`}>{event.type}</span>
                      <span>{event.summary}</span>
                      <span className="muted small">{formatDateTime(event.at)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <Empty title={t('Select a room')} />
          )}
        </div>
      </div>
    </div>
  );
}

function categoryLabel(category: SessionEventCategory): string {
  switch (category) {
    case 'message':
    case 'chat':
      return 'Message';
    case 'game':
      return 'Game';
    default:
      return 'Operation';
  }
}

/** Tab a record belongs to; older `chat` records share the message tab. */
function tabCategory(event: SessionEvent): CategoryFilter {
  const display = sessionEventDisplayCategory(event);
  return display === 'chat' ? 'message' : display;
}

function payloadText(payload: unknown): string {
  if (payload === undefined) return '';
  try {
    return JSON.stringify(payload) ?? '';
  } catch {
    return '';
  }
}
