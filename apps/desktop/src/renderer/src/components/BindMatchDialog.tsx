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

  const initial = useMemo(() => {
    const current = tournaments.find((tournament) => tournament.id === session.tournamentId);
    const currentStage = current?.stages.find((stage) =>
      stage.matches.some((match) => match.id === session.matchId),
    );
    if (current && currentStage) {
      return { tournamentId: current.id, stageId: currentStage.id, matchId: session.matchId };
    }
    const first = tournaments.find((tournament) =>
      tournament.stages.some((stage) => stage.matches.length > 0),
    );
    const firstStage = first?.stages.find((stage) => stage.matches.length > 0);
    return {
      tournamentId: first?.id ?? '',
      stageId: firstStage?.id ?? '',
      matchId: firstStage?.matches[0]?.id ?? '',
    };
  }, [tournaments, session.tournamentId, session.matchId]);

  const [tournamentId, setTournamentId] = useState(initial.tournamentId);
  const [stageId, setStageId] = useState(initial.stageId);
  const [matchId, setMatchId] = useState(initial.matchId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tournament = tournaments.find((entry) => entry.id === tournamentId);
  const stage = tournament?.stages.find((entry) => entry.id === stageId);
  const selected = stage?.matches.find((entry) => entry.id === matchId);
  const hasMplink = selected ? selected.result.activeRoomId !== null : false;

  const teamName = (teamId: number) =>
    tournament?.teams.find((team) => team.id === teamId)?.name ?? `Team ${teamId}`;

  const matchLabel = (index: number) => {
    const entry = stage?.matches[index];
    if (!entry) return '';
    const head = `${t('Match')} ${index + 1}`;
    if (entry.type === 'match') {
      return `${head} / ${teamName(entry.teamRedId)} vs ${teamName(entry.teamBlueId)}`;
    }
    return `${head} / ${entry.teamIds.length} teams`;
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
            value={tournamentId}
            disabled={alreadyBound || busy}
            onChange={(event) => {
              const next = tournaments.find((entry) => entry.id === event.target.value);
              const nextStage = next?.stages.find((entry) => entry.matches.length > 0);
              setTournamentId(event.target.value);
              setStageId(nextStage?.id ?? '');
              setMatchId(nextStage?.matches[0]?.id ?? '');
              setError(null);
            }}
          >
            {tournaments.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Stage')}>
          <select
            value={stageId}
            disabled={alreadyBound || busy || !tournament}
            onChange={(event) => {
              const next = tournament?.stages.find((entry) => entry.id === event.target.value);
              setStageId(event.target.value);
              setMatchId(next?.matches[0]?.id ?? '');
              setError(null);
            }}
          >
            {(tournament?.stages ?? []).map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('Match')}>
          <select
            value={matchId}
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
