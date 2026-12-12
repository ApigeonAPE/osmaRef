import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  AUTOMATION_TRIGGERS,
  BUILTIN_WIN_BY_RULE_ID,
  PLATFORM_TEAM_MODES,
  PLATFORM_WIN_CONDITIONS,
  TOURNAMENT_MODES,
  assignSlotLabels,
  normalizeRoomMode,
  type AutomationAction,
  type AutomationTrigger,
  type Platform,
  type RoomWinCondition,
  matchTeamIds,
  validateTournamentReferences,
  type ImportPreview,
  type Match,
  type MatchType,
  type MayumiTournamentSummary,
  type RulesetId,
  type Stage,
  type MappoolBeatmapInfo,
  type StageGroup,
  type Team,
  type Tournament,
  type TournamentMode,
  type ValidationIssue,
  type WinByRule,
} from '@osmaref/contracts';
import { useModel } from '../useOsmaRef';
import { useI18n } from '../i18n';
import { Field, Modal, Section, formatDateTime } from '../ui';
import { IdInput } from '../components/IdInput';
import { ModStack } from '../components/ModBadge';
import { ModSelector } from '../components/ModSelector';
import { useToast } from '../toast';
import { errorText } from '../errors';

const RULESET_LABELS = ['osu!', 'osu!taiko', 'osu!catch', 'osu!mania'];

type WorkspaceView = 'basics' | 'teams' | 'stages' | 'webhooks' | 'automation';
type StageView = 'groups' | 'mappool' | 'flow' | 'winby' | 'matches';

const SLOT_CATEGORY_PATTERN = /^[A-Z0-9]{1,5}$/;
function cleanSlotCategory(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
}

/** Accepts a full MP link, `community/matches/<id>` or a bare room id. */
function parseMpRoomId(raw: string): number | null {
  const match = /(\d+)\s*$/.exec(raw.trim());
  if (!match) return null;
  const roomId = Number(match[1]);
  return Number.isInteger(roomId) && roomId > 0 ? roomId : null;
}

const WORKSPACE_VIEWS: { id: WorkspaceView; label: string }[] = [
  { id: 'basics', label: 'Basics' },
  { id: 'teams', label: 'Teams' },
  { id: 'stages', label: 'Stages' },
  { id: 'webhooks', label: 'Webhooks' },
  { id: 'automation', label: 'Triggers' },
];

function isPoolPlaceholderIssue(issue: ValidationIssue): boolean {
  const [root, stageIndex, collection, , field] = issue.path;
  if (root !== 'stages' || typeof stageIndex !== 'number' || collection !== 'slots') return false;
  if (field === 'label') return issue.message === 'slot label is empty';
  if (field === 'category') return issue.message === 'slot category is empty';
  if (field === 'beatmapId') return issue.message === 'beatmap id must be a positive number';
  return false;
}

function pruneTournamentReferences(tournament: Tournament): void {
  const teamIds = new Set(tournament.teams.map((team) => team.id));
  for (const stage of tournament.stages) {
    for (const group of stage.groups) {
      group.teamIds = group.teamIds.filter((teamId) => teamIds.has(teamId));
    }
    const groupIds = new Set(stage.groups.map((group) => group.id));
    stage.matches = stage.matches.filter((match) => {
      if (match.type === 'match') {
        return teamIds.has(match.teamRedId) && teamIds.has(match.teamBlueId);
      }
      match.teamIds = [...new Set(match.teamIds.filter((teamId) => teamIds.has(teamId)))];
      return match.teamIds.length > 0;
    });
    for (const match of stage.matches) {
      if (match.groupId !== null && !groupIds.has(match.groupId)) match.groupId = null;
    }
  }
}

function hasSlotMods(slot: Stage['slots'][number]): boolean {
  return (
    slot.requiredMods.length > 0 ||
    slot.allowedMods.length > 0 ||
    slot.freemod ||
    slot.freestyle
  );
}

function BeatmapIdField({
  beatmapId,
  cached,
  tournamentId,
  onResolved,
  onChange,
}: {
  beatmapId: number;
  cached: MappoolBeatmapInfo | null;
  tournamentId: string;
  onResolved: (info: MappoolBeatmapInfo | null) => void;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [localInvalid, setLocalInvalid] = useState(false);
  const resolvedRef = useRef(onResolved);
  resolvedRef.current = onResolved;
  const cachedId = cached?.id ?? null;

  useEffect(() => {
    if (beatmapId <= 0) {
      setLocalInvalid(false);
      return;
    }
    if (cachedId === beatmapId) {
      setLocalInvalid(false);
      return;
    }
    let cancelled = false;
    setLocalInvalid(false);
    const timer = window.setTimeout(() => {
      void window.osmaRef.osu
        .lookupBeatmaps({ ids: [beatmapId], tournamentId })
        .then((result) => {
          if (cancelled) return;
          const info = result.beatmaps.find((beatmap) => beatmap.id === beatmapId) ?? null;
          setLocalInvalid(info === null);
          resolvedRef.current(info);
        })
        .catch(() => {
          if (cancelled) return;
          setLocalInvalid(true);
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [beatmapId, cachedId, tournamentId]);

  return (
    <IdInput
      kind="beatmap"
      value={beatmapId > 0 ? String(beatmapId) : ''}
      placeholder={t('Beatmap id')}
      aria-invalid={beatmapId <= 0 || localInvalid}
      onChange={onChange}
    />
  );
}

export function TournamentsPage() {
  const model = useModel();
  const { t } = useI18n();
  const toast = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Tournament | null>(null);
  const draftRef = useRef<Tournament | null>(null);
  draftRef.current = draft;
  const [dirty, setDirty] = useState(false);
  const [activeStageId, setActiveStageId] = useState<string | null>(null);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('basics');
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [browseView, setBrowseView] = useState<'local' | 'mayumi'>('local');
  const [mayumiList, setMayumiList] = useState<MayumiTournamentSummary[] | null>(null);
  const [mayumiAll, setMayumiAll] = useState(false);
  const [mayumiBusy, setMayumiBusy] = useState(false);
  const [mayumiDownloading, setMayumiDownloading] = useState<string | null>(null);
  const [mayumiError, setMayumiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [memberInput, setMemberInput] = useState<Record<number, string>>({});
  const [mappoolRequest, setMappoolRequest] = useState(0);

  useEffect(() => {
    if (selectedId === null) {
      setDraft(null);
      return;
    }
    if (dirty) return;
    const target = model.tournaments.find((entry) => entry.id === selectedId);
    if (!target) {
      setSelectedId(null);
      setDraft(null);
      return;
    }
    setDraft(structuredClone(target));
    setActiveStageId((previous) =>
      previous && target.stages.some((stage) => stage.id === previous)
        ? previous
        : target.stages[0]?.id ?? null,
    );
  }, [model.tournaments, selectedId, dirty]);

  const issues = useMemo(() => (draft ? validateTournamentReferences(draft) : []), [draft]);
  const visibleIssues = issues.filter((issue) => !isPoolPlaceholderIssue(issue));

  const edit = (mutator: (tournament: Tournament) => void) => {
    setDraft((previous) => {
      if (!previous) return previous;
      const next = structuredClone(previous);
      mutator(next);
      return next;
    });
    setDirty(true);
  };

  const select = (id: string) => {
    if (dirty && !window.confirm(t('Discard unsaved changes?'))) return;
    setDirty(false);
    setSelectedId(id);
    setActiveStageId(null);
    setWorkspaceView('basics');
  };

  const closeDetail = () => {
    if (dirty && !window.confirm(t('Discard unsaved changes?'))) return;
    setDirty(false);
    setSelectedId(null);
    setDraft(null);
    setActiveStageId(null);
    setWorkspaceView('basics');
  };

  const save = async () => {
    if (!draft) return;
    const unnamedStage = draft.stages.find((stage) => !stage.name.trim());
    if (unnamedStage) {
      toast.error(t('Stage name is required'));
      setActiveStageId(unnamedStage.id);
      setWorkspaceView('stages');
      return;
    }
    const payload = structuredClone(draft);
    for (const stage of payload.stages) {
      for (const slot of stage.slots) slot.category = cleanSlotCategory(slot.category);
      assignSlotLabels(stage.slots);
    }
    const incompleteStage = payload.stages.find((stage) =>
      stage.slots.some(
        (slot) => !SLOT_CATEGORY_PATTERN.test(slot.category) || slot.beatmapId <= 0,
      ),
    );
    if (incompleteStage) {
      setActiveStageId(incompleteStage.id);
      setWorkspaceView('stages');
      setMappoolRequest((value) => value + 1);
      return;
    }
    const referenceIssues = validateTournamentReferences(payload).filter(
      (issue) => !isPoolPlaceholderIssue(issue),
    );
    if (referenceIssues.length > 0) {
      const issue = referenceIssues[0]!;
      const stageIndex = issue.path[0] === 'stages' ? issue.path[1] : null;
      if (typeof stageIndex === 'number') {
        const stage = payload.stages[stageIndex];
        if (stage) setActiveStageId(stage.id);
        setWorkspaceView('stages');
      } else {
        setWorkspaceView('teams');
      }
      // The banner above the editor lists every issue with its full path.
      toast.error(t('Configuration issues'));
      return;
    }
    setBusy(true);
    try {
      const saved = await model.saveTournament(payload);
      if (draftRef.current === draft) {
        setDraft(structuredClone(saved));
        setDirty(false);
      }
      toast.success(t('saved as revision {revision}', { revision: saved.revision }));
    } catch (cause) {
      toast.error(t(errorText(cause)));
      // Keep the dirty draft, but make the latest revision available when reopened.
      void model.refreshTournaments().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const createTournament = async () => {
    setBusy(true);
    try {
      const created = await window.osmaRef.tournaments.create('New tournament');
      await model.refreshTournaments();
      setDirty(false);
      setSelectedId(created.id);
      setDraft(structuredClone(created));
      setActiveStageId(null);
      setWorkspaceView('basics');
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeTournament = async () => {
    if (!draft) return;
    const name = draft.name;
    if (!window.confirm(t('Delete "{name}"? This cannot be undone.', { name }))) return;
    setBusy(true);
    try {
      await window.osmaRef.tournaments.remove(draft.id);
      await Promise.all([model.refreshTournaments(), model.refreshSessions()]);
      setDirty(false);
      setSelectedId(null);
      setDraft(null);
      toast.success(t('Deleted: {name}', { name }));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeTournamentEntry = async (entry: Tournament) => {
    if (!window.confirm(t('Delete "{name}"? This cannot be undone.', { name: entry.name }))) return;
    try {
      await window.osmaRef.tournaments.remove(entry.id);
      await Promise.all([model.refreshTournaments(), model.refreshSessions()]);
      if (selectedId === entry.id) {
        setDirty(false);
        setSelectedId(null);
        setDraft(null);
      }
      toast.success(t('Deleted: {name}', { name: entry.name }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const importFromFile = async () => {
    try {
      const preview = await window.osmaRef.tournaments.importFile();
      if (preview) setImportPreview(preview);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const importFromBracket = async () => {
    try {
      const preview = await window.osmaRef.tournaments.importBracket();
      if (preview) setImportPreview(preview);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const applyImport = async () => {
    if (!importPreview) return;
    setBusy(true);
    try {
      const saved = await window.osmaRef.tournaments.applyImport(importPreview);
      await model.refreshTournaments();
      setImportPreview(null);
      setDirty(false);
      setSelectedId(saved.id);
      setDraft(structuredClone(saved));
      setActiveStageId(null);
      setWorkspaceView('basics');
      toast.success(t('Imported: {name}', { name: saved.name }));
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const loadMayumi = async () => {
    setMayumiBusy(true);
    setMayumiError(null);
    try {
      setMayumiList(await window.osmaRef.mayumi.list());
    } catch (cause) {
      setMayumiList([]);
      setMayumiError(errorText(cause));
    } finally {
      setMayumiBusy(false);
    }
  };

  useEffect(() => {
    if (browseView === 'mayumi' && mayumiList === null) void loadMayumi();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browseView]);

  const visibleMayumi = useMemo(
    () => (mayumiList ?? []).filter((entry) => mayumiAll || entry.open),
    [mayumiList, mayumiAll],
  );

  const downloadMayumi = async (abbreviation: string) => {
    setMayumiDownloading(abbreviation);
    setMayumiError(null);
    try {
      const preview = await window.osmaRef.mayumi.preview(abbreviation, 'stable');
      const saved = await window.osmaRef.tournaments.applyImport(preview);
      await model.refreshTournaments();
      setDirty(false);
      setSelectedId(saved.id);
      setDraft(structuredClone(saved));
      setActiveStageId(null);
      setWorkspaceView('basics');
      toast.success(t('Imported: {name}', { name: saved.name }));
    } catch (cause) {
      setMayumiError(errorText(cause));
    } finally {
      setMayumiDownloading(null);
    }
  };

  const exportTournament = async () => {
    if (!draft) return;
    try {
      const path = await window.osmaRef.tournaments.exportFile(draft.id);
      if (path) toast.success(t('exported to {path}', { path }));
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const activeStage =
    draft?.stages.find((stage) => stage.id === activeStageId) ?? draft?.stages[0] ?? null;

  return (
    <div className={`page tournaments-page${selectedId !== null ? ' detail-page' : ''}`}>
                  
      {selectedId !== null && draft ? (
        <>
          <header className="page-head">
            <div className="detail-head">
              <button type="button" className="ghost small" disabled={busy} onClick={closeDetail}>
                ← {t('Back')}
              </button>
              <h1>{draft.name}</h1>
            </div>
            <div className="row-actions">
              <button type="button" className="ghost" onClick={() => void exportTournament()}>
                {t('Export')}
              </button>
              <button
                type="button"
                className="ghost danger"
                disabled={busy}
                onClick={() => void removeTournament()}
              >
                {t('Delete tournament')}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!draft || busy}
                onClick={() => void save()}
              >
                {busy ? t('saving…') : dirty ? t('Save changes') : t('Saved')}
              </button>
            </div>
          </header>

          <div className="editor-panel">
            {!draft ? (
              <Section title={t('No tournament selected')} />
            ) : (
              <>
                {visibleIssues.length > 0 ? (
                  <div className="banner warn">
                    <strong>{t('Configuration issues')}</strong>
                    <ul>
                      {visibleIssues.slice(0, 8).map((issue, index) => (
                        <li key={index}>
                          {issue.path.join('.')}: {issue.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <fieldset className="editor-fieldset" disabled={busy}>
                  <div className="workspace-grid">
                  <nav className="workspace-nav">
                    {WORKSPACE_VIEWS.map((view) => (
                      <button
                        key={view.id}
                        type="button"
                        className={`workspace-nav-item${workspaceView === view.id ? ' active' : ''}`}
                        onClick={() => setWorkspaceView(view.id)}
                      >
                        {t(view.label)}
                      </button>
                    ))}
                  </nav>

                  <div className={`workspace-body view-${workspaceView}`}>
                    {workspaceView === 'basics' ? (
                      <Section title={t('Basics')}>
                        <div className="form-grid">
                          <Field label={t('Name')}>
                            <input
                              value={draft.name}
                              onChange={(event) => edit((next) => (next.name = event.target.value))}
                            />
                          </Field>
                          <Field label={t('Abbreviation')}>
                            <input
                              value={draft.abbreviation}
                              maxLength={10}
                              onChange={(event) =>
                                edit(
                                  (next) =>
                                    (next.abbreviation = event.target.value.toUpperCase().slice(0, 10)),
                                )
                              }
                            />
                          </Field>
                          <Field label={t('Platform')}>
                            <select
                              value={draft.platform}
                              onChange={(event) =>
                                edit((next) => {
                                  const platform = event.target.value as Platform;
                                  next.platform = platform;
                                  for (const stage of next.stages) {
                                    for (const match of stage.matches) {
                                      match.roomMode = normalizeRoomMode(platform, match.roomMode);
                                    }
                                  }
                                })
                              }
                            >
                              <option value="stable">stable</option>
                              <option value="lazer">lazer</option>
                            </select>
                          </Field>
                          <Field label={t('Mode')}>
                            <select
                              value={draft.mode}
                              onChange={(event) =>
                                edit((next) => (next.mode = event.target.value as TournamentMode))
                              }
                            >
                              {TOURNAMENT_MODES.map((mode) => (
                                <option key={mode} value={mode}>
                                  {modeLabel(mode)}
                                </option>
                              ))}
                            </select>
                          </Field>
                          <Field label={t('Team Size')}>
                            <input
                              type="number"
                              min={1}
                              max={16}
                              value={draft.teamSize}
                              onChange={(event) =>
                                edit(
                                  (next) =>
                                    (next.teamSize = Math.max(
                                      1,
                                      Math.min(16, Number(event.target.value) || 1),
                                    )),
                                )
                              }
                            />
                          </Field>
                          <Field label={t('Ruleset')}>
                            <span>
                              {draft.mode === 'osu'
                                ? t('Native beatmap mode')
                                : draft.mode === 'multi'
                                  ? t('Per-beatmap mode')
                                  : modeLabel(draft.mode)}
                            </span>
                          </Field>
                          {draft.source?.provider === 'mayumi' ? (
                            <>
                              <Field label={t('Source')}>
                                <span>Mayumi</span>
                              </Field>
                              <Field label={t('Tracing')}>
                                <span className="switch">
                                  <input
                                    type="checkbox"
                                    checked={draft.source.tracing}
                                    onChange={(event) =>
                                      edit((next) => {
                                        if (next.source) next.source.tracing = event.target.checked;
                                      })
                                    }
                                  />
                                  <span className="switch-track" />
                                </span>
                              </Field>
                            </>
                          ) : null}
                        </div>
                        <p className="muted small">
                          {t('id {id}, rev {revision}, updated {date}', {
                            id: draft.id,
                            revision: draft.revision,
                            date: formatDateTime(draft.updatedAt),
                          })}
                        </p>
                      </Section>
                    ) : null}

                    {workspaceView === 'teams' ? (
                      <TeamsEditor
                        draft={draft}
                        edit={edit}
                        memberInput={memberInput}
                        setMemberInput={setMemberInput}
                      />
                    ) : null}

                    {workspaceView === 'stages' ? (
                      <StagesEditor
                        draft={draft}
                        edit={edit}
                        activeStage={activeStage}
                        onSelectStage={setActiveStageId}
                        mappoolRequest={mappoolRequest}
                      />
                    ) : null}

                    {workspaceView === 'webhooks' ? (
                      <WebhooksEditor draft={draft} edit={edit} />
                    ) : null}

                    {workspaceView === 'automation' ? (
                      <AutomationEditor draft={draft} edit={edit} />
                    ) : null}
                  </div>
                </div>
                </fieldset>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <header className="page-head">
            <div>
              <h1>{t('Tournaments')}</h1>
            </div>
          </header>

          <div className="management-layout">
            <aside className="management-sidebar">
              <div className="management-group">
                <span className="management-group-title">{t('Browse')}</span>
                <button
                  type="button"
                  className={`management-item${browseView === 'local' ? ' active' : ''}`}
                  onClick={() => setBrowseView('local')}
                >
                  <span>{t('Local tournaments')}</span>
                  <span className="management-count">{model.tournaments.length}</span>
                </button>
                <button
                  type="button"
                  className={`management-item${browseView === 'mayumi' ? ' active' : ''}`}
                  onClick={() => setBrowseView('mayumi')}
                >
                  <span>{t('Mayumi')}</span>
                  {mayumiList === null ? null : (
                    <span className="management-count">{visibleMayumi.length}</span>
                  )}
                </button>
              </div>
              <div className="management-group">
                <span className="management-group-title">{t('Operation')}</span>
                <button
                  type="button"
                  className="management-item"
                  onClick={() => setImportOpen(true)}
                >
                  {t('Import')}
                </button>
                <button
                  type="button"
                  className="management-item"
                  disabled={busy}
                  onClick={() => void createTournament()}
                >
                  {t('+ New')}
                </button>
              </div>
            </aside>

            <section className="management-content">
              {browseView === 'mayumi' ? (
                <>
                  <div className="management-content-head">
                    <h2>{t('Mayumi')}</h2>
                    <div className="mayumi-actions">
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={mayumiAll}
                          onChange={(event) => setMayumiAll(event.target.checked)}
                        />
                        <span className="switch-track" />
                        {t('Show all')}
                      </label>
                      <button
                        type="button"
                        className="mayumi-refresh"
                        title={t('Refresh')}
                        disabled={mayumiBusy}
                        onClick={() => void loadMayumi()}
                      />
                    </div>
                  </div>
                  {mayumiError ? <p className="muted small">{mayumiError}</p> : null}
                  <div className="tournament-list">
                    {visibleMayumi.map((entry) => (
                      <div
                        key={entry.abbreviation}
                        className={`tournament-item mayumi-item${
                          mayumiDownloading === entry.abbreviation ? ' loading' : ''
                        }`}
                      >
                        <div className="mayumi-meta">
                          <span className="list-name">{entry.name}</span>
                          <span className="muted small">{entry.abbreviation}</span>
                        </div>
                        <button
                          type="button"
                          className="mayumi-download"
                          title={t('Download')}
                          disabled={mayumiDownloading !== null}
                          onClick={() => void downloadMayumi(entry.abbreviation)}
                        />
                      </div>
                    ))}
                    {mayumiList && visibleMayumi.length === 0 && !mayumiError ? (
                      <p className="muted small">{t('No tournaments in progress')}</p>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div className="management-content-head">
                    <h2>{t('Local tournaments')}</h2>
                  </div>
                  <div className="tournament-list">
                    {model.tournaments.map((entry) => (
                      <div key={entry.id} className="tournament-item mayumi-item">
                        <button
                          type="button"
                          className="mayumi-open"
                          onClick={() => select(entry.id)}
                        >
                          <span className="list-name">{entry.name}</span>
                          <span className="muted small">
                            {entry.abbreviation},{' '}
                            {t('{count} team(s)', { count: entry.teams.length })}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="mayumi-delete"
                          title={t('Delete tournament')}
                          onClick={() => void removeTournamentEntry(entry)}
                        />
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>
          </div>
        </>
      )}

      {importOpen ? (
        <Modal title={t('Import')} onClose={() => setImportOpen(false)}>
          <div className="import-options">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setImportOpen(false);
                void importFromFile();
              }}
            >
              {t('Import file')}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setImportOpen(false);
                void importFromBracket();
              }}
            >
              {t('Import bracket.json')}
            </button>
          </div>
        </Modal>
      ) : null}

      {importPreview ? (
        <Modal
          title={t('Import preview')}
          onClose={() => setImportPreview(null)}
          footer={
            <>
              <button type="button" className="ghost" onClick={() => setImportPreview(null)}>
                {t('Cancel')}
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void applyImport()}>
                {t('Import as new tournament')}
              </button>
            </>
          }
        >
          <p>
            <strong>{importPreview.tournament.name}</strong>, revision{' '}
            {importPreview.tournament.revision},{' '}
            {t(importPreview.provider === 'mayumi' ? 'from Mayumi' : 'from file')}
          </p>
          {importPreview.notes.length > 0 ? (
            <div className="banner info">
              <strong>{t('Conversion notes')}</strong>
              <ul>
                {importPreview.notes.map((note, index) => (
                  <li key={index}>{note}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {importPreview.issues.length > 0 ? (
            <div className="banner warn">
              <strong>{t('References to review')}</strong>
              <ul>
                {importPreview.issues.map((issue, index) => (
                  <li key={index}>
                    {issue.path.join('.')}: {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}

function TeamsEditor({
  draft,
  edit,
  memberInput,
  setMemberInput,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  memberInput: Record<number, string>;
  setMemberInput: Dispatch<SetStateAction<Record<number, string>>>;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [pendingTeams, setPendingTeams] = useState<Set<number>>(new Set());

  const addTeam = () => {
    const nextId = draft.teams.reduce((max, team) => Math.max(max, team.id), -1) + 1;
    edit((next) =>
      next.teams.push({
        id: nextId,
        name: `Team ${nextId + 1}`,
        captainUserId: null,
        members: [],
        seed: null,
      }),
    );
  };

  const addMember = async (team: Team) => {
    const raw = (memberInput[team.id] ?? '').trim();
    if (!raw || pendingTeams.has(team.id)) return;
    const numeric = /^\d+$/.test(raw.replace(/^#/, ''))
      ? Number(raw.replace(/^#/, ''))
      : null;
    const userId = numeric !== null && Number.isInteger(numeric) && numeric > 0 ? numeric : null;
    setPendingTeams((previous) => new Set(previous).add(team.id));
    try {
      let user;
      try {
        user =
          userId !== null
            ? await window.osmaRef.osu.lookupUser(userId)
            : await window.osmaRef.osu.lookupUserByName(raw);
      } catch (cause) {
        if (userId === null || raw.startsWith('#')) throw cause;
        user = await window.osmaRef.osu.lookupUserByName(raw);
      }
      edit((next) => {
        const target = next.teams.find((entry) => entry.id === team.id);
        if (!target || target.members.some((member) => member.userId === user.userId)) return;
        target.members.push({ userId: user.userId, username: user.username });
      });
      setMemberInput((previous) => ({ ...previous, [team.id]: '' }));
    } catch (cause) {
      const message = t(errorText(cause));
      toast.error(
        userId !== null
          ? t('user lookup failed for #{id}: {message}', {
              id: userId,
              message,
            })
          : t('user lookup failed for {name}: {message}', {
              name: raw,
              message,
            }),
      );
    } finally {
      setPendingTeams((previous) => {
        const next = new Set(previous);
        next.delete(team.id);
        return next;
      });
    }
  };

  const affectedMatches = (teamId: number): number =>
    draft.stages.reduce(
      (total, stage) =>
        total +
        stage.matches.filter((match) =>
          match.type === 'match'
            ? match.teamRedId === teamId || match.teamBlueId === teamId
            : match.teamIds.includes(teamId),
        ).length,
      0,
    );

  return (
    <Section
      title={t('Teams and roster')}
      actions={
        <button type="button" className="ghost small" onClick={addTeam}>
          {t('+ Team')}
        </button>
      }
    >
      {draft.teams.length === 0 ? <p className="muted small">{t('No teams yet.')}</p> : null}
      <div className="team-editor-list">
        {draft.teams.map((team) => (
          <div className="team-editor" key={team.id}>
            <div className="team-editor-head">
              <input
                className="team-name-input"
                value={team.name}
                onChange={(event) =>
                  edit((next) => {
                    const target = next.teams.find((entry) => entry.id === team.id);
                    if (target) target.name = event.target.value;
                  })
                }
              />
              <label className="inline-field">
                {t('Seed')}
                <input
                  type="number"
                  min={0}
                  value={team.seed ?? ''}
                  onChange={(event) =>
                    edit((next) => {
                      const target = next.teams.find((entry) => entry.id === team.id);
                      if (!target) return;
                      const value = event.target.value.trim();
                      target.seed = value === '' ? null : Math.max(0, Math.floor(Number(value)));
                    })
                  }
                />
              </label>
              <label className="inline-field">
                {t('Captain')}
                <select
                  value={team.captainUserId ?? ''}
                  onChange={(event) =>
                    edit((next) => {
                      const target = next.teams.find((entry) => entry.id === team.id);
                      if (!target) return;
                      target.captainUserId = event.target.value ? Number(event.target.value) : null;
                    })
                  }
                >
                  <option value="">—</option>
                  {team.members.map((member) => (
                    <option key={member.userId} value={member.userId}>
                      {member.username || `#${member.userId}`}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="ghost small danger"
                onClick={() => {
                  const count = affectedMatches(team.id);
                  if (
                    !window.confirm(
                      t('Delete team "{name}"? {count} matches referencing it will be removed.', {
                        name: team.name,
                        count,
                      }),
                    )
                  ) {
                    return;
                  }
                  edit((next) => {
                    next.teams = next.teams.filter((entry) => entry.id !== team.id);
                    pruneTournamentReferences(next);
                  });
                }}
              >
                ×
              </button>
            </div>
            <div className="member-chips">
              {team.members.map((member) => (
                <span className="member-chip" key={member.userId}>
                  {member.username || `#${member.userId}`}
                  <button
                    type="button"
                    className="member-remove"
                    onClick={() =>
                      edit((next) => {
                        const target = next.teams.find((entry) => entry.id === team.id);
                        if (!target) return;
                        target.members = target.members.filter(
                          (entry) => entry.userId !== member.userId,
                        );
                        if (target.captainUserId === member.userId) target.captainUserId = null;
                      })
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
              <IdInput
                kind="user"
                allowUsername
                className="compact-input"
                value={memberInput[team.id] ?? ''}
                disabled={pendingTeams.has(team.id)}
                onChange={(value) => setMemberInput((previous) => ({ ...previous, [team.id]: value }))}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  void addMember(team);
                }}
                placeholder={t('user id')}
              />
              <button
                type="button"
                className="ghost small"
                disabled={pendingTeams.has(team.id) || !(memberInput[team.id] ?? '').trim()}
                onClick={() => void addMember(team)}
              >
                {t('+ player')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function StagesEditor({
  draft,
  edit,
  activeStage,
  onSelectStage,
  mappoolRequest,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  activeStage: Stage | null;
  onSelectStage: (id: string | null) => void;
  mappoolRequest: number;
}) {
  const { t } = useI18n();
  const [stageView, setStageView] = useState<StageView>('mappool');

  useEffect(() => {
    setStageView('mappool');
  }, [mappoolRequest]);

  const addStage = () => {
    const id = `stage_${Date.now().toString(36)}`;
    edit((next) => {
      const order = next.stages.length;
      next.stages.push({
        id,
        name: `Stage ${order + 1}`,
        order,
        type: 'knockout',
        groups: [],
        bestOf: 9,
        winCondition: 'score_v2',
        winByRuleId: BUILTIN_WIN_BY_RULE_ID,
        slots: [],
        flow: {
          id: `flow_${id}`,
          name: `Stage ${order + 1} flow`,
          phases: [
            {
              id: `phase_ban_${id}`,
              action: 'ban',
              countPerTeam: 1,
              phaseOrder: 'abab',
            },
            {
              id: `phase_pick_${id}`,
              action: 'pick',
              countPerTeam: 4,
              phaseOrder: 'abab',
            },
          ],
          triggers: [],
        },
        matches: [],
      });
    });
    onSelectStage(id);
    setStageView('mappool');
  };

  const stageIndex = activeStage
    ? draft.stages.findIndex((stage) => stage.id === activeStage.id)
    : -1;
  const resolvedStageView: StageView =
    activeStage?.type !== 'group' && stageView === 'groups' ? 'mappool' : stageView;

  return (
    <Section
      title={t('Stages')}
      actions={
        <button type="button" className="ghost small" onClick={addStage}>
          {t('+ Stage')}
        </button>
      }
    >
      {draft.stages.length === 0 ? (
        <p className="muted small">{t('No stages yet.')}</p>
      ) : (
        <div className="session-tabs">
          {draft.stages.map((stage) => (
            <button
              key={stage.id}
              type="button"
              className={`tab${stage.id === activeStage?.id ? ' active' : ''}`}
              onClick={() => onSelectStage(stage.id)}
            >
              {stage.name}
            </button>
          ))}
        </div>
      )}

      {activeStage && stageIndex >= 0 ? (
        <>
          <div className="form-grid stage-form-grid">
            <Field label={t('Stage name')}>
              <input
                value={activeStage.name}
                onChange={(event) =>
                  edit((next) => {
                    next.stages[stageIndex]!.name = event.target.value;
                  })
                }
              />
            </Field>
            <Field label={t('Stage type')}>
              <select
                value={activeStage.type}
                onChange={(event) => {
                  const type = event.target.value as 'group' | 'knockout';
                  edit((next) => {
                    next.stages[stageIndex]!.type = type;
                  });
                  if (type !== 'group') setStageView('mappool');
                }}
              >
                <option value="group">{t('Group stage')}</option>
                <option value="knockout">{t('Knockout')}</option>
              </select>
            </Field>
            {draft.platform === 'stable' ? (
              <Field label={t('Win condition')}>
                <select
                  value={activeStage.winCondition}
                  onChange={(event) =>
                    edit((next) => {
                      next.stages[stageIndex]!.winCondition = event.target.value as RoomWinCondition;
                    })
                  }
                >
                  {PLATFORM_WIN_CONDITIONS.stable.map((condition) => (
                    <option key={condition} value={condition}>
                      {winConditionLabel(condition)}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>

          <div className="stage-form-footer">
            <p className="muted small">{t('Set BO, protects and bans in Match flow.')}</p>
            <button
              type="button"
              className="ghost small danger"
              onClick={() => {
                edit((next) => {
                  next.stages = next.stages.filter((stage) => stage.id !== activeStage.id);
                  pruneTournamentReferences(next);
                });
                onSelectStage(null);
              }}
            >
              {t('Delete stage')}
            </button>
          </div>

          <div className="stage-view-tabs">
            {activeStage.type === 'group' ? (
              <button
                type="button"
                className={`tab${resolvedStageView === 'groups' ? ' active' : ''}`}
                onClick={() => setStageView('groups')}
              >
                {t('Groups')}
              </button>
            ) : null}
            <button
              type="button"
              className={`tab${resolvedStageView === 'mappool' ? ' active' : ''}`}
              onClick={() => setStageView('mappool')}
            >
              {t('Mappool')}
            </button>
            <button
              type="button"
              className={`tab${resolvedStageView === 'flow' ? ' active' : ''}`}
              onClick={() => setStageView('flow')}
            >
              {t('Match flow')}
            </button>
            <button
              type="button"
              className={`tab${resolvedStageView === 'winby' ? ' active' : ''}`}
              onClick={() => setStageView('winby')}
            >
              {t('Win-by')}
            </button>
            <button
              type="button"
              className={`tab${resolvedStageView === 'matches' ? ' active' : ''}`}
              onClick={() => setStageView('matches')}
            >
              {t('Matches')}
            </button>
          </div>

          {resolvedStageView === 'groups' && activeStage.type === 'group' ? (
            <GroupsEditor draft={draft} edit={edit} stage={activeStage} stageIndex={stageIndex} />
          ) : null}
          {resolvedStageView === 'mappool' ? (
            <PoolEditor
              draft={draft}
              edit={edit}
              stage={activeStage}
              stageIndex={stageIndex}
            />
          ) : null}
          {resolvedStageView === 'flow' ? (
            <FlowEditor draft={draft} edit={edit} stage={activeStage} stageIndex={stageIndex} />
          ) : null}
          {resolvedStageView === 'winby' ? (
            <WinByEditor edit={edit} stage={activeStage} stageIndex={stageIndex} />
          ) : null}
          {resolvedStageView === 'matches' ? (
            <MatchesEditor draft={draft} edit={edit} stage={activeStage} stageIndex={stageIndex} />
          ) : null}
        </>
      ) : null}
    </Section>
  );
}

function GroupsEditor({
  draft,
  edit,
  stage,
  stageIndex,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
}) {
  const { t } = useI18n();

  const addGroup = () => {
    const id = `group_${Date.now().toString(36)}`;
    edit((next) =>
      next.stages[stageIndex]!.groups.push({ id, name: `Group ${stage.groups.length + 1}`, teamIds: [] }),
    );
  };

  const toggleTeam = (group: StageGroup, teamId: number) => {
    edit((next) => {
      const target = next.stages[stageIndex]!.groups.find((entry) => entry.id === group.id);
      if (!target) return;
      target.teamIds = target.teamIds.includes(teamId)
        ? target.teamIds.filter((id) => id !== teamId)
        : [...target.teamIds, teamId];
    });
  };

  return (
    <div className="flow-card">
      <div className="panel-head">
        <button type="button" className="ghost small" onClick={addGroup}>
          {t('+ Group')}
        </button>
      </div>
      {stage.groups.length === 0 ? <p className="muted small">{t('No groups yet.')}</p> : null}
      {stage.groups.map((group) => (
        <div className="group-editor" key={group.id}>
          <div className="row">
            <input
              value={group.name}
              onChange={(event) =>
                edit((next) => {
                  const target = next.stages[stageIndex]!.groups.find(
                    (entry) => entry.id === group.id,
                  );
                  if (target) target.name = event.target.value;
                })
              }
            />
            <button
              type="button"
              className="ghost small danger"
              onClick={() =>
                edit((next) => {
                  next.stages[stageIndex]!.groups = next.stages[stageIndex]!.groups.filter(
                    (entry) => entry.id !== group.id,
                  );
                })
              }
            >
              ×
            </button>
          </div>
          <div className="member-chips">
            {draft.teams.map((team) => (
              <button
                key={team.id}
                type="button"
                className={`team-toggle${group.teamIds.includes(team.id) ? ' active' : ''}`}
                onClick={() => toggleTeam(group, team.id)}
              >
                {team.name}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function PoolEditor({
  draft,
  edit,
  stage,
  stageIndex,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
}) {
  const { t } = useI18n();
  const [modSlotId, setModSlotId] = useState<string | null>(null);
  const modSlot = stage.slots.find((slot) => slot.id === modSlotId) ?? null;

  const addSlot = () => {
    const id = `slot_${Date.now().toString(36)}`;
    edit((next) => {
      next.stages[stageIndex]!.slots.push({
        id,
        label: '',
        category: '',
        beatmapId: 0,
        beatmap: null,
        rulesetId: null,
        requiredMods: [],
        allowedMods: [],
        freestyle: false,
        freemod: false,
      });
    });
  };

  const patchSlot = (index: number, mutator: (slot: Stage['slots'][number]) => void) => {
    edit((next) => mutator(next.stages[stageIndex]!.slots[index]!));
  };

  const setSlotCategory = (index: number, raw: string) => {
    const category = cleanSlotCategory(raw);
    edit((next) => {
      const slots = next.stages[stageIndex]!.slots;
      slots[index]!.category = category;
      assignSlotLabels(slots);
    });
  };

  const removeSlot = (index: number) => {
    edit((next) => {
      const slots = next.stages[stageIndex]!.slots;
      slots.splice(index, 1);
      assignSlotLabels(slots);
    });
  };

  const forceNoFail = () => {
    if (stage.slots.length === 0) return;
    if (!window.confirm(t('Clears Freemod and Freestyle on all beatmaps. Continue?'))) {
      return;
    }
    edit((next) => {
      for (const slot of next.stages[stageIndex]!.slots) {
        if (!slot.requiredMods.includes('NF')) slot.requiredMods = [...slot.requiredMods, 'NF'];
        slot.allowedMods = slot.allowedMods.filter((mod) => mod !== 'NF');
        slot.freestyle = false;
        slot.freemod = false;
      }
    });
  };

  const patchSlotById = (id: string, mutator: (slot: Stage['slots'][number]) => void) => {
    edit((next) => {
      const slot = next.stages[stageIndex]!.slots.find((entry) => entry.id === id);
      if (slot) mutator(slot);
    });
  };

  return (
    <div className="flow-card">
      <div className="panel-head">
        <button
          type="button"
          className="ghost small"
          disabled={stage.slots.length === 0}
          onClick={forceNoFail}
        >
          {t('Force NF')}
        </button>
        <button type="button" className="ghost small" onClick={addSlot}>
          {t('+ Slot')}
        </button>
      </div>
      {stage.slots.length === 0 ? (
        <p className="muted small">{t('Create a mappool to add beatmaps.')}</p>
      ) : (
        <div className="slot-editor-list">
          {stage.slots.map((slot, index) => (
            <div className="slot-editor" key={slot.id}>
              <span className="slot-tag">{slot.label}</span>
              <input
                value={slot.category}
                maxLength={8}
                placeholder={t('Type')}
                aria-invalid={!SLOT_CATEGORY_PATTERN.test(slot.category)}
                onChange={(event) => setSlotCategory(index, event.target.value)}
              />
              <BeatmapIdField
                beatmapId={slot.beatmapId}
                cached={slot.beatmap}
                tournamentId={draft.id}
                onResolved={(info) => {
                  const current = slot.beatmap;
                  const unchanged =
                    current === info ||
                    (current !== null &&
                      info !== null &&
                      current.id === info.id &&
                      current.title === info.title &&
                      current.artist === info.artist &&
                      current.mapper === info.mapper &&
                      current.difficultyName === info.difficultyName &&
                      current.coverUrl === info.coverUrl &&
                      current.beatmapUrl === info.beatmapUrl);
                  if (unchanged) return;
                  patchSlot(index, (target) => {
                    target.beatmap = info;
                  });
                }}
                onChange={(value) =>
                  patchSlot(index, (target) => {
                    target.beatmapId = Number(value) || 0;
                    target.beatmap = null;
                  })
                }
              />
              <select
                value={slot.rulesetId ?? ''}
                onChange={(event) =>
                  patchSlot(
                    index,
                    (target) =>
                      (target.rulesetId = event.target.value
                        ? (Number(event.target.value) as RulesetId)
                        : null),
                  )
                }
              >
                <option value="">{t('Native')}</option>
                {RULESET_LABELS.map((label, rulesetId) => (
                  <option key={rulesetId} value={rulesetId}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ghost small"
                onClick={() => setModSlotId(slot.id)}
              >
                {hasSlotMods(slot) ? (
                  <span className="slot-mod-list">
                    <ModStack
                      items={[
                        ...slot.requiredMods.map((mod) => ({
                          mod,
                          variant: 'required' as const,
                        })),
                        ...slot.allowedMods.map((mod) => ({
                          mod,
                          variant: 'allowed' as const,
                        })),
                      ]}
                    />
                    {slot.freemod ? <span className="mod-chip allowed">Freemod</span> : null}
                    {slot.freestyle ? <span className="mod-chip allowed">Freestyle</span> : null}
                  </span>
                ) : (
                  t('Mods')
                )}
              </button>
              <button
                type="button"
                className="ghost small danger"
                onClick={() => removeSlot(index)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {modSlot ? (
        <Modal title={t('Mods')} onClose={() => setModSlotId(null)}>
          <ModSelector
            required={modSlot.requiredMods}
            allowed={modSlot.allowedMods}
            freemod={modSlot.freemod}
            freestyle={modSlot.freestyle}
            platform={draft.platform}
            onChange={(mods) =>
              patchSlotById(modSlot.id, (target) => {
                target.requiredMods = mods.required;
                target.allowedMods = mods.allowed;
                target.freemod = mods.freemod;
                target.freestyle = mods.freestyle;
              })
            }
          />
        </Modal>
      ) : null}
    </div>
  );
}

function FlowEditor({
  draft,
  edit,
  stage,
  stageIndex,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
}) {
  const { t } = useI18n();
  const flowTotals = stage.flow.phases.reduce(
    (totals, phase) => {
      if (phase.action === 'pick') return totals;
      if (phase.action === 'ban') totals.bans += phase.countPerTeam;
      else totals.protects += phase.countPerTeam;
      return totals;
    },
    { bans: 0, protects: 0 },
  );
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);

  const movePhase = (from: number, to: number) => {
    if (from === to) return;
    edit((next) => {
      const phases = next.stages[stageIndex]!.flow.phases;
      const [moved] = phases.splice(from, 1);
      if (moved) phases.splice(to, 0, moved);
    });
  };

  const pickCount = (target: { flow: { phases: { action: string; countPerTeam: number }[] } }) =>
    target.flow.phases
      .filter((item) => item.action === 'pick')
      .reduce((sum, item) => sum + item.countPerTeam, 0);

  /** Picks are per team: one pick means BO3, two picks BO5; the tiebreaker is an extra map. */
  const syncBestOf = (target: { bestOf: number; flow: { phases: { action: string; countPerTeam: number }[] } }) => {
    const picks = pickCount(target);
    target.bestOf = Math.max(1, Math.min(31, picks * 2 + 1));
  };

  const setPhaseCount = (phaseIndex: number, value: number) => {
    edit((next) => {
      const target = next.stages[stageIndex]!;
      const phase = target.flow.phases[phaseIndex]!;
      phase.countPerTeam = value;
      if (phase.action === 'pick') syncBestOf(target);
    });
  };

  const addPhase = (action: 'protect' | 'ban' | 'pick') => {
    edit((next) => {
      const target = next.stages[stageIndex]!;
      target.flow.phases.push({
        id: `phase_${Date.now().toString(36)}`,
        action,
        countPerTeam: action === 'pick' ? Math.max(1, Math.floor((target.bestOf - 1) / 2)) : 1,
        phaseOrder: 'abab',
      });
      if (action === 'pick') syncBestOf(target);
    });
  };

  return (
    <div className="flow-card">
      <div className="panel-head">
        <span className="flow-summary">
          BO: {stage.bestOf} | {t('Bans')}: {flowTotals.bans} | {t('Protects')}: {flowTotals.protects}
        </span>
        <button type="button" className="ghost small" onClick={() => addPhase('ban')}>
          {t('+ Ban phase')}
        </button>
        <button type="button" className="ghost small" onClick={() => addPhase('protect')}>
          {t('+ Protect phase')}
        </button>
        <button type="button" className="ghost small" onClick={() => addPhase('pick')}>
          {t('+ Pick phase')}
        </button>
      </div>
      {stage.flow.phases.map((phase, phaseIndex) => (
        <div
          className={`row${dragIndex === phaseIndex ? ' dragging' : ''}${overIndex === phaseIndex ? ' drag-over' : ''}`}
          key={phase.id}
          onDragOver={(event) => {
            if (dragIndex === null) return;
            event.preventDefault();
            if (overIndex !== phaseIndex) setOverIndex(phaseIndex);
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (dragIndex !== null) movePhase(dragIndex, phaseIndex);
            setDragIndex(null);
            setOverIndex(null);
          }}
        >
          <span
            className="drag-handle"
            draggable
            onDragStart={(event) => {
              setDragIndex(phaseIndex);
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', String(phaseIndex));
            }}
            onDragEnd={() => {
              setDragIndex(null);
              setOverIndex(null);
            }}
            aria-hidden="true"
          >
            ⋮⋮
          </span>
          <select
            value={phase.action}
            onChange={(event) =>
              edit((next) => {
                const target = next.stages[stageIndex]!.flow.phases[phaseIndex]!;
                const action = event.target.value as 'protect' | 'ban' | 'pick';
                target.action = action;
              })
            }
          >
            <option value="protect">{t('Protect')}</option>
            <option value="ban">{t('Ban')}</option>
            <option value="pick">{t('Pick')}</option>
          </select>

          <input
            type="number"
            min={1}
            max={15}
            value={phase.countPerTeam}
            onChange={(event) =>
              setPhaseCount(
                phaseIndex,
                Math.max(1, Math.min(15, Number(event.target.value) || 1)),
              )
            }
          />
          <label className="inline-field">{t('times')}</label>

          <select
            value={phase.phaseOrder}
            onChange={(event) =>
              edit((next) => {
                next.stages[stageIndex]!.flow.phases[phaseIndex]!.phaseOrder = event.target
                  .value as 'abab' | 'aabb' | 'abba';
              })
            }
          >
            <option value="abab">ABAB</option>
            <option value="aabb">AABB</option>
            <option value="abba">ABBA</option>
          </select>

          <button
            type="button"
            className="ghost small danger"
            onClick={() =>
              edit((next) => {
                next.stages[stageIndex]!.flow.phases.splice(phaseIndex, 1);
              })
            }
          >
            ×
          </button>
        </div>
      ))}

      <div className="flow-triggers">
        <div className="row">
          <span className="muted small">{t('Triggers')}</span>
          <button
            type="button"
            className="ghost small"
            onClick={() =>
              edit((next) => {
                next.stages[stageIndex]!.flow.triggers.push({
                  id: `trigger_${Date.now()}`,
                  subject: 'team_one',
                  threshold: 1,
                  repeatEvery: 0,
                  grantTo: 'opponent',
                  action: 'pick',
                  count: 1,
                });
              })
            }
          >
            {t('+ Rule')}
          </button>
        </div>
        {stage.flow.triggers.map((trigger, index) => (
          <div className="row trigger-row" key={trigger.id}>
            <label className="inline-field">{t('When')}</label>
            <select
              value={trigger.subject}
              onChange={(event) =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers[index]!.subject = event.target.value as
                    | 'team_one'
                    | 'team_two';
                })
              }
            >
              <option value="team_one">{t('red team')}</option>
              <option value="team_two">{t('blue team')}</option>
            </select>
            <label className="inline-field">{t('reaches')}</label>
            <input
              type="number"
              min={1}
              max={31}
              value={trigger.threshold}
              onChange={(event) =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers[index]!.threshold = Math.max(
                    1,
                    Math.min(31, Number(event.target.value) || 1),
                  );
                })
              }
            />
            <label className="inline-field">{t('points')}</label>
            <select
              value={trigger.grantTo}
              onChange={(event) =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers[index]!.grantTo = event.target.value as
                    | 'subject'
                    | 'opponent';
                })
              }
            >
              <option value="opponent">{t('Opponent')}</option>
              <option value="subject">{t('Subject')}</option>
            </select>
            <select
              value={trigger.action}
              onChange={(event) =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers[index]!.action = event.target.value as
                    | 'ban'
                    | 'protect'
                    | 'pick';
                })
              }
            >
              <option value="protect">{t('Protect')}</option>
              <option value="ban">{t('Ban')}</option>
              <option value="pick">{t('Pick')}</option>
            </select>
            <input
              type="number"
              min={1}
              max={10}
              value={trigger.count}
              onChange={(event) =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers[index]!.count = Math.max(
                    1,
                    Math.min(10, Number(event.target.value) || 1),
                  );
                })
              }
            />
            <label className="inline-field">{t('times')} // {t('repeat')}</label>
            <input
              type="number"
              min={0}
              max={31}
              value={trigger.repeatEvery ?? 0}
              onChange={(event) =>
                edit((next) => {
                  const value = event.target.value.trim();
                  next.stages[stageIndex]!.flow.triggers[index]!.repeatEvery =
                    value === '' ? 0 : Math.max(0, Math.min(31, Number(value) || 0));
                })
              }
            />
            <label className="inline-field">{t('times')}</label>
            <button
              type="button"
              className="ghost small danger"
              onClick={() =>
                edit((next) => {
                  next.stages[stageIndex]!.flow.triggers.splice(index, 1);
                })
              }
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
function WinByEditor({
  edit,
  stage,
  stageIndex,
}: {
  edit: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
}) {
  const { t } = useI18n();
  const [rules, setRules] = useState<WinByRule[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    window.osmaRef.winby
      .list()
      .then((entries) => {
        if (alive) setRules(entries);
      })
      .catch((cause: unknown) => {
        if (alive) setError(errorText(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const importRule = async (): Promise<void> => {
    try {
      const rule = await window.osmaRef.winby.importFile();
      if (!rule) return;
      setRules(await window.osmaRef.winby.list());
      edit((next) => {
        next.stages[stageIndex]!.winByRuleId = rule.id;
      });
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  return (
    <div className="flow-card">
      <div className="form-grid">
        <Field label={t('Win-by rule')}>
          <select
            value={stage.winByRuleId}
            onChange={(event) =>
              edit((next) => {
                next.stages[stageIndex]!.winByRuleId = event.target.value;
              })
            }
          >
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name}
              </option>
            ))}
            {rules.some((rule) => rule.id === stage.winByRuleId) ? null : (
              <option value={stage.winByRuleId}>{stage.winByRuleId}</option>
            )}
          </select>
        </Field>
      </div>
      <div className="row-actions">
        <button type="button" className="ghost small" onClick={() => void importRule()}>
          {t('Import')}
        </button>
      </div>
      {error ? <div className="banner error">{error}</div> : null}
    </div>
  );
}

function MatchesEditor({
  draft,
  edit,
  stage,
  stageIndex,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [mpLinks, setMpLinks] = useState<Record<string, string>>({});
  const [refereeInput, setRefereeInput] = useState<Record<string, string>>({});
  const [resolvedReferees, setResolvedReferees] = useState<Record<number, string>>({});
  const refereeLookups = useRef<Set<number>>(new Set());

  useEffect(() => {
    const ids = new Set<number>();
    for (const entry of draft.stages) {
      for (const fixture of entry.matches) {
        for (const userId of fixture.refereeIds) ids.add(userId);
      }
    }
    for (const userId of ids) {
      if (refereeLookups.current.has(userId)) continue;
      refereeLookups.current.add(userId);
      void window.osmaRef.osu
        .lookupUser(userId)
        .then((user) =>
          setResolvedReferees((previous) => ({ ...previous, [userId]: user.username })),
        )
        .catch(() => undefined);
    }
  }, [draft.stages]);

  const refereeNames = useMemo(() => {
    const map = new Map<number, string>();
    for (const team of draft.teams) {
      for (const member of team.members) {
        if (member.username) map.set(member.userId, member.username);
      }
    }
    return map;
  }, [draft.teams]);

  const addReferee = (matchId: string) => {
    const userId = Number((refereeInput[matchId] ?? '').trim().replace(/^#/, ''));
    if (!Number.isInteger(userId) || userId <= 0) return;
    edit((next) => {
      const target = next.stages[stageIndex]!.matches.find((entry) => entry.id === matchId);
      if (!target || target.refereeIds.includes(userId)) return;
      target.refereeIds = [...target.refereeIds, userId];
    });
    setRefereeInput({ ...refereeInput, [matchId]: '' });
  };

  const toggle = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const addMatch = (type: 'lobby' | 'match') => {
    if (type === 'lobby' && draft.teams.length === 0) return;
    if (type === 'match' && draft.teams.length < 2) return;
    const id = `match_${Date.now().toString(36)}`;
    edit((next) => {
      const target = next.stages[stageIndex]!;
      const base = {
        id,
        groupId: target.groups[0]?.id ?? null,
        refereeIds: [],
        scheduledAt: new Date().toISOString(),
        result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
        notes: undefined,
      };
      if (type === 'lobby') {
        target.matches.push({
          ...base,
          type: 'lobby',
          teamIds: next.teams.slice(0, 3).map((team) => team.id),
          roomMode: 'head_to_head',
        });
      } else {
        target.matches.push({
          ...base,
          type: 'match',
          teamRedId: next.teams[0]!.id,
          teamBlueId: next.teams[1]!.id,
          roomMode: 'team_versus',
        });
      }
    });
  };

  const patchMatch = (index: number, mutator: (match: Match) => void) => {
    edit((next) => mutator(next.stages[stageIndex]!.matches[index]!));
  };

  const addMpLink = (index: number, matchId: string) => {
    const roomId = parseMpRoomId(mpLinks[matchId] ?? '');
    if (roomId === null) return;
    patchMatch(index, (target) => {
      if (!target.result.roomIds.includes(roomId)) target.result.roomIds.push(roomId);
      target.result.activeRoomId = roomId;
    });
    setMpLinks((previous) => ({ ...previous, [matchId]: '' }));
  };

  const removeMpLink = (index: number, roomId: number) => {
    patchMatch(index, (target) => {
      target.result.roomIds = target.result.roomIds.filter((entry) => entry !== roomId);
      if (target.result.activeRoomId === roomId) {
        target.result.activeRoomId =
          target.result.roomIds[target.result.roomIds.length - 1] ?? null;
      }
    });
  };

  const teamName = (teamId: number) =>
    draft.teams.find((team) => team.id === teamId)?.name ?? `Team ${teamId}`;

  return (
    <div className="flow-card">
      <div className="panel-head">
        <button
          type="button"
          className="ghost small"
          disabled={draft.teams.length < 2}
          onClick={() => addMatch('match')}
        >
          {t('+ Match')}
        </button>
        <button
          type="button"
          className="ghost small"
          disabled={draft.teams.length === 0}
          onClick={() => addMatch('lobby')}
        >
          {t('+ Lobby')}
        </button>
      </div>
      <div className="match-editor-list">
        {stage.matches.map((match, index) => {
          const open = expanded.has(match.id);
          const left = match.type === 'match' ? teamName(match.teamRedId) : t('Lobby');
          const right = match.type === 'match' ? teamName(match.teamBlueId) : `#${index + 1}`;
          return (
            <div className="match-editor" key={match.id}>
              <div className="match-summary-row">
                <button
                  type="button"
                  className="ghost small"
                  aria-expanded={open}
                  onClick={() => toggle(match.id)}
                >
                  {open ? '▾' : '▸'}
                </button>
                <span className="match-number">#{index + 1}</span>
                <span className="match-team red">{left}</span>
                <span className="match-score">
                  {match.type === 'match'
                    ? `${match.result.scoreRed} : ${match.result.scoreBlue}`
                    : '0 : 0'}
                </span>
                <span className="match-team blue">{right}</span>
                <button
                  type="button"
                  className="ghost small match-link"
                  title="MP Link"
                  aria-label="MP Link"
                  disabled={!match.result.activeRoomId}
                  onClick={() =>
                    void window.osmaRef.app.openExternal(
                      `https://osu.ppy.sh/community/matches/${match.result.activeRoomId}`,
                    )
                  }
                />
                <button
                  type="button"
                  className="ghost small danger"
                  onClick={() =>
                    edit((next) => {
                      next.stages[stageIndex]!.matches.splice(index, 1);
                    })
                  }
                >
                  ×
                </button>
              </div>

              {open ? (
                <>
                  <div className="form-grid">
                    <Field label={t('Group')}>
                      <select
                        value={match.groupId ?? ''}
                        onChange={(event) =>
                          patchMatch(index, (target) => {
                            target.groupId = event.target.value || null;
                          })
                        }
                      >
                        <option value="">—</option>
                        {stage.groups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}
                          </option>
                        ))}
                      </select>
                    </Field>

                    {match.type === 'match' ? (
                      <>
                        <Field label={t('Red team')}>
                          <select
                            value={match.teamRedId}
                            onChange={(event) =>
                              patchMatch(index, (target) => {
                                if (target.type === 'match') {
                                  target.teamRedId = Number(event.target.value);
                                }
                              })
                            }
                          >
                            {draft.teams.map((team) => (
                              <option key={team.id} value={team.id}>
                                {team.name}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field label={t('Blue team')}>
                          <select
                            value={match.teamBlueId}
                            onChange={(event) =>
                              patchMatch(index, (target) => {
                                if (target.type === 'match') {
                                  target.teamBlueId = Number(event.target.value);
                                }
                              })
                            }
                          >
                            {draft.teams.map((team) => (
                              <option key={team.id} value={team.id}>
                                {team.name}
                              </option>
                            ))}
                          </select>
                        </Field>
                      </>
                    ) : (
                      <div className="field field-wide">
                        <span className="field-label">{t('Teams')}</span>
                        <div className="member-chips">
                          {draft.teams.map((team) => (
                            <button
                              key={team.id}
                              type="button"
                              className={`team-toggle${
                                match.teamIds.includes(team.id) ? ' active' : ''
                              }`}
                              onClick={() =>
                                patchMatch(index, (target) => {
                                  if (target.type !== 'lobby') return;
                                  if (target.teamIds.includes(team.id)) {
                                    if (target.teamIds.length <= 1) return;
                                    target.teamIds = target.teamIds.filter((id) => id !== team.id);
                                  } else {
                                    target.teamIds = [...target.teamIds, team.id];
                                  }
                                })
                              }
                            >
                              {team.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <Field label={t('Time (UTC)')}>
                      <input
                        type="datetime-local"
                        value={toUtcInput(match.scheduledAt)}
                        onChange={(event) =>
                          patchMatch(index, (target) => {
                            const date = new Date(`${event.target.value}:00.000Z`);
                            if (!Number.isNaN(date.getTime())) {
                              target.scheduledAt = date.toISOString();
                            }
                          })
                        }
                      />
                    </Field>
                    <Field label={t('Room mode')}>
                      <select
                        value={match.roomMode}
                        onChange={(event) =>
                          patchMatch(
                            index,
                            (target) => (target.roomMode = event.target.value as MatchType),
                          )
                        }
                      >
                        {PLATFORM_TEAM_MODES[draft.platform].map((mode) => (
                          <option key={mode} value={mode}>
                            {teamModeLabel(mode)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="field field-wide">
                      <span className="field-label">{t('Referees (user ids)')}</span>
                      <div className="member-chips">
                        {match.refereeIds.map((userId) => (
                          <span className="member-chip" key={userId}>
                            {refereeNames.get(userId) ?? resolvedReferees[userId] ?? `#${userId}`}
                            <button
                              type="button"
                              className="member-remove"
                              onClick={() =>
                                patchMatch(index, (target) => {
                                  target.refereeIds = target.refereeIds.filter(
                                    (entry) => entry !== userId,
                                  );
                                })
                              }
                            >
                              ×
                            </button>
                          </span>
                        ))}
                        <IdInput
                          kind="user"
                          className="compact-input"
                          value={refereeInput[match.id] ?? ''}
                          onChange={(value) =>
                            setRefereeInput({ ...refereeInput, [match.id]: value })
                          }
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                            event.preventDefault();
                            addReferee(match.id);
                          }}
                          placeholder={t('user id')}
                        />
                        <button
                          type="button"
                          className="ghost small"
                          disabled={!(refereeInput[match.id] ?? '').trim()}
                          onClick={() => addReferee(match.id)}
                        >
                          {t('+ referee')}
                        </button>
                      </div>
                    </div>
                    {match.type === 'match' ? (
                      <>
                        <Field label={t('Red score')}>
                          <input
                            type="number"
                            min={0}
                            value={match.result.scoreRed}
                            onChange={(event) =>
                              patchMatch(index, (target) => {
                                target.result.scoreRed = Math.max(
                                  0,
                                  Math.floor(Number(event.target.value) || 0),
                                );
                              })
                            }
                          />
                        </Field>
                        <Field label={t('Blue score')}>
                          <input
                            type="number"
                            min={0}
                            value={match.result.scoreBlue}
                            onChange={(event) =>
                              patchMatch(index, (target) => {
                                target.result.scoreBlue = Math.max(
                                  0,
                                  Math.floor(Number(event.target.value) || 0),
                                );
                              })
                            }
                          />
                        </Field>
                        <div className="field field-wide">
                          <span className="field-label">MP Link</span>
                          <div className="mp-links">
                            <div className="mp-link-list">
                              {match.result.roomIds.length === 0 ? (
                                <span className="muted small">—</span>
                              ) : null}
                              {match.result.roomIds.map((roomId) => (
                                <span
                                  className={`mp-link-item${
                                    roomId === match.result.activeRoomId ? ' active' : ''
                                  }`}
                                  key={roomId}
                                >
                                  <button
                                    type="button"
                                    className="mp-link-open"
                                    onClick={() =>
                                      void window.osmaRef.app.openExternal(
                                        `https://osu.ppy.sh/community/matches/${roomId}`,
                                      )
                                    }
                                  >
                                    {roomId}
                                  </button>
                                  {roomId === match.result.activeRoomId ? (
                                    <span className="mp-link-active">({t('Active')})</span>
                                  ) : null}
                                  <button
                                    type="button"
                                    className="mp-link-remove"
                                    aria-label={t('Remove')}
                                    onClick={() => removeMpLink(index, roomId)}
                                  >
                                    ×
                                  </button>
                                </span>
                              ))}
                            </div>
                            <div className="mp-link-add">
                              <input
                                value={mpLinks[match.id] ?? ''}
                                placeholder="https://osu.ppy.sh/community/matches/…"
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setMpLinks((previous) => ({ ...previous, [match.id]: value }));
                                }}
                                onKeyDown={(event) => {
                                  if (event.key !== 'Enter') return;
                                  event.preventDefault();
                                  addMpLink(index, match.id);
                                }}
                              />
                              <button
                                type="button"
                                className="ghost small"
                                onClick={() => addMpLink(index, match.id)}
                              >
                                {t('Add')}
                              </button>
                            </div>
                          </div>
                        </div>
                      </>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
function WebhooksEditor({
  draft,
  edit,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
}) {
  const { t } = useI18n();

  return (
    <Section
      title={t('Webhooks')}
      actions={
        <button
          type="button"
          className="ghost small"
          onClick={() =>
            edit((next) => {
              next.webhooks.push({ kind: 'discord', name: 'Discord', url: '', triggers: [] });
            })
          }
        >
          {t('+ Webhook')}
        </button>
      }
    >
      {draft.webhooks.map((webhook, index) => (
        <div className="row webhook-row" key={`webhook-${index}`}>
          <Field label={t('Name')}>
            <input
              value={webhook.name}
              onChange={(event) =>
                edit((next) => {
                  const current = next.webhooks[index];
                  if (!current) return;
                  current.name = event.target.value;
                })
              }
            />
          </Field>
          <Field label={t('Address')}>
            <input
              value={webhook.url}
              onChange={(event) =>
                edit((next) => {
                  const current = next.webhooks[index];
                  if (!current) return;
                  current.url = event.target.value;
                })
              }
            />
          </Field>
          <button
            type="button"
            className="ghost small danger"
            onClick={() =>
              edit((next) => {
                next.webhooks.splice(index, 1);
              })
            }
          >
            ×
          </button>
        </div>
      ))}
    </Section>
  );
}

const PRESET_ACTIONS: Record<AutomationTrigger, AutomationAction[]> = {
  match_created: [],
  beatmap_started: [],
  beatmap_completed: [{ type: 'result' }],
  match_finished: [
    { type: 'chat', template: '{{match}} finished | Winner is {{winner}} \\\\ GGWP!' },
  ],
  action_applied: [{ type: 'chat', template: '{{action_team}} {{action}} {{slot}}' }],
};

function clonePresetAction(action: AutomationAction): AutomationAction {
  return action.type === 'chat'
    ? { type: 'chat', template: action.template }
    : { type: 'result' };
}

function AutomationEditor({
  draft,
  edit,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
}) {
  const { t } = useI18n();
  const [helpOpen, setHelpOpen] = useState(false);

  return (
    <Section
      title={t('Triggers')}
      actions={
        <>
          <button
            type="button"
            className="ghost small"
            onClick={() =>
              edit((next) => {
                for (const trigger of AUTOMATION_TRIGGERS) {
                  for (const action of PRESET_ACTIONS[trigger]) {
                    next.automation[trigger].push(clonePresetAction(action));
                  }
                }
              })
            }
          >
            {t('Add presets')}
          </button>
          <button
            type="button"
            className="ghost small help-button"
            title={t('Help')}
            aria-label={t('Help')}
            onClick={() => setHelpOpen(true)}
          >
            ?
          </button>
        </>
      }
    >
      {AUTOMATION_TRIGGERS.map((trigger) => (
        <div className="automation-group" key={trigger}>
          <div className="row automation-group-head">
            <span className="automation-timing">{t(automationTriggerLabel(trigger))}</span>
            <div className="row">
              <button
                type="button"
                className="ghost small"
                onClick={() =>
                  edit((next) => {
                    next.automation[trigger].push({ type: 'chat', template: '' });
                  })
                }
              >
                {t('+ Message')}
              </button>
              {trigger === 'beatmap_completed' ? (
                <button
                  type="button"
                  className="ghost small"
                  onClick={() =>
                    edit((next) => {
                      next.automation[trigger].push({ type: 'result' });
                    })
                  }
                >
                  {t('+ Auto Send Result')}
                </button>
              ) : null}
            </div>
          </div>
          {draft.automation[trigger].map((action, index) => (
            <div className="row" key={`${trigger}-${index}`}>
              {action.type === 'result' ? (
                <span className="automation-result-label">{t('Auto Send Result')}</span>
              ) : (
                <input
                  value={action.template}
                  onChange={(event) =>
                    edit((next) => {
                      next.automation[trigger][index] = {
                        ...action,
                        template: event.target.value,
                      };
                    })
                  }
                />
              )}
              <button
                type="button"
                className="ghost small danger"
                onClick={() =>
                  edit((next) => {
                    next.automation[trigger].splice(index, 1);
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
          {draft.webhooks.map((webhook, index) => (
            <label className="row switch" key={`${trigger}-webhook-${index}`}>
              <input
                type="checkbox"
                checked={webhook.triggers.includes(trigger)}
                onChange={(event) =>
                  edit((next) => {
                    const current = next.webhooks[index];
                    if (!current) return;
                    current.triggers = event.target.checked
                      ? [...current.triggers, trigger]
                      : current.triggers.filter((value) => value !== trigger);
                  })
                }
              />
              <span className="switch-track" />
              <span>{webhook.name || t('Webhook')}</span>
            </label>
          ))}
        </div>
      ))}

      {helpOpen ? (
        <Modal title={t('Referenceable strings')} onClose={() => setHelpOpen(false)}>
          <ul className="reference-list">
            {TEMPLATE_VARIABLES.map((entry) => (
              <li key={entry.key}>
                <code>{`{{${entry.key}}}`}</code>
                <span>{t(entry.description)}</span>
              </li>
            ))}
          </ul>
        </Modal>
      ) : null}
    </Section>
  );
}

const TEMPLATE_VARIABLES = [
  { key: 'tournament', description: 'Tournament name' },
  { key: 'stage', description: 'Stage name' },
  { key: 'match', description: 'Match name' },
  { key: 'team_red', description: 'Red team name' },
  { key: 'team_blue', description: 'Blue team name' },
  { key: 'score_red', description: 'Red team score' },
  { key: 'score_blue', description: 'Blue team score' },
  { key: 'beatmap', description: 'Beatmap title and difficulty' },
  { key: 'beatmap_id', description: 'Current beatmap id' },
  { key: 'action_team', description: 'Team performing the current action' },
  { key: 'action', description: 'Current action' },
  { key: 'action_next', description: 'Next action' },
  { key: 'next_team', description: 'Team performing the next action' },
  { key: 'mapscore_red', description: 'Red team map score' },
  { key: 'mapscore_blue', description: 'Blue team map score' },
  { key: 'mapscore_diff', description: 'Map score difference' },
  { key: 'slot', description: 'Current mappool slot' },
  { key: 'winner', description: 'Beatmap winner' },
] as const;

function automationTriggerLabel(trigger: (typeof AUTOMATION_TRIGGERS)[number]): string {
  switch (trigger) {
    case 'match_created':
      return 'match created';
    case 'beatmap_started':
      return 'beatmap started';
    case 'beatmap_completed':
      return 'beatmap completed';
    case 'match_finished':
      return 'match finished';
    case 'action_applied':
      return 'action applied';
  }
}
function teamModeLabel(mode: MatchType): string {
  switch (mode) {
    case 'head_to_head':
      return 'Head to Head';
    case 'tag_coop':
      return 'Tag Coop';
    case 'team_versus':
      return 'Team VS';
    case 'tag_team_versus':
      return 'Tag Team VS';
  }
}

function winConditionLabel(condition: RoomWinCondition): string {
  switch (condition) {
    case 'score':
      return 'Score';
    case 'score_v2':
      return 'Score V2';
    case 'accuracy':
      return 'Accuracy';
    case 'combo':
      return 'Combo';
  }
}
function modeLabel(mode: TournamentMode): string {
  if (mode === 'multi') return 'Multi';
  if (mode === 'osu') return 'osu!';
  return RULESET_LABELS[mode === 'taiko' ? 1 : mode === 'catch' ? 2 : 3] ?? mode;
}

function toUtcInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 16);
}

