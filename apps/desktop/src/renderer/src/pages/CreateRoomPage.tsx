import { Fragment, useEffect, useMemo, useState } from 'react';
import { DEFAULT_QUICK_BEST_OF } from '@osmaref/domain';
import { useModel } from '../useOsmaRef';
import { useI18n } from '../i18n';
import { Field, Section } from '../ui';
import { IdInput } from '../components/IdInput';
import { useToast } from '../toast';
import { errorText } from '../errors';
import { collectRefereeMatches, collectStageMatches, type MatchPickEntry } from '../match-pick';

export function CreateRoomPage({ onCreated }: { onCreated: (sessionId: string) => void }) {
  const model = useModel();
  const { t, language } = useI18n();
  const toast = useToast();
  const [mode, setMode] = useState<'referee' | 'configured' | 'quick'>('referee');
  const [tournamentId, setTournamentId] = useState('');
  const [stageIndex, setStageIndex] = useState(0);

  const [quickName, setQuickName] = useState('Quick room');
  const [quickBeatmap, setQuickBeatmap] = useState('');
  const [quickRuleset, setQuickRuleset] = useState(0);
  const [quickMatchType, setQuickMatchType] = useState<'head_to_head' | 'team_versus'>('team_versus');
  // Referee Hub needs multiplayer.write_manage, no longer requested.
  // const [quickTransport, setQuickTransport] = useState<'irc' | 'referee_hub'>('referee_hub');
  const [quickTransport, setQuickTransport] = useState<'irc' | 'referee_hub'>('irc');
  const [quickRoomSize, setQuickRoomSize] = useState(8);

  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const selfUserId = model.state?.user?.userId ?? model.serverStatus?.userId ?? null;
  const selectedTournament = model.tournaments.find((entry) => entry.id === tournamentId) ?? null;
  const selectedStage = selectedTournament?.stages[stageIndex] ?? null;
  const sourceMatches = useMemo(() => {
    if (mode === 'referee') return collectRefereeMatches(model.tournaments, selfUserId);
    if (mode === 'configured') return collectStageMatches(selectedTournament, selectedStage);
    return [];
  }, [mode, model.tournaments, selfUserId, selectedTournament, selectedStage]);
  const visibleMatches = useMemo(() => {
    if (showAll) return sourceMatches;
    const cutoff = now.getTime() - 60 * 60 * 1000;
    return sourceMatches.filter((entry) => Date.parse(entry.match.scheduledAt) >= cutoff);
  }, [sourceMatches, showAll, now]);
  const dayGroups = useMemo(() => {
    const groups: { date: string; entries: MatchPickEntry[] }[] = [];
    for (const entry of visibleMatches) {
      const date = formatUtc(entry.match.scheduledAt).slice(0, 10);
      const last = groups[groups.length - 1];
      if (last && last.date === date) last.entries.push(entry);
      else groups.push({ date, entries: [entry] });
    }
    return groups;
  }, [visibleMatches]);

  useEffect(() => {
    if (tournamentId && model.tournaments.some((entry) => entry.id === tournamentId)) return;
    setTournamentId(model.tournaments[0]?.id ?? '');
  }, [model.tournaments, tournamentId]);

  useEffect(() => {
    if (selectedStage) return;
    setStageIndex(0);
  }, [selectedTournament, selectedStage]);

  const run = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await action();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const openRoom = async (targetTournamentId: string, targetMatchId: string) => {
    if (!targetTournamentId || !targetMatchId) return;
    await run('open', async () => {
      const created = await window.osmaRef.sessions.open({
        tournamentId: targetTournamentId,
        matchId: targetMatchId,
      });
      await model.refreshSessions();
      onCreated(created.id);
    });
  };

  const openQuickRoom = async () => {
    const beatmapId = Number(quickBeatmap);
    const hasBeatmap = Number.isInteger(beatmapId) && beatmapId > 0;
    if (!hasBeatmap && quickTransport === 'referee_hub') {
      toast.error(t('lazer needs a beatmap id.'));
      return;
    }
    if (quickRoomSize === 1) {
      toast.error(t('Room size cannot be 1.'));
      return;
    }
    if (quickRoomSize === 0 && quickTransport !== 'referee_hub') {
      toast.error(t('Room size 0 is only available on lazer.'));
      return;
    }
    await run('quick', async () => {
      const created = await window.osmaRef.sessions.openQuick({
        name: quickName.trim() || 'Quick room',
        beatmapId: hasBeatmap ? beatmapId : null,
        rulesetId: quickRuleset,
        matchType: quickMatchType,
        transport: quickTransport,
        maxParticipants: quickRoomSize,
        bestOf: DEFAULT_QUICK_BEST_OF,
      });
      await model.refreshSessions();
      onCreated(created.id);
    });
  };

  return (
    <div className={mode !== 'quick' ? 'page page-fill' : 'page'}>
      <header className="page-head">
        <div>
          <h1>{t('Create room')}</h1>
        </div>
      </header>

      <div className="card">
        <div className="segmented">
          <button
            type="button"
            className={`segmented-item${mode === 'referee' ? ' active' : ''}`}
            data-testid="mode-referee"
            onClick={() => setMode('referee')}
          >
            {t('Refereed by me')}
          </button>
          <button
            type="button"
            className={`segmented-item${mode === 'configured' ? ' active' : ''}`}
            data-testid="mode-configured"
            onClick={() => setMode('configured')}
          >
            {t('Pick a match')}
          </button>
          <button
            type="button"
            className={`segmented-item${mode === 'quick' ? ' active' : ''}`}
            data-testid="mode-quick"
            onClick={() => setMode('quick')}
          >
            {t('Quick room')}
          </button>
        </div>

        {mode === 'configured' ? (
          <>
            <div className="open-row" data-testid="configured-form">
              <Field label={t('Tournament')}>
                <select
                  value={tournamentId}
                  onChange={(event) => {
                    setTournamentId(event.target.value);
                    setStageIndex(0);
                  }}
                >
                  {model.tournaments.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('Stage')}>
                <select
                  value={selectedStage ? String(stageIndex) : ''}
                  disabled={!selectedTournament?.stages.length}
                  onChange={(event) => setStageIndex(Number(event.target.value) || 0)}
                >
                  {(selectedTournament?.stages ?? []).map((stage, index) => (
                    <option key={`${stage.name}-${index}`} value={String(index)}>
                      {stage.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('Platform')}>
                <select
                  key={selectedTournament?.platform ?? 'stable'}
                  defaultValue={selectedTournament?.platform ?? 'stable'}
                  disabled
                >
                  <option value="stable">stable</option>
                  <option value="lazer">lazer</option>
                </select>
              </Field>
            </div>
          </>
        ) : mode === 'quick' ? (
          <>
            <div className="open-row" data-testid="quick-form">
              <Field label={t('Room name')}>
                <input value={quickName} onChange={(event) => setQuickName(event.target.value)} />
              </Field>
              <Field label={t('Beatmap id')}>
                <IdInput
                  kind="beatmap"
                  value={quickBeatmap}
                  onChange={setQuickBeatmap}
                  placeholder="658127"
                />
              </Field>
              <Field label={t('Ruleset')}>
                <select value={quickRuleset} onChange={(event) => setQuickRuleset(Number(event.target.value))}>
                  <option value={0}>osu!</option>
                  <option value={1}>osu!taiko</option>
                  <option value={2}>osu!catch</option>
                  <option value={3}>osu!mania</option>
                </select>
              </Field>
              <Field label={t('Platform')}>
                <select
                  value={quickTransport}
                  onChange={(event) => setQuickTransport(event.target.value as 'irc' | 'referee_hub')}
                >
                  <option value="irc">stable</option>
                  {/* Referee Hub needs multiplayer.write_manage, no longer requested. */}
                  <option value="referee_hub" disabled>
                    lazer
                  </option>
                </select>
              </Field>
            </div>
            <div className="open-row">
              <Field label={t('Room size')}>
                <input
                  type="number"
                  min={0}
                  max={16}
                  value={quickRoomSize}
                  onChange={(event) => {
                    const value = Math.round(Number(event.target.value));
                    if (Number.isFinite(value)) setQuickRoomSize(Math.min(16, Math.max(0, value)));
                  }}
                />
              </Field>
              <button
                type="button"
                className="primary"
                disabled={busy !== null}
                onClick={() => void openQuickRoom()}
              >
                {busy === 'quick' ? t('Creating…') : t('Create quick room')}
              </button>
            </div>
          </>
        ) : null}
      </div>
      {mode !== 'quick' ? (
        <Section
          title={
            <>
              {t('Match')} | <UtcClock />
            </>
          }
          className="match-pick-section"
          actions={
            <label className="switch">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(event) => setShowAll(event.target.checked)}
              />
              <span className="switch-track" />
              {t('Show all')}
            </label>
          }
        >
          {mode === 'referee' && selfUserId === null ? (
            <p className="muted small">{t('sign in with osu! first')}</p>
          ) : model.tournaments.length === 0 ? (
            <p className="muted small">{t('No tournaments configured.')}</p>
          ) : sourceMatches.length === 0 ? (
            <p className="muted small">
              {mode === 'referee'
                ? t('No matches assigned to you.')
                : t('No matches configured.')}
            </p>
          ) : visibleMatches.length === 0 ? (
            <p className="muted small">{t('No upcoming matches')}</p>
          ) : (
            <div className="match-pick-list">
              {dayGroups.map((group) => (
                <div key={group.date} className="match-pick-day">
                  <span className="match-pick-date">{group.date}</span>
                  <div className="match-pick-day-items">
                    {group.entries.map(({ tournament, stage, match: entry, index }) => {
                      const red =
                        entry.type === 'match'
                          ? tournament.teams.find((team) => team.id === entry.teamRedId)?.name
                          : null;
                      const blue =
                        entry.type === 'match'
                          ? tournament.teams.find((team) => team.id === entry.teamBlueId)?.name
                          : null;
                      const tone = timeTone(entry.scheduledAt);
                      return (
                        <div key={`${tournament.id}:${entry.id}`} className="match-pick">
                          <div className="match-pick-main">
                            <span className={`match-pick-clock${tone ? ` ${tone}` : ''}`}>
                              {formatUtc(entry.scheduledAt).slice(11)}
                            </span>
                            <span className={`match-pick-relative${tone ? ` ${tone}` : ''}`}>
                              {formatRelative(entry.scheduledAt, language)}
                            </span>
                            <span className="match-pick-title">
                              {mode === 'referee' ? (
                                <span className="match-pick-context">
                                  {tournament.abbreviation || tournament.name} / {stage.name}
                                </span>
                              ) : null}
                              <span className="slot-tag">#{index + 1}</span>
                              {entry.type === 'match' ? (
                                <>
                                  <span className="match-pick-team red">{red ?? '?'}</span>
                                  <span className="match-pick-vs">vs</span>
                                  <span className="match-pick-team blue">{blue ?? '?'}</span>
                                </>
                              ) : (
                                entry.teamIds.map((teamId, teamIndex) => (
                                  <Fragment key={teamId}>
                                    {teamIndex > 0 ? (
                                      <span className="match-pick-vs">vs</span>
                                    ) : null}
                                    <span className="match-pick-team">
                                      {tournament.teams.find((team) => team.id === teamId)?.name ??
                                        `Team ${teamId}`}
                                    </span>
                                  </Fragment>
                                ))
                              )}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="ghost small"
                            disabled={busy !== null}
                            onClick={() => void openRoom(tournament.id, entry.id)}
                          >
                            {busy === 'open' ? t('opening…') : t('Create')}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
      ) : null}
    </div>
  );
}

function timeTone(iso: string): 'soon' | 'live' | '' {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return '';
  const diff = target - Date.now();
  if (diff > 0 && diff <= 15 * 60_000) return 'soon';
  if (diff <= 0 && diff >= -60 * 60_000) return 'live';
  return '';
}

function formatRelative(iso: string, locale: string): string {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return '';
  const diff = target - Date.now();
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
    ['second', 1_000],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(diff) >= size) return formatter.format(Math.round(diff / size), unit);
  }
  return formatter.format(0, 'second');
}

function formatUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Ticks on its own so the page does not re-render once per second. */
function UtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return <>{`${now.toISOString().slice(0, 19).replace('T', ' ')} UTC`}</>;
}
