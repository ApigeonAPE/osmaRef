import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  AUTOMATION_TRIGGERS,
  BUILTIN_WIN_BY_RULE_ID,
  PLATFORM_TEAM_MODES,
  PLATFORM_WIN_CONDITIONS,
  TOURNAMENT_MODES,
  computeSlotLabels,
  createMatchId,
  deriveBestOf,
  normalizeRoomMode,
  type AutomationAction,
  type AutomationTrigger,
  type BeatmapInfo,
  type Platform,
  type RoomWinCondition,
  validateTournamentReferences,
  type ImportPreview,
  type Match,
  type MatchType,
  type MayumiTournamentSummary,
  type RulesetId,
  type Stage,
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
import { modeLabel as beatmapModeLabel, rulesetName } from '../components/BeatmapRow';
import { ModStack } from '../components/ModBadge';
import { ModSelector, type ModSelection } from '../components/ModSelector';
import { parseMappoolTable } from '../mappool-paste';
import { parseTeamsTable, applyParsedTeams } from '../team-paste';
import { useToast } from '../toast';
import { errorText } from '../errors';
import { Icon } from '../components/Icon';

const RULESET_LABELS = ['osu!', 'osu!taiko', 'osu!catch', 'osu!mania'];
const CONVERT_RULESETS: { id: RulesetId; label: string }[] = [
  { id: 1, label: 'osu!taiko' },
  { id: 2, label: 'osu!catch' },
  { id: 3, label: 'osu!mania' },
];

type WorkspaceView = 'basics' | 'teams' | 'stages' | 'webhooks' | 'automation';
type StageView = 'matches' | 'groups' | 'mappool' | 'flow' | 'winby';

const SLOT_CATEGORY_PATTERN = /^(?=.*[A-Z])[A-Z0-9]{1,5}$/;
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

/** Resolves a user id, `#id`, user link (already normalised to `#id`), or username. */
async function lookupOsuUserInput(raw: string): Promise<{ userId: number; username: string }> {
  const stripped = raw.replace(/^#/, '');
  const numeric = /^\d+$/.test(stripped) ? Number(stripped) : null;
  const userId = numeric !== null && Number.isInteger(numeric) && numeric > 0 ? numeric : null;
  try {
    return userId !== null
      ? await window.osmaRef.osu.lookupUser(userId)
      : await window.osmaRef.osu.lookupUserByName(raw);
  } catch (cause) {
    if (userId === null || raw.startsWith('#')) throw cause;
    return await window.osmaRef.osu.lookupUserByName(raw);
  }
}

function userLookupErrorMessage(
  raw: string,
  cause: unknown,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  const stripped = raw.replace(/^#/, '');
  const numeric = /^\d+$/.test(stripped) ? Number(stripped) : null;
  const userId = numeric !== null && Number.isInteger(numeric) && numeric > 0 ? numeric : null;
  const message = t(errorText(cause));
  return userId !== null
    ? t('user lookup failed for #{id}: {message}', { id: userId, message })
    : t('user lookup failed for {name}: {message}', { name: raw, message });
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
  if (field === 'category') return issue.message.startsWith('slot category');
  if (field === 'beatmapId') return issue.message === 'beatmap id must be a positive number';
  return false;
}

function pruneTournamentReferences(tournament: Tournament): void {
  const teamIds = new Set(tournament.teams.map((team) => team.id));
  for (const stage of tournament.stages) {
    if (stage.type === 'group') {
      const assigned = new Set<number>();
      for (const group of stage.groups) {
        const nextTeamIds: number[] = [];
        for (const teamId of group.teamIds) {
          if (!teamIds.has(teamId) || assigned.has(teamId)) continue;
          assigned.add(teamId);
          nextTeamIds.push(teamId);
        }
        group.teamIds = nextTeamIds;
      }
      const groupMap = new Map(stage.groups.map((group) => [group.id, new Set(group.teamIds)]));
      stage.matches = stage.matches.filter((match) => {
        if (match.type === 'match') {
          return teamIds.has(match.teamRedId) && teamIds.has(match.teamBlueId);
        }
        match.teamIds = [...new Set(match.teamIds.filter((teamId) => teamIds.has(teamId)))];
        return match.teamIds.length > 0;
      });
      for (const match of stage.matches) {
        if (match.groupId === null) continue;
        const members = groupMap.get(match.groupId);
        const participants =
          match.type === 'match' ? [match.teamRedId, match.teamBlueId] : match.teamIds;
        if (!members || participants.some((teamId) => !members.has(teamId))) {
          match.groupId = null;
        }
      }
    } else {
      stage.matches = stage.matches.filter((match) => {
        if (match.type === 'match') {
          return teamIds.has(match.teamRedId) && teamIds.has(match.teamBlueId);
        }
        match.teamIds = [...new Set(match.teamIds.filter((teamId) => teamIds.has(teamId)))];
        return match.teamIds.length > 0;
      });
      for (const match of stage.matches) {
        if (match.groupId !== null) match.groupId = null;
      }
    }
  }
}

function hasSlotMods(slot: Stage['slots'][number]): boolean {
  return (
    slot.requiredMods.length > 0 ||
    (slot.allowedMods?.length ?? 0) > 0 ||
    Boolean(slot.freemod) ||
    Boolean(slot.freestyle)
  );
}

function normalizeSlotForPlatform(slot: Stage['slots'][number], platform: Platform): void {
  if (platform === 'stable') {
    const freemod = Boolean(slot.freemod);
    delete slot.allowedMods;
    delete slot.freestyle;
    slot.freemod = freemod;
  } else {
    const allowedMods = slot.allowedMods ? [...slot.allowedMods] : [];
    const freestyle = Boolean(slot.freestyle);
    delete slot.freemod;
    slot.allowedMods = freestyle ? [] : allowedMods;
    slot.freestyle = freestyle;
  }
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
  const [activeStageIndex, setActiveStageIndex] = useState<number>(0);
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
    setActiveStageIndex((previous) =>
      previous >= 0 && previous < target.stages.length ? previous : 0,
    );
  }, [model.tournaments, selectedId, dirty]);

  const issues = useMemo(() => (draft ? validateTournamentReferences(draft) : []), [draft]);
  const visibleIssues = issues.filter((issue) => !isPoolPlaceholderIssue(issue));

  const hydrate = (mutator: (tournament: Tournament) => void) => {
    setDraft((previous) => {
      if (!previous) return previous;
      const next = structuredClone(previous);
      mutator(next);
      return next;
    });
  };

  const edit = (mutator: (tournament: Tournament) => void) => {
    hydrate(mutator);
    setDirty(true);
  };

  const select = (id: string) => {
    if (dirty && !window.confirm(t('Discard unsaved changes?'))) return;
    setDirty(false);
    setSelectedId(id);
    setActiveStageIndex(0);
    setWorkspaceView('basics');
  };

  const closeDetail = () => {
    if (dirty && !window.confirm(t('Discard unsaved changes?'))) return;
    setDirty(false);
    setSelectedId(null);
    setDraft(null);
    setActiveStageIndex(0);
    setWorkspaceView('basics');
  };

  const save = async () => {
    if (!draft) return;
    const unnamedStageIndex = draft.stages.findIndex((stage) => !stage.name.trim());
    if (unnamedStageIndex >= 0) {
      toast.error(t('Stage name is required'));
      setActiveStageIndex(unnamedStageIndex);
      setWorkspaceView('stages');
      return;
    }
    const payload = structuredClone(draft);
    for (const stage of payload.stages) {
      for (const slot of stage.slots) {
        slot.category = cleanSlotCategory(slot.category);
        normalizeSlotForPlatform(slot, payload.platform);
      }
      if (payload.platform !== 'stable') {
        delete stage.winCondition;
      }
    }
    const incompleteStageIndex = payload.stages.findIndex((stage) =>
      stage.slots.some(
        (slot) => !SLOT_CATEGORY_PATTERN.test(slot.category) || slot.beatmapId <= 0,
      ),
    );
    if (incompleteStageIndex >= 0) {
      setActiveStageIndex(incompleteStageIndex);
      setWorkspaceView('stages');
      setMappoolRequest((value) => value + 1);
      return;
    }
    const referenceIssues = validateTournamentReferences(payload).filter(
      (issue) => !isPoolPlaceholderIssue(issue),
    );
    if (referenceIssues.length > 0) {
      const issue = referenceIssues[0]!;
      const root = issue.path[0];
      const stageIndex = root === 'stages' ? issue.path[1] : null;
      if (typeof stageIndex === 'number') {
        setActiveStageIndex(stageIndex);
        setWorkspaceView('stages');
      } else if (
        root === 'sync' ||
        root === 'access' ||
        root === 'name' ||
        root === 'abbreviation' ||
        root === 'platform' ||
        root === 'mode' ||
        root === 'teamSize'
      ) {
        setWorkspaceView('basics');
      } else {
        setWorkspaceView('teams');
      }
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
      setActiveStageIndex(0);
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
      setActiveStageIndex(0);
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
      setActiveStageIndex(0);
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

  const resolvedStageIndex =
    draft && draft.stages.length > 0
      ? Math.max(0, Math.min(activeStageIndex, draft.stages.length - 1))
      : -1;
  const activeStage = resolvedStageIndex >= 0 ? draft?.stages[resolvedStageIndex] ?? null : null;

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
              <button
                type="button"
                className="ghost"
                disabled={busy || dirty}
                onClick={() => void exportTournament()}
              >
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
                                    if (platform === 'stable') {
                                      stage.winCondition = stage.winCondition ?? 'score_v2';
                                    } else {
                                      delete stage.winCondition;
                                    }
                                    for (const slot of stage.slots) {
                                      normalizeSlotForPlatform(slot, platform);
                                    }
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
                          {draft.sync.remote?.provider === 'mayumi' ? (
                            <>
                              <Field label={t('Source')}>
                                <span>Mayumi</span>
                              </Field>
                              <Field label={t('Tracing')}>
                                <span className="switch">
                                  <input
                                    type="checkbox"
                                    checked={draft.sync.status === 'tracing'}
                                    onChange={(event) =>
                                      edit((next) => {
                                        next.sync = {
                                          ...next.sync,
                                          status: event.target.checked ? 'tracing' : 'local',
                                        };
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
                        hydrate={hydrate}
                        activeStage={activeStage}
                        activeStageIndex={resolvedStageIndex}
                        onSelectStage={setActiveStageIndex}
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
                        aria-label={t('Refresh')}
                        disabled={mayumiBusy}
                        onClick={() => void loadMayumi()}
                      >
                        <Icon name="refresh" size="sm" />
                      </button>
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
                          aria-label={t('Download')}
                          disabled={mayumiDownloading !== null}
                          onClick={() => void downloadMayumi(entry.abbreviation)}
                        >
                          <Icon name="cloud_download" size="sm" />
                        </button>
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
                          aria-label={t('Delete tournament')}
                          onClick={() => void removeTournamentEntry(entry)}
                        >
                          <Icon name="delete" size="sm" />
                        </button>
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
            <strong>{importPreview.tournament.name}</strong>,{' '}
            {t(importPreview.provider === 'mayumi' ? 'from Mayumi' : 'from file')}
          </p>
          {importPreview.winByRules.length > 0 ? (
            <div className="banner info">
              <strong>{t('Win-by rules')}</strong>
              <ul>
                {importPreview.winByRules.map((rule) => (
                  <li key={rule.id}>{rule.name}</li>
                ))}
              </ul>
            </div>
          ) : null}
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
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteMode, setPasteMode] = useState<'append' | 'replace'>('append');
  const maxTeamIdRef = useRef(-1);
  const lastTournamentIdRef = useRef(draft.id);
  if (lastTournamentIdRef.current !== draft.id) {
    lastTournamentIdRef.current = draft.id;
    maxTeamIdRef.current = -1;
  }
  const currentMaxTeamId = draft.teams.reduce((max, team) => Math.max(max, team.id), -1);
  if (currentMaxTeamId > maxTeamIdRef.current) maxTeamIdRef.current = currentMaxTeamId;

  const parsedPasteTeams = useMemo(() => {
    if (!pasteOpen || !pasteText.trim()) return [];
    return parseTeamsTable(pasteText);
  }, [pasteOpen, pasteText]);

  const openPasteModal = () => {
    setPasteText('');
    setPasteMode('append');
    setPasteOpen(true);
  };

  const applyPasteTeams = () => {
    if (parsedPasteTeams.length === 0) return;
    edit((next) => {
      next.teams = applyParsedTeams(next.teams, parsedPasteTeams, pasteMode);
      if (pasteMode === 'replace') pruneTournamentReferences(next);
    });
    setPasteOpen(false);
    setPasteText('');
  };

  const addTeam = () => {
    const nextId = maxTeamIdRef.current + 1;
    maxTeamIdRef.current = nextId;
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
    setPendingTeams((previous) => new Set(previous).add(team.id));
    try {
      const user = await lookupOsuUserInput(raw);
      edit((next) => {
        const target = next.teams.find((entry) => entry.id === team.id);
        if (!target || target.members.some((member) => member.userId === user.userId)) return;
        target.members.push({ userId: user.userId, username: user.username });
      });
      setMemberInput((previous) => ({ ...previous, [team.id]: '' }));
    } catch (cause) {
      toast.error(userLookupErrorMessage(raw, cause, t));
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
        <>
          <button type="button" className="ghost small" onClick={openPasteModal}>
            {t('Paste table')}
          </button>
          <button type="button" className="ghost small" onClick={addTeam}>
            {t('+ Team')}
          </button>
        </>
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
      {pasteOpen ? (
        <Modal
          title={t('Paste table')}
          onClose={() => setPasteOpen(false)}
          footer={
            <>
              {draft.teams.length > 0 ? (
                <div className="segmented paste-table-mode">
                  <button
                    type="button"
                    className={`segmented-item${pasteMode === 'append' ? ' active' : ''}`}
                    onClick={() => setPasteMode('append')}
                  >
                    {t('Append')}
                  </button>
                  <button
                    type="button"
                    className={`segmented-item${pasteMode === 'replace' ? ' active' : ''}`}
                    onClick={() => setPasteMode('replace')}
                  >
                    {t('Replace')}
                  </button>
                </div>
              ) : null}
              <button type="button" className="ghost" onClick={() => setPasteOpen(false)}>
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="primary"
                disabled={parsedPasteTeams.length === 0}
                onClick={applyPasteTeams}
              >
                {parsedPasteTeams.length > 0
                  ? `${t('Import')} (${parsedPasteTeams.length})`
                  : t('Import')}
              </button>
            </>
          }
        >
          <textarea
            className="paste-table-input"
            rows={7}
            autoFocus
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
          />
          {parsedPasteTeams.length > 0 ? (
            <div className="paste-table-preview">
              {parsedPasteTeams.map((team, index) => (
                <div key={`${team.name}-${index}`} className="paste-table-row paste-team-row">
                  <strong className="paste-team-name">{team.name}</strong>
                  <div className="member-chips">
                    {team.members.map((member) => (
                      <span className="member-chip" key={member.userId}>
                        {member.username || `#${member.userId}`}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </Modal>
      ) : null}
    </Section>
  );
}

function StagesEditor({
  draft,
  edit,
  hydrate,
  activeStage,
  activeStageIndex,
  onSelectStage,
  mappoolRequest,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  hydrate: (mutator: (tournament: Tournament) => void) => void;
  activeStage: Stage | null;
  activeStageIndex: number;
  onSelectStage: (index: number) => void;
  mappoolRequest: number;
}) {
  const { t } = useI18n();
  const [stageView, setStageView] = useState<StageView>('mappool');
  const [stageEpoch, setStageEpoch] = useState(0);

  useEffect(() => {
    setStageView('mappool');
  }, [mappoolRequest]);

  const addStage = () => {
    const nextIndex = draft.stages.length;
    edit((next) => {
      next.stages.push({
        name: `Stage ${next.stages.length + 1}`,
        type: 'knockout',
        ...(next.platform === 'stable' ? { winCondition: 'score_v2' as const } : {}),
        winByRuleId: BUILTIN_WIN_BY_RULE_ID,
        slots: [],
        flow: {
          phases: [
            {
              action: 'ban',
              countPerTeam: 1,
              order: 'abab',
            },
            {
              action: 'pick',
              countPerTeam: 4,
              order: 'abab',
            },
          ],
          triggers: [],
        },
        matches: [],
      });
    });
    onSelectStage(nextIndex);
    setStageView('mappool');
  };

  const stageIndex = activeStageIndex;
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
          {draft.stages.map((stage, index) => (
            <button
              key={index}
              type="button"
              className={`tab${index === stageIndex ? ' active' : ''}`}
              onClick={() => onSelectStage(index)}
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
                    const current = next.stages[stageIndex]!;
                    if (type === 'group') {
                      if (current.type !== 'group') {
                        next.stages[stageIndex] = { ...current, type: 'group', groups: [] };
                      }
                    } else if (current.type !== 'knockout') {
                      const { groups: _groups, ...rest } = current;
                      for (const match of rest.matches) match.groupId = null;
                      next.stages[stageIndex] = { ...rest, type: 'knockout' };
                    }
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
                  value={activeStage.winCondition ?? 'score_v2'}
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
                  next.stages.splice(stageIndex, 1);
                  pruneTournamentReferences(next);
                });
                setStageEpoch((value) => value + 1);
                onSelectStage(0);
              }}
            >
              {t('Delete stage')}
            </button>
          </div>

          <div className="stage-view-tabs">
            <button
              type="button"
              className={`tab${resolvedStageView === 'matches' ? ' active' : ''}`}
              onClick={() => setStageView('matches')}
            >
              {t('Matches')}
            </button>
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
          </div>

          {resolvedStageView === 'groups' && activeStage.type === 'group' ? (
            <GroupsEditor draft={draft} edit={edit} stage={activeStage} stageIndex={stageIndex} />
          ) : null}
          {resolvedStageView === 'mappool' ? (
            <PoolEditor
              draft={draft}
              edit={edit}
              hydrate={hydrate}
              stage={activeStage}
              stageIndex={stageIndex}
              stageEpoch={stageEpoch}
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
  stage: Extract<Stage, { type: 'group' }>;
  stageIndex: number;
}) {
  const { t } = useI18n();
  const maxGroupIdRef = useRef(-1);
  const lastStageKeyRef = useRef(`${draft.id}:${stageIndex}`);
  const stageKey = `${draft.id}:${stageIndex}`;
  if (lastStageKeyRef.current !== stageKey) {
    lastStageKeyRef.current = stageKey;
    maxGroupIdRef.current = -1;
  }
  const currentMaxGroupId = stage.groups.reduce((max, group) => Math.max(max, group.id), -1);
  if (currentMaxGroupId > maxGroupIdRef.current) maxGroupIdRef.current = currentMaxGroupId;

  const addGroup = () => {
    const nextId = maxGroupIdRef.current + 1;
    maxGroupIdRef.current = nextId;
    edit((next) => {
      const target = next.stages[stageIndex];
      if (!target || target.type !== 'group') return;
      target.groups.push({ id: nextId, name: `Group ${nextId + 1}`, teamIds: [] });
    });
  };

  const toggleTeam = (group: StageGroup, teamId: number) => {
    edit((next) => {
      const stageTarget = next.stages[stageIndex];
      if (!stageTarget || stageTarget.type !== 'group') return;
      const target = stageTarget.groups.find((entry) => entry.id === group.id);
      if (!target) return;
      const removing = target.teamIds.includes(teamId);
      if (removing) {
        target.teamIds = target.teamIds.filter((id) => id !== teamId);
      } else {
        for (const other of stageTarget.groups) {
          if (other.id !== group.id) {
            other.teamIds = other.teamIds.filter((id) => id !== teamId);
          }
        }
        target.teamIds = [...target.teamIds, teamId];
      }
      const groupMap = new Map(stageTarget.groups.map((entry) => [entry.id, new Set(entry.teamIds)]));
      for (const match of stageTarget.matches) {
        if (match.groupId === null) continue;
        const members = groupMap.get(match.groupId);
        const participants =
          match.type === 'match' ? [match.teamRedId, match.teamBlueId] : match.teamIds;
        if (!members || participants.some((id) => !members.has(id))) {
          match.groupId = null;
        }
      }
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
                  const stageTarget = next.stages[stageIndex]!;
                  if (stageTarget.type !== 'group') return;
                  const target = stageTarget.groups.find((entry) => entry.id === group.id);
                  if (target) target.name = event.target.value;
                })
              }
            />
            <button
              type="button"
              className="ghost small danger"
              onClick={() =>
                edit((next) => {
                  const stageTarget = next.stages[stageIndex]!;
                  if (stageTarget.type !== 'group') return;
                  stageTarget.groups = stageTarget.groups.filter((entry) => entry.id !== group.id);
                  for (const match of stageTarget.matches) {
                    if (match.groupId === group.id) match.groupId = null;
                  }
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
  hydrate,
  stage,
  stageIndex,
  stageEpoch,
}: {
  draft: Tournament;
  edit: (mutator: (tournament: Tournament) => void) => void;
  hydrate: (mutator: (tournament: Tournament) => void) => void;
  stage: Stage;
  stageIndex: number;
  stageEpoch: number;
}) {
  const { t } = useI18n();
  const [modSlotIndex, setModSlotIndex] = useState<number | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteMode, setPasteMode] = useState<'append' | 'replace'>('append');
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchScope, setBatchScope] = useState<string>('all');
  const [batchMode, setBatchMode] = useState<'replace' | 'append'>('replace');
  const [batchMods, setBatchMods] = useState<ModSelection>({
    required: [],
    allowed: [],
    freemod: false,
    freestyle: false,
  });
  const [failedIds, setFailedIds] = useState<Set<number>>(() => new Set());
  const attemptedRef = useRef<Set<number>>(new Set());
  const hydratedStageRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const hydrateRef = useRef(hydrate);
  hydrateRef.current = hydrate;
  const modSlot =
    modSlotIndex !== null && modSlotIndex >= 0 && modSlotIndex < stage.slots.length
      ? stage.slots[modSlotIndex] ?? null
      : null;
  const slotLabels = useMemo(() => computeSlotLabels(stage.slots), [stage.slots]);

  const incompleteBeatmapIds = useMemo(() => {
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const slot of stage.slots) {
      const id = slot.beatmapId;
      if (id <= 0 || seen.has(id)) continue;
      const info = slot.beatmap;
      const complete =
        info !== null &&
        info !== undefined &&
        Boolean(info.coverUrl) &&
        Boolean(info.title) &&
        Boolean(info.mode);
      if (!complete) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  }, [stage.slots]);

  const incompleteKey = incompleteBeatmapIds.join(',');

  useEffect(() => {
    attemptedRef.current.clear();
    setFailedIds(new Set());
    hydratedStageRef.current = null;
    return () => {
      generationRef.current += 1;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [draft.id, stageIndex, stageEpoch]);

  useEffect(() => {
    if (!incompleteKey) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      return;
    }
    const ids = incompleteKey.split(',').map(Number);
    const toFetch = ids.filter((id) => !attemptedRef.current.has(id));
    if (toFetch.length === 0) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    const gen = generationRef.current;
    const targetTournamentId = draft.id;
    const targetStageIndex = stageIndex;
    const stageKey = `${targetTournamentId}:${targetStageIndex}`;

    const runLookup = async (requestedIds: number[]) => {
      const fresh = requestedIds.filter((id) => !attemptedRef.current.has(id));
      if (fresh.length === 0) return;
      for (const id of fresh) attemptedRef.current.add(id);

      const found = new Map<number, BeatmapInfo>();
      const newlyFailed = new Set<number>();

      for (let offset = 0; offset < fresh.length; offset += 100) {
        if (generationRef.current !== gen) return;
        const chunk = fresh.slice(offset, offset + 100);
        try {
          const result = await window.osmaRef.osu.lookupBeatmaps({
            ids: chunk,
            tournamentId: targetTournamentId,
          });
          if (generationRef.current !== gen) return;
          for (const beatmap of result.beatmaps) found.set(beatmap.id, beatmap);
          for (const failure of result.failed) newlyFailed.add(failure.id);
        } catch {
          if (generationRef.current !== gen) return;
          for (const id of chunk) {
            attemptedRef.current.delete(id);
            newlyFailed.add(id);
          }
        }
      }

      if (generationRef.current !== gen) return;
      if (found.size > 0) {
        hydrateRef.current((next) => {
          if (next.id !== targetTournamentId) return;
          const targetStage = next.stages[targetStageIndex];
          if (!targetStage) return;
          for (const slot of targetStage.slots) {
            const info = found.get(slot.beatmapId);
            if (!info) continue;
            slot.beatmap = {
              title: info.title,
              artist: info.artist,
              mapper: info.mapper,
              difficultyName: info.difficultyName,
              mode: info.mode,
              beatmapsetId: info.beatmapsetId,
              ...(info.coverUrl ? { coverUrl: info.coverUrl } : {}),
            };
          }
        });
      }
      if (newlyFailed.size > 0 || found.size > 0) {
        setFailedIds((previous) => {
          const next = new Set(previous);
          for (const id of found.keys()) next.delete(id);
          for (const id of newlyFailed) next.add(id);
          return next;
        });
      }
    };

    if (hydratedStageRef.current !== stageKey) {
      hydratedStageRef.current = stageKey;
      void runLookup(toFetch);
      return;
    }

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void runLookup(toFetch);
    }, 400);
  }, [incompleteKey, draft.id, stageIndex]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const slot of stage.slots) {
      if (slot.category && !seen.has(slot.category)) {
        seen.add(slot.category);
        list.push(slot.category);
      }
    }
    return list;
  }, [stage.slots]);

  const parsedPasteRows = useMemo(() => {
    if (!pasteOpen || !pasteText.trim()) return [];
    const rows = parseMappoolTable(pasteText, draft.platform);
    const labels = computeSlotLabels(rows);
    return rows.map((row, index) => ({
      ...row,
      label: labels[index]!,
    }));
  }, [pasteOpen, pasteText, draft.platform]);

  const openPasteModal = () => {
    setPasteText('');
    setPasteMode('append');
    setPasteOpen(true);
  };

  const applyPasteRows = () => {
    if (parsedPasteRows.length === 0) return;
    const created: Stage['slots'] = parsedPasteRows.map((row) =>
      draft.platform === 'stable'
        ? {
            category: row.category,
            beatmapId: row.beatmapId,
            beatmap: null,
            rulesetId: null,
            requiredMods: [...row.requiredMods],
            freemod: row.freemod,
          }
        : {
            category: row.category,
            beatmapId: row.beatmapId,
            beatmap: null,
            rulesetId: null,
            requiredMods: [...row.requiredMods],
            allowedMods: [...row.allowedMods],
            freestyle: row.freestyle,
          },
    );
    for (const slot of created) attemptedRef.current.delete(slot.beatmapId);
    edit((next) => {
      const target = next.stages[stageIndex]!;
      target.slots = pasteMode === 'replace' ? created : [...target.slots, ...created];
    });
    setPasteOpen(false);
    setPasteText('');
  };

  const openBatchModal = () => {
    setBatchScope('all');
    setBatchMode('replace');
    setBatchMods({ required: [], allowed: [], freemod: false, freestyle: false });
    setBatchOpen(true);
  };

  const applyBatchMods = () => {
    edit((next) => {
      const platform = next.platform;
      for (const slot of next.stages[stageIndex]!.slots) {
        if (batchScope !== 'all' && slot.category !== batchScope) continue;
        if (batchMode === 'replace') {
          slot.requiredMods = [...batchMods.required];
          if (platform === 'stable') {
            slot.freemod = batchMods.freemod;
          } else {
            slot.allowedMods = batchMods.freestyle ? [] : [...batchMods.allowed];
            slot.freestyle = batchMods.freestyle;
          }
        } else if (platform === 'lazer' && batchMods.freestyle) {
          slot.requiredMods = [];
          slot.allowedMods = [];
          slot.freestyle = true;
        } else {
          const nextRequired = [...new Set([...slot.requiredMods, ...batchMods.required])];
          slot.requiredMods = nextRequired;
          if (platform === 'stable') {
            slot.freemod = Boolean(slot.freemod) || batchMods.freemod;
          } else {
            const nextAllowed = [
              ...new Set([...(slot.allowedMods ?? []), ...batchMods.allowed]),
            ].filter((mod) => !nextRequired.includes(mod));
            slot.allowedMods = nextAllowed;
            if (batchMods.required.length > 0 || batchMods.allowed.length > 0) {
              slot.freestyle = false;
            }
          }
        }
        normalizeSlotForPlatform(slot, platform);
      }
    });
    setBatchOpen(false);
  };

  const addSlot = () => {
    edit((next) => {
      const base = {
        category: '',
        beatmapId: 0,
        beatmap: null,
        rulesetId: null,
        requiredMods: [],
      };
      next.stages[stageIndex]!.slots.push(
        next.platform === 'stable'
          ? { ...base, freemod: false }
          : { ...base, allowedMods: [], freestyle: false },
      );
    });
  };

  const patchSlot = (index: number, mutator: (slot: Stage['slots'][number]) => void) => {
    edit((next) => mutator(next.stages[stageIndex]!.slots[index]!));
  };

  const setSlotCategory = (index: number, raw: string) => {
    const category = cleanSlotCategory(raw);
    edit((next) => {
      next.stages[stageIndex]!.slots[index]!.category = category;
    });
  };

  const removeSlot = (index: number) => {
    edit((next) => {
      next.stages[stageIndex]!.slots.splice(index, 1);
    });
    setModSlotIndex((previous) => {
      if (previous === null) return null;
      if (previous === index) return null;
      return previous > index ? previous - 1 : previous;
    });
  };

  const forceNoFail = () => {
    if (stage.slots.length === 0) return;
    if (!window.confirm(t('Clears Freemod and Freestyle on all beatmaps. Continue?'))) {
      return;
    }
    edit((next) => {
      const platform = next.platform;
      for (const slot of next.stages[stageIndex]!.slots) {
        if (!slot.requiredMods.includes('NF')) slot.requiredMods = [...slot.requiredMods, 'NF'];
        if (platform === 'stable') {
          slot.freemod = false;
        } else {
          slot.allowedMods = (slot.allowedMods ?? []).filter((mod) => mod !== 'NF');
          slot.freestyle = false;
        }
        normalizeSlotForPlatform(slot, platform);
      }
    });
  };

  const resolveSlotModeText = (slot: Stage['slots'][number]): string => {
    if (slot.rulesetId !== null && slot.rulesetId > 0) return rulesetName(slot.rulesetId);
    if (slot.beatmap?.mode) return beatmapModeLabel(slot.beatmap.mode, 0);
    if (draft.mode !== 'multi') return beatmapModeLabel(draft.mode, 0);
    return '';
  };

  return (
    <div className="flow-card">
      <div className="panel-head">
        <button type="button" className="ghost small" onClick={openPasteModal}>
          {t('Paste table')}
        </button>
        <button
          type="button"
          className="ghost small"
          disabled={stage.slots.length === 0}
          onClick={openBatchModal}
        >
          {t('Batch mods')}
        </button>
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
          {stage.slots.map((slot, index) => {
            const modeText = resolveSlotModeText(slot);
            const titleText = slot.beatmap?.title
              ? `${slot.beatmap.title}${slot.beatmap.artist ? ` by ${slot.beatmap.artist}` : ''}${slot.beatmap.difficultyName ? ` [${slot.beatmap.difficultyName}]` : ''}`
              : slot.beatmapId > 0
                ? `#${slot.beatmapId}`
                : '—';
            return (
              <div className="slot-editor" key={index}>
                <div className="slot-preview">
                  {slot.beatmap?.coverUrl ? (
                    <span
                      className="pool-cover"
                      aria-hidden="true"
                      style={{ backgroundImage: `url("${slot.beatmap.coverUrl}")` }}
                    />
                  ) : null}
                  <span className="slot-tag">{slotLabels[index] ?? ''}</span>
                  <div className="slot-preview-main">
                    <div className="beatmap-title slot-preview-title" title={titleText}>
                      <span className="slot-preview-heading">
                        <span className="slot-preview-song">
                          {slot.beatmap?.title
                            ? slot.beatmap.title
                            : slot.beatmapId > 0
                              ? `#${slot.beatmapId}`
                              : '—'}
                        </span>
                        {slot.beatmap?.title && slot.beatmap.artist ? (
                          <span className="slot-preview-artist">by {slot.beatmap.artist}</span>
                        ) : null}
                      </span>
                      {slot.beatmap?.title && slot.beatmap.difficultyName ? (
                        <>
                          <span className="slot-preview-sep" aria-hidden="true">
                            |
                          </span>
                          <span className="slot-preview-diff">[{slot.beatmap.difficultyName}]</span>
                        </>
                      ) : null}
                    </div>
                    <div className="beatmap-meta">
                      {slot.beatmapId > 0 ? `#${slot.beatmapId}` : '—'}
                      {modeText ? ` ${modeText}` : ''}
                    </div>
                  </div>
                </div>

                <div className="slot-controls">
                  <div className="slot-controls-row">
                    <label className="slot-control-field slot-control-type">
                      <span>{t('Type')}</span>
                      <input
                        value={slot.category}
                        maxLength={8}
                        placeholder="NM"
                        aria-invalid={!SLOT_CATEGORY_PATTERN.test(slot.category)}
                        onChange={(event) => setSlotCategory(index, event.target.value)}
                      />
                    </label>
                    <label className="slot-control-field slot-control-id">
                      <span>ID</span>
                      <IdInput
                        kind="beatmap"
                        value={slot.beatmapId > 0 ? String(slot.beatmapId) : ''}
                        placeholder={t('Beatmap id')}
                        aria-invalid={slot.beatmapId <= 0 || failedIds.has(slot.beatmapId)}
                        onChange={(value) => {
                          const nextId = Number(value) || 0;
                          if (nextId > 0) attemptedRef.current.delete(nextId);
                          patchSlot(index, (target) => {
                            target.beatmapId = nextId;
                            target.beatmap = null;
                          });
                        }}
                      />
                    </label>
                    <label className="slot-control-field slot-control-mode">
                      <span>{t('Mode')}</span>
                      <select
                        value={slot.rulesetId !== null && slot.rulesetId > 0 ? slot.rulesetId : ''}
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
                        <option value="">{t('Keep')}</option>
                        {CONVERT_RULESETS.map((ruleset) => (
                          <option key={ruleset.id} value={ruleset.id}>
                            {ruleset.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="slot-controls-mods">
                    <span className="slot-control-label">{t('Mods')}</span>
                    <button
                      type="button"
                      className="ghost small slot-mods-button"
                      onClick={() => setModSlotIndex(index)}
                    >
                      {hasSlotMods(slot) ? (
                        <span className="slot-mod-list">
                          <ModStack
                            items={[
                              ...slot.requiredMods.map((mod) => ({
                                mod,
                                variant: 'required' as const,
                              })),
                              ...(slot.allowedMods ?? []).map((mod) => ({
                                mod,
                                variant: 'allowed' as const,
                              })),
                            ]}
                          />
                          {slot.freemod ? (
                            <span className="mod-chip allowed" title="Freemod">
                              FM
                            </span>
                          ) : null}
                          {slot.freestyle ? (
                            <span className="mod-chip allowed" title="Freestyle">
                              FS
                            </span>
                          ) : null}
                        </span>
                      ) : (
                        t('Mods')
                      )}
                    </button>
                    <button
                      type="button"
                      className="ghost small danger slot-remove-button"
                      onClick={() => removeSlot(index)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {modSlot !== null && modSlotIndex !== null ? (
        <Modal title={t('Mods')} onClose={() => setModSlotIndex(null)}>
          <ModSelector
            required={modSlot.requiredMods}
            allowed={modSlot.allowedMods ?? []}
            freemod={Boolean(modSlot.freemod)}
            freestyle={Boolean(modSlot.freestyle)}
            platform={draft.platform}
            onChange={(mods) =>
              patchSlot(modSlotIndex, (target) => {
                target.requiredMods = mods.required;
                if (draft.platform === 'stable') {
                  target.freemod = mods.freemod;
                } else {
                  target.allowedMods = mods.freestyle ? [] : mods.allowed;
                  target.freestyle = mods.freestyle;
                }
                normalizeSlotForPlatform(target, draft.platform);
              })
            }
          />
        </Modal>
      ) : null}
      {pasteOpen ? (
        <Modal
          title={t('Paste table')}
          onClose={() => setPasteOpen(false)}
          footer={
            <>
              {stage.slots.length > 0 ? (
                <div className="segmented paste-table-mode">
                  <button
                    type="button"
                    className={`segmented-item${pasteMode === 'append' ? ' active' : ''}`}
                    onClick={() => setPasteMode('append')}
                  >
                    {t('Append')}
                  </button>
                  <button
                    type="button"
                    className={`segmented-item${pasteMode === 'replace' ? ' active' : ''}`}
                    onClick={() => setPasteMode('replace')}
                  >
                    {t('Replace')}
                  </button>
                </div>
              ) : null}
              <button type="button" className="ghost" onClick={() => setPasteOpen(false)}>
                {t('Cancel')}
              </button>
              <button
                type="button"
                className="primary"
                disabled={parsedPasteRows.length === 0}
                onClick={applyPasteRows}
              >
                {parsedPasteRows.length > 0
                  ? `${t('Import')} (${parsedPasteRows.length})`
                  : t('Import')}
              </button>
            </>
          }
        >
          <textarea
            className="paste-table-input"
            rows={7}
            autoFocus
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
          />
          {parsedPasteRows.length > 0 ? (
            <div className="paste-table-preview">
              {parsedPasteRows.map((slot, index) => (
                <div key={`${index}-${slot.beatmapId}`} className="paste-table-row">
                  <span className="slot-tag">{slot.label || '—'}</span>
                  <span className="paste-table-id">#{slot.beatmapId}</span>
                  <span className="slot-mod-list">
                    <ModStack
                      items={slot.requiredMods.map((mod) => ({
                        mod,
                        variant: 'required' as const,
                      }))}
                    />
                    {slot.freemod ? (
                      <span className="mod-chip allowed" title="Freemod">
                        FM
                      </span>
                    ) : null}
                    {slot.freestyle ? (
                      <span className="mod-chip allowed" title="Freestyle">
                        FS
                      </span>
                    ) : null}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </Modal>
      ) : null}
      {batchOpen ? (
        <Modal
          title={t('Batch mods')}
          onClose={() => setBatchOpen(false)}
          footer={
            <>
              <button type="button" className="ghost" onClick={() => setBatchOpen(false)}>
                {t('Cancel')}
              </button>
              <button type="button" className="primary" onClick={applyBatchMods}>
                {t('Apply')}
              </button>
            </>
          }
        >
          <div className="batch-mod-bar">
            <div className="batch-mod-scopes">
              <button
                type="button"
                className={`team-toggle${batchScope === 'all' ? ' active' : ''}`}
                onClick={() => setBatchScope('all')}
              >
                {t('All')}
              </button>
              {categories.map((category) => (
                <button
                  key={category}
                  type="button"
                  className={`team-toggle${batchScope === category ? ' active' : ''}`}
                  onClick={() => setBatchScope(category)}
                >
                  {category}
                </button>
              ))}
            </div>
            <div className="segmented">
              <button
                type="button"
                className={`segmented-item${batchMode === 'replace' ? ' active' : ''}`}
                onClick={() => setBatchMode('replace')}
              >
                {t('Replace')}
              </button>
              <button
                type="button"
                className={`segmented-item${batchMode === 'append' ? ' active' : ''}`}
                onClick={() => setBatchMode('append')}
              >
                {t('Append')}
              </button>
            </div>
          </div>
          <ModSelector
            required={batchMods.required}
            allowed={batchMods.allowed}
            freemod={batchMods.freemod}
            freestyle={batchMods.freestyle}
            platform={draft.platform}
            onChange={setBatchMods}
          />
        </Modal>
      ) : null}
    </div>
  );
}

function FlowEditor({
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
  const phases = stage.flow?.phases ?? [];
  const triggers = stage.flow?.triggers ?? [];
  const bestOf = deriveBestOf(stage.flow);
  const hasMatches = stage.matches.some((match) => match.type === 'match');
  const flowTotals = phases.reduce(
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
      const flow = next.stages[stageIndex]!.flow;
      if (!flow) return;
      const [moved] = flow.phases.splice(from, 1);
      if (moved) flow.phases.splice(to, 0, moved);
    });
  };

  const setPhaseCount = (phaseIndex: number, value: number) => {
    edit((next) => {
      const flow = next.stages[stageIndex]!.flow;
      if (!flow) return;
      flow.phases[phaseIndex]!.countPerTeam = value;
    });
  };

  const addPhase = (action: 'protect' | 'ban' | 'pick') => {
    edit((next) => {
      const target = next.stages[stageIndex]!;
      if (!target.flow) {
        target.flow = { phases: [], triggers: [] };
      }
      target.flow.phases.push({
        action,
        countPerTeam: action === 'pick' ? Math.max(1, Math.min(15, Math.floor((bestOf - 1) / 2) || 4)) : 1,
        order: 'abab',
      });
    });
  };

  return (
    <div className="flow-card">
      <div className="panel-head">
        <span className="flow-summary">
          BO: {stage.flow ? bestOf : '—'} | {t('Bans')}: {flowTotals.bans} | {t('Protects')}: {flowTotals.protects}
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
      {phases.map((phase, phaseIndex) => {
        const pickPhaseCount = phases.filter((entry) => entry.action === 'pick').length;
        const cannotDelete = hasMatches && phase.action === 'pick' && pickPhaseCount <= 1;
        return (
        <div
          className={`row${dragIndex === phaseIndex ? ' dragging' : ''}${overIndex === phaseIndex ? ' drag-over' : ''}`}
          key={phaseIndex}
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
                const flow = next.stages[stageIndex]!.flow;
                if (!flow) return;
                const target = flow.phases[phaseIndex]!;
                target.action = event.target.value as 'protect' | 'ban' | 'pick';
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
            value={phase.order}
            onChange={(event) =>
              edit((next) => {
                const flow = next.stages[stageIndex]!.flow;
                if (!flow) return;
                flow.phases[phaseIndex]!.order = event.target.value as 'abab' | 'aabb' | 'abba';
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
            disabled={cannotDelete}
            onClick={() =>
              edit((next) => {
                const target = next.stages[stageIndex];
                if (!target || !target.flow) return;
                const stageHasMatches = target.matches.some((match) => match.type === 'match');
                const phaseToRemove = target.flow.phases[phaseIndex];
                if (!phaseToRemove) return;
                if (
                  stageHasMatches &&
                  phaseToRemove.action === 'pick' &&
                  target.flow.phases.filter((entry) => entry.action === 'pick').length <= 1
                ) {
                  return;
                }
                target.flow.phases.splice(phaseIndex, 1);
                if (target.flow.phases.length === 0 && !stageHasMatches) {
                  target.flow = null;
                }
              })
            }
          >
            ×
          </button>
        </div>
        );
      })}

      {stage.flow ? (
        <div className="flow-triggers">
          <div className="row">
            <span className="muted small">{t('Triggers')}</span>
            <button
              type="button"
              className="ghost small"
              onClick={() =>
                edit((next) => {
                  const flow = next.stages[stageIndex]!.flow;
                  if (!flow) return;
                  flow.triggers.push({
                    subject: 'red',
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
          {triggers.map((trigger, index) => (
            <div className="row trigger-row" key={`trigger-${index}`}>
              <label className="inline-field">{t('When')}</label>
              <select
                value={trigger.subject}
                onChange={(event) =>
                  edit((next) => {
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    flow.triggers[index]!.subject = event.target.value as 'red' | 'blue';
                  })
                }
              >
                <option value="red">{t('red team')}</option>
                <option value="blue">{t('blue team')}</option>
              </select>
              <label className="inline-field">{t('reaches')}</label>
              <input
                type="number"
                min={1}
                max={Math.max(1, bestOf)}
                value={trigger.threshold}
                onChange={(event) =>
                  edit((next) => {
                    const targetStage = next.stages[stageIndex];
                    const flow = targetStage?.flow;
                    if (!flow) return;
                    const maxThreshold = Math.max(1, deriveBestOf(flow));
                    flow.triggers[index]!.threshold = Math.max(
                      1,
                      Math.min(maxThreshold, Number(event.target.value) || 1),
                    );
                  })
                }
              />
              <label className="inline-field">{t('points')}</label>
              <select
                value={trigger.grantTo}
                onChange={(event) =>
                  edit((next) => {
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    flow.triggers[index]!.grantTo = event.target.value as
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
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    flow.triggers[index]!.action = event.target.value as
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
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    flow.triggers[index]!.count = Math.max(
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
                value={trigger.repeatEvery}
                onChange={(event) =>
                  edit((next) => {
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    const value = event.target.value.trim();
                    flow.triggers[index]!.repeatEvery =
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
                    const flow = next.stages[stageIndex]!.flow;
                    if (!flow) return;
                    flow.triggers.splice(index, 1);
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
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
        const targetStage = next.stages[stageIndex];
        if (!targetStage) return;
        targetStage.winByRuleId = rule.id;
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
  const model = useModel();
  const { t } = useI18n();
  const toast = useToast();
  const selfUserId = model.state?.user?.userId ?? model.serverStatus?.userId ?? null;
  const selfUsername = model.state?.user?.username ?? model.serverStatus?.username ?? null;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [mpLinks, setMpLinks] = useState<Record<string, string>>({});
  const [refereeInput, setRefereeInput] = useState<Record<string, string>>({});
  const [pendingMatches, setPendingMatches] = useState<Set<string>>(new Set());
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
    if (selfUserId !== null && selfUsername) map.set(selfUserId, selfUsername);
    for (const team of draft.teams) {
      for (const member of team.members) {
        if (member.username) map.set(member.userId, member.username);
      }
    }
    return map;
  }, [draft.teams, selfUserId, selfUsername]);

  const addReferee = async (matchId: string) => {
    const raw = (refereeInput[matchId] ?? '').trim();
    if (!raw || pendingMatches.has(matchId)) return;
    setPendingMatches((previous) => new Set(previous).add(matchId));
    try {
      const user = await lookupOsuUserInput(raw);
      setResolvedReferees((previous) => ({ ...previous, [user.userId]: user.username }));
      edit((next) => {
        let target: Match | undefined;
        for (const s of next.stages) {
          const found = s.matches.find((entry) => entry.id === matchId);
          if (found) {
            target = found;
            break;
          }
        }
        if (!target || target.refereeIds.includes(user.userId)) return;
        target.refereeIds = [...target.refereeIds, user.userId];
      });
      setRefereeInput((previous) => ({ ...previous, [matchId]: '' }));
    } catch (cause) {
      toast.error(userLookupErrorMessage(raw, cause, t));
    } finally {
      setPendingMatches((previous) => {
        const next = new Set(previous);
        next.delete(matchId);
        return next;
      });
    }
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
    edit((next) => {
      const existingIds = new Set<string>();
      for (const s of next.stages) for (const m of s.matches) existingIds.add(m.id);
      const id = createMatchId(existingIds);
      const target = next.stages[stageIndex];
      if (!target) return;
      const minTeams = type === 'match' ? 2 : 1;
      const eligibleGroup =
        target.type === 'group'
          ? target.groups.find((group) => group.teamIds.length >= minTeams)
          : undefined;
      const base = {
        id,
        groupId: eligibleGroup ? eligibleGroup.id : null,
        refereeIds: [],
        scheduledAt: new Date().toISOString(),
      };
      if (type === 'lobby') {
        const pool = eligibleGroup ? eligibleGroup.teamIds : next.teams.map((team) => team.id);
        target.matches.push({
          ...base,
          type: 'lobby',
          teamIds: pool.slice(0, 3),
          roomMode: 'head_to_head',
          result: { roomIds: [], activeRoomId: null, beatmaps: [] },
        });
      } else {
        if (!target.flow) {
          target.flow = {
            phases: [{ action: 'pick', countPerTeam: 4, order: 'abab' }],
            triggers: [],
          };
        }
        const pool = eligibleGroup ? eligibleGroup.teamIds : next.teams.map((team) => team.id);
        target.matches.push({
          ...base,
          type: 'match',
          teamRedId: pool[0]!,
          teamBlueId: pool[1]!,
          roomMode: 'team_versus',
          result: { scoreRed: 0, scoreBlue: 0, roomIds: [], activeRoomId: null, beatmaps: [] },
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
                    : '—'}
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
                >
                  <Icon name="link" size="sm" />
                </button>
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
                    {stage.type === 'group' ? (
                      <Field label={t('Group')}>
                        <select
                          value={match.groupId === null ? '' : String(match.groupId)}
                          onChange={(event) =>
                            patchMatch(index, (target) => {
                              target.groupId =
                                event.target.value === '' ? null : Number(event.target.value);
                            })
                          }
                        >
                          <option value="">—</option>
                          {stage.groups.map((group) => (
                            <option key={group.id} value={String(group.id)}>
                              {group.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ) : null}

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
                          allowUsername
                          className="compact-input"
                          value={refereeInput[match.id] ?? ''}
                          disabled={pendingMatches.has(match.id)}
                          onChange={(value) =>
                            setRefereeInput((previous) => ({ ...previous, [match.id]: value }))
                          }
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                            event.preventDefault();
                            void addReferee(match.id);
                          }}
                          placeholder={t('user id')}
                        />
                        <button
                          type="button"
                          className="ghost small"
                          disabled={
                            pendingMatches.has(match.id) || !(refereeInput[match.id] ?? '').trim()
                          }
                          onClick={() => void addReferee(match.id)}
                        >
                          {t('+ referee')}
                        </button>
                        <button
                          type="button"
                          className="ghost small"
                          disabled={selfUserId === null || match.refereeIds.includes(selfUserId)}
                          onClick={() => {
                            if (selfUserId === null || match.refereeIds.includes(selfUserId)) return;
                            patchMatch(index, (target) => {
                              if (!target.refereeIds.includes(selfUserId)) {
                                target.refereeIds = [...target.refereeIds, selfUserId];
                              }
                            });
                          }}
                        >
                          {t('Join')}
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
                                if (target.type !== 'match') return;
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
                                if (target.type !== 'match') return;
                                target.result.scoreBlue = Math.max(
                                  0,
                                  Math.floor(Number(event.target.value) || 0),
                                );
                              })
                            }
                          />
                        </Field>
                      </>
                    ) : null}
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

