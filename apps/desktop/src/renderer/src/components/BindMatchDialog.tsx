import { useMemo, useState } from 'react';
import { isRoomOpen, type MatchSession, type Tournament } from '@osmaref/contracts';
import { diffSessionConfig } from '@osmaref/domain';
import { useI18n } from '../i18n';
import { errorText } from '../errors';
import { Field, Modal } from '../ui';

export function BindMatchDialog({
  session,
  tournaments,
  onClose,
  onSave,
  onSync,
}: {
  session: MatchSession;
  tournaments: Tournament[];
  onClose: () => void;
  onSave: (input: { tournamentId: string; matchId: string }) => Promise<void>;
  onSync: () => Promise<void>;
}) {
  const { t } = useI18n();

  const boundTournament = useMemo(
    () =>
      tournaments.find(
        (tournament) =>
          tournament.id === session.tournamentId &&
          tournament.stages.some((stage) =>
            stage.matches.some((match) => match.id === session.matchId),
          ),
      ) ?? null,
    [tournaments, session.tournamentId, session.matchId],
  );
  const alreadyBound = boundTournament !== null;

  const syncDiff = useMemo(
    () => (boundTournament ? diffSessionConfig(session, boundTournament) : null),
    [session, boundTournament],
  );
  const blockingReason = syncDiff?.blockingReasons[0] ?? null;
  const canSync = Boolean(
    alreadyBound &&
      isRoomOpen(session) &&
      !session.chatOnly &&
      syncDiff &&
      syncDiff.hasChanges &&
      syncDiff.blockingReasons.length === 0,
  );

  const expectedPlatform = session.transport === 'referee_hub' ? 'lazer' : 'stable';
  const eligibleTournaments = useMemo(
    () => tournaments.filter((entry) => entry.platform === expectedPlatform),
    [tournaments, expectedPlatform],
  );
  const selectableTournaments = alreadyBound ? tournaments : eligibleTournaments;

  const initial = useMemo(() => {
    const current = tournaments.find((tournament) => tournament.id === session.tournamentId);
    const currentStageIndex = current
      ? current.stages.findIndex((stage) =>
          stage.matches.some((match) => match.id === session.matchId),
        )
      : -1;
    if (current && currentStageIndex >= 0) {
      return {
        tournamentId: current.id,
        stageIndex: currentStageIndex,
        matchId: session.matchId,
      };
    }
    const first = eligibleTournaments.find((tournament) =>
      tournament.stages.some((stage) => stage.matches.length > 0),
    );
    const firstStageIndex = first
      ? first.stages.findIndex((stage) => stage.matches.length > 0)
      : -1;
    const firstStage = first && firstStageIndex >= 0 ? first.stages[firstStageIndex] : undefined;
    return {
      tournamentId: first?.id ?? '',
      stageIndex: firstStageIndex,
      matchId: firstStage?.matches[0]?.id ?? '',
    };
  }, [tournaments, eligibleTournaments, session.tournamentId, session.matchId]);

  const [tournamentId, setTournamentId] = useState(initial.tournamentId);
  const [stageIndex, setStageIndex] = useState(initial.stageIndex);
  const [matchId, setMatchId] = useState(initial.matchId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const boundStageIndex = useMemo(
    () =>
      boundTournament
        ? boundTournament.stages.findIndex((entry) =>
            entry.matches.some((match) => match.id === session.matchId),
          )
        : -1,
    [boundTournament, session.matchId],
  );
  const effectiveTournamentId = alreadyBound ? boundTournament.id : tournamentId;
  const effectiveStageIndex = alreadyBound ? boundStageIndex : stageIndex;
  const effectiveMatchId = alreadyBound ? session.matchId : matchId;

  const tournament = alreadyBound
    ? boundTournament
    : selectableTournaments.find((entry) => entry.id === effectiveTournamentId);
  const stage = effectiveStageIndex >= 0 ? tournament?.stages[effectiveStageIndex] : undefined;
  const selected = stage?.matches.find((entry) => entry.id === effectiveMatchId);
  const hasMplink = selected ? selected.result.activeRoomId !== null : false;

  const teamName = (teamId: number) =>
    tournament?.teams.find((team) => team.id === teamId)?.name ?? `Team ${teamId}`;

  const matchLabel = (index: number) => {
    const entry = stage?.matches[index];
    if (!entry) return '';
    if (entry.type === 'match') {
      return `${t('Match')} ${index + 1} / ${teamName(entry.teamRedId)} vs ${teamName(entry.teamBlueId)}`;
    }
    return `${t('Lobby')} ${index + 1} / ${t('{count} teams', { count: entry.teamIds.length })}`;
  };

  const save = async () => {
    if (!tournamentId || !matchId || alreadyBound || hasMplink) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ tournamentId, matchId });
    } catch (cause) {
      setError(t(errorText(cause)));
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    if (!canSync) return;
    if (
      syncDiff?.changedSections.includes('flow') &&
      !window.confirm(t('Sync tournament configuration? The match flow will be updated.'))
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSync();
    } catch (cause) {
      setError(t(errorText(cause)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t('Competition settings')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          {alreadyBound ? (
            <button
              type="button"
              className="primary"
              onClick={() => void sync()}
              disabled={busy || !canSync}
            >
              {busy ? t('Syncing…') : t('Sync')}
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              onClick={() => void save()}
              disabled={busy || !selected || hasMplink}
            >
              {busy ? t('saving…') : t('Save')}
            </button>
          )}
        </>
      }
    >
      {alreadyBound ? (
        <div className="banner error">{t('This room is already bound to a match.')}</div>
      ) : null}
      {blockingReason ? <div className="banner error">{t(blockingReason)}</div> : null}
      {error ? <div className="banner error">{error}</div> : null}
      {!alreadyBound && hasMplink ? (
        <div className="banner error">{t('That match already has an MP link.')}</div>
      ) : null}
      <div className="form-grid">
        <Field label={t('Tournament')}>
          <select
            value={effectiveTournamentId}
            disabled={alreadyBound || busy}
            onChange={(event) => {
              const next = selectableTournaments.find((entry) => entry.id === event.target.value);
              const nextStageIndex = next
                ? next.stages.findIndex((entry) => entry.matches.length > 0)
                : -1;
              const nextStage = next && nextStageIndex >= 0 ? next.stages[nextStageIndex] : undefined;
              setTournamentId(event.target.value);
              setStageIndex(nextStageIndex);
              setMatchId(nextStage?.matches[0]?.id ?? '');
              setError(null);
            }}
          >
            {selectableTournaments.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Stage')}>
          <select
            value={effectiveStageIndex >= 0 ? String(effectiveStageIndex) : ''}
            disabled={alreadyBound || busy || !tournament}
            onChange={(event) => {
              const nextIndex = event.target.value === '' ? -1 : Number(event.target.value);
              const next = nextIndex >= 0 ? tournament?.stages[nextIndex] : undefined;
              setStageIndex(nextIndex);
              setMatchId(next?.matches[0]?.id ?? '');
              setError(null);
            }}
          >
            {(tournament?.stages ?? []).map((entry, index) => (
              <option key={`${entry.name}-${index}`} value={String(index)}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Match')}>
          <select
            value={effectiveMatchId}
            disabled={alreadyBound || busy || !stage}
            onChange={(event) => {
              setMatchId(event.target.value);
              setError(null);
            }}
          >
            {(stage?.matches ?? []).map((entry, index) => (
              <option key={entry.id} value={entry.id}>
                {matchLabel(index)}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  );
}
