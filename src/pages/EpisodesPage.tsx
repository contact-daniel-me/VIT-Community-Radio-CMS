import { useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAsync } from '@/hooks/useAsync';
import { useCurrentUser } from '@/hooks/useAuth';
import { useScheduledTransitionRefresh } from '@/hooks/useScheduledTransitionRefresh';
import { useSuccessFeedback } from '@/hooks/useSuccessFeedback';
import {
  Banner,
  Loading,
  PageHeader,
  PublishStatusBadge,
  UnifiedStatusBadge,
} from '@/components/ui';
import { HomepageScheduleDialog } from '@/components/studio/HomepageScheduleDialog';
import { ShareEpisodeDialog } from '@/components/ShareEpisodeDialog';
import { SortDropdown } from '@/components/SortDropdown';
import { isEpisodeScheduledAndShareable } from '@/utils/sharing';
import { episodeService, type EpisodeInput, type EpisodeWithRelations } from '@/services/episodeService';
import { resolveEpisodePublishStatus } from '@/services/qcService';
import { programService } from '@/services/programService';
import { userService } from '@/services/userService';
import { mixotaService } from '@/services/mixotaService';
import { can } from '@/lib/permissions';
import { errorMessage } from '@/lib/errors';
import { formatDate, formatDateTime, formatDuration } from '@/utils/datetime';
import { EPISODE_SORT_OPTIONS, sortEpisodes } from '@/utils/sorting';
import { downloadBulkZip } from '@/utils/download';
import type { ContentLifecycleBucket, EpisodeStatus } from '@/types/database';

type TabKey = 'ALL' | 'DRAFT' | 'RAW_AUDIO' | 'PENDING_QC' | 'APPROVED' | 'REJECTED' | 'ARCHIVED';

interface EpisodeTabItem {
  key: TabKey;
  label: string;
  status: EpisodeStatus | '';
}

const EPISODE_TABS: EpisodeTabItem[] = [
  { key: 'ALL', label: 'All Episodes', status: '' },
  { key: 'DRAFT', label: 'Drafts', status: 'DRAFT' },
  { key: 'RAW_AUDIO', label: 'Raw Audio Uploaded', status: 'DRAFT' },
  { key: 'PENDING_QC', label: 'Pending QC', status: 'PENDING_QC' },
  { key: 'APPROVED', label: 'Approved / QC Done', status: 'APPROVED' },
  { key: 'REJECTED', label: 'Rejected', status: 'REJECTED' },
  { key: 'ARCHIVED', label: 'Archived', status: 'ARCHIVED' },
];

export function EpisodesPage() {
  const profile = useCurrentUser();
  const [params, setParams] = useSearchParams();

  const programFilter = params.get('program') ?? '';
  const rawStatus = (params.get('status') ?? '').toUpperCase();
  const activeTab: TabKey =
    rawStatus === 'DRAFT' ||
    rawStatus === 'RAW_AUDIO' ||
    rawStatus === 'RAW_AUDIO_UPLOADED' ||
    rawStatus === 'PENDING_QC' ||
    rawStatus === 'APPROVED' ||
    rawStatus === 'REJECTED' ||
    rawStatus === 'ARCHIVED'
      ? (rawStatus === 'RAW_AUDIO_UPLOADED' ? 'RAW_AUDIO' : (rawStatus as TabKey))
      : 'ALL';

  const isRj = profile.role === 'RJ';
  const mineOnly = isRj || params.get('mine') === '1';
  const search = params.get('q') ?? '';
  const sortBy = params.get('sort') ?? 'date_desc';

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  const [publishFilter, setPublishFilter] = useState<
    'ALL' | 'DRAFT' | 'NOT_SCHEDULED' | 'SCHEDULED' | 'PUBLISHED' | 'EXPIRED' | 'FAILED'
  >('ALL');

  const handleTabClick = (tabKey: TabKey) => {
    setSelected(new Set());
    setPublishFilter('ALL');
    if (tabKey === 'ALL') {
      setParam('status', '');
    } else {
      setParam('status', tabKey);
    }
  };

  const programs = useAsync(() => programService.getPrograms(), []);
  const rjs = useAsync(() => userService.getActiveUsersByRole('RJ'), []);

  const counts = useAsync(
    () =>
      episodeService.getStatusCounts({
        programId: programFilter || undefined,
        mineOnly: mineOnly ? profile.id : undefined,
        search: search || undefined,
      }),
    [programFilter, mineOnly, search, profile.id],
  );

  const episodes = useAsync(
    async () => {
      await episodeService.syncContentLifecycle();
      return episodeService.getEpisodes({
        programId: programFilter || undefined,
        status: activeTab === 'ALL' ? undefined : (activeTab === 'RAW_AUDIO' ? 'DRAFT' : activeTab),
        hasRawAudio: activeTab === 'RAW_AUDIO' ? true : (activeTab === 'DRAFT' ? false : undefined),
        mineOnly: mineOnly ? profile.id : undefined,
        search: search || undefined,
      });
    },
    [programFilter, activeTab, mineOnly, search, profile.id],
  );

  const scheduleMap = useAsync(
    () =>
      episodes.data && episodes.data.length > 0
        ? episodeService.getEpisodeScheduleSummaries(episodes.data.map((ep) => ep.id))
        : Promise.resolve(new Map()),
    [episodes.data],
  );

  const publishSummary = useMemo(() => {
    const list = episodes.data ?? [];
    const schedulesByEp = scheduleMap.data ?? new Map();
    const now = new Date();
    const countsByBucket = {
      ALL: list.length,
      DRAFT: 0,
      NOT_SCHEDULED: 0,
      SCHEDULED: 0,
      PUBLISHED: 0,
      EXPIRED: 0,
      FAILED: 0,
    };
    const statusMap = new Map<string, ContentLifecycleBucket>();
    for (const ep of list) {
      const bucket = resolveEpisodePublishStatus(ep, now, schedulesByEp.get(ep.id) ?? []);
      statusMap.set(ep.id, bucket);
      if (bucket === 'DRAFT') countsByBucket.DRAFT++;
      else if (bucket === 'NOT_SCHEDULED') countsByBucket.NOT_SCHEDULED++;
      else if (bucket === 'SCHEDULED') countsByBucket.SCHEDULED++;
      else if (bucket === 'PUBLISHED') countsByBucket.PUBLISHED++;
      else if (bucket === 'EXPIRED') countsByBucket.EXPIRED++;
      else if (bucket === 'FAILED') countsByBucket.FAILED++;
    }
    const filtered =
      publishFilter === 'ALL'
        ? list
        : list.filter((ep) => statusMap.get(ep.id) === publishFilter);
    const visible = sortEpisodes(filtered, sortBy);
    return { countsByBucket, statusMap, visible };
  }, [episodes.data, scheduleMap.data, publishFilter, sortBy]);

  const boundaryTimestamps = useMemo(
    () =>
      (episodes.data ?? []).flatMap((ep) => [
        ep.scheduled_at ?? ep.homepage_publish_at,
        ep.expires_at ?? ep.homepage_expires_at,
      ]),
    [episodes.data],
  );
  useScheduledTransitionRefresh(boundaryTimestamps, () => {
    void Promise.all([episodes.reload(), counts.reload()]);
  });

  const [form, setForm] = useState<EpisodeInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { notifySave } = useSuccessFeedback();
  const [schedulingEpisode, setSchedulingEpisode] = useState<EpisodeWithRelations | null>(null);
  const [sharingEpisode, setSharingEpisode] = useState<EpisodeWithRelations | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const activePrograms = (programs.data ?? []).filter((p) => p.active);

  const openCreate = () => {
    setError(null);
    setForm({
      program_id: programFilter || activePrograms[0]?.id || '',
      title: '',
      description: '',
      episode_number: null,
      host_name: (profile.role === 'RJ' || profile.role === 'QC') ? profile.full_name : '',
      assigned_rj: (profile.role === 'RJ' || profile.role === 'QC') ? profile.id : null,
    });
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;

    if (!form.program_id) {
      setError('Choose the programme this episode belongs to.');
      return;
    }
    if (form.title.trim().length < 2) {
      setError('Give the episode a title.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const created = await episodeService.createEpisode(form, profile.id);
      setForm(null);
      notifySave({
        title: 'Episode draft saved',
        detail: created.title,
        dedupeKey: `ep-create:${created.id}`,
      });
      await Promise.all([episodes.reload(), counts.reload()]);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <PageHeader
        title={isRj ? "My Episodes" : "Episodes"}
        description="Create a draft, attach the audio, then send it to QC."
        actions={
          can.createEpisode(profile.role) && (
            <button
              type="button"
              className="primary"
              onClick={openCreate}
              disabled={activePrograms.length === 0}
            >
              New episode
            </button>
          )
        }
      />

      <Banner>{error}</Banner>
      {notice && <Banner kind="info">{notice}</Banner>}
      {activePrograms.length === 0 && !programs.loading && (
        <Banner kind="info">
          There are no active programs yet.{' '}
          {can.manageProgram(profile.role) ? (
            <>
              Create one under <Link to="/programs">Programs</Link> before adding episodes.
            </>
          ) : (
            'Please contact an administrator to create a program before adding episodes.'
          )}
        </Banner>
      )}

      {form && (
        <form className="card" onSubmit={create}>
          <h2>New episode</h2>
          <div className="form-grid cols-2">
            <div>
              <label htmlFor="program">Program</label>
              <select
                id="program"
                value={form.program_id}
                onChange={(e) => setForm({ ...form, program_id: e.target.value })}
                required
              >
                <option value="">Choose a program</option>
                {activePrograms.map((program) => (
                  <option key={program.id} value={program.id}>
                    {program.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="title">Title</label>
              <input
                id="title"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                required
                maxLength={200}
              />
            </div>
            <div>
              <label htmlFor="number">
                Episode number <span className="hint">(optional)</span>
              </label>
              <input
                id="number"
                type="number"
                min={1}
                value={form.episode_number ?? ''}
                onChange={(e) =>
                  setForm({
                    ...form,
                    episode_number: e.target.value ? Number(e.target.value) : null,
                  })
                }
              />
            </div>
            <div>
              <label htmlFor="hostname">Host on this episode</label>
              <input
                id="hostname"
                value={form.host_name ?? ''}
                onChange={(e) => setForm({ ...form, host_name: e.target.value })}
                maxLength={120}
              />
            </div>
            {profile.role !== 'RJ' && (
              <div>
                <label htmlFor="assigned">
                  Assign to RJ <span className="hint">(optional)</span>
                </label>
                <select
                  id="assigned"
                  value={form.assigned_rj ?? ''}
                  onChange={(e) => setForm({ ...form, assigned_rj: e.target.value || null })}
                >
                  <option value="">Nobody yet</option>
                  {(rjs.data ?? []).map((rj) => (
                    <option key={rj.id} value={rj.id}>
                      {rj.full_name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="span-2">
              <label htmlFor="desc">Description</label>
              <textarea
                id="desc"
                value={form.description ?? ''}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                maxLength={4000}
              />
            </div>
          </div>

          <div className="actions-row">
            <button type="submit" className="primary" disabled={saving}>
              {saving ? 'Creating...' : 'Create draft'}
            </button>
            <button type="button" onClick={() => setForm(null)} disabled={saving}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Horizontal episode status tabs */}
      <div className="tabs-nav-wrap">
        <div className="tabs" role="tablist" aria-label="Episode status tabs">
          {EPISODE_TABS.map((tab) => {
            const count = counts.data ? counts.data[tab.key] : 0;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                role="tab"
                type="button"
                aria-selected={isActive}
                className={`tab ${isActive ? 'is-active' : ''}`}
                onClick={() => handleTabClick(tab.key)}
              >
                {tab.label}
                <span className="tab-count">{counts.loading && !counts.data ? '…' : count}</span>
              </button>
            );
          })}
        </div>
      </div>

      <section className="card">
        <div className="filters">
          <input
            type="search"
            placeholder="Search titles"
            value={search}
            onChange={(e) => setParam('q', e.target.value)}
            aria-label="Search episodes"
          />
          <select
            value={programFilter}
            onChange={(e) => setParam('program', e.target.value)}
            aria-label="Filter by program"
          >
            <option value="">All programs</option>
            {(programs.data ?? []).map((program) => (
              <option key={program.id} value={program.id}>
                {program.name}
              </option>
            ))}
          </select>
          <SortDropdown
            value={sortBy}
            onChange={(val) => setParam('sort', val === 'date_desc' ? '' : val)}
            options={EPISODE_SORT_OPTIONS}
            ariaLabel="Sort episodes"
            id="episodes-sort-select"
          />
          {!isRj && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={mineOnly}
                onChange={(e) => setParam('mine', e.target.checked ? '1' : '')}
              />
              Only mine
            </label>
          )}
        </div>

        <div className="tabs-nav-wrap" style={{ marginBottom: '0.85rem' }}>
          <div className="tabs" role="tablist" aria-label="Publishing lifecycle filter" style={{ margin: 0 }}>
            {(
              [
                { key: 'ALL', label: 'All Releases' },
                { key: 'DRAFT', label: 'Draft' },
                { key: 'NOT_SCHEDULED', label: 'Not Scheduled' },
                { key: 'SCHEDULED', label: 'Scheduled' },
                { key: 'PUBLISHED', label: 'Published' },
                { key: 'EXPIRED', label: 'Expired' },
                { key: 'FAILED', label: 'Failed' },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={publishFilter === item.key}
                className={`tab ${publishFilter === item.key ? 'is-active' : ''}`}
                onClick={() => {
                  setSelected(new Set());
                  setPublishFilter(item.key);
                }}
              >
                {item.label}
                <span className="tab-count">{publishSummary.countsByBucket[item.key]}</span>
              </button>
            ))}
          </div>
        </div>

        {episodes.loading ? (
          <Loading />
        ) : episodes.error ? (
          <Banner>{episodes.error}</Banner>
        ) : publishSummary.visible.length === 0 ? (
          <EpisodeEmptyState
            activeTab={activeTab}
            hasFilters={Boolean(search.trim() || programFilter || (mineOnly && !isRj) || publishFilter !== 'ALL' || (sortBy && sortBy !== 'date_desc'))}
            onResetFilters={() => {
              const next = new URLSearchParams(params);
              next.delete('q');
              next.delete('program');
              next.delete('sort');
              if (!isRj) next.delete('mine');
              setPublishFilter('ALL');
              setParams(next, { replace: true });
            }}
            canCreate={can.createEpisode(profile.role) && activePrograms.length > 0}
            onCreate={openCreate}
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {profile.role === 'ADMIN' && (
                    <th style={{ width: '40px' }}>
                      <input
                        type="checkbox"
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelected(new Set(publishSummary.visible.map((ep) => ep.id)));
                          } else {
                            setSelected(new Set());
                          }
                        }}
                        checked={selected.size > 0 && selected.size === publishSummary.visible.length}
                        aria-label="Select all episodes"
                      />
                    </th>
                  )}
                  <th>Episode ID</th>
                  <th>Episode</th>
                  <th>Program</th>
                  <th>Host</th>
                  <th>Audio</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {publishSummary.visible.map((episode) => {
                  const pubStatus = publishSummary.statusMap.get(episode.id) ?? resolveEpisodePublishStatus(episode);
                  const isShareable = isEpisodeScheduledAndShareable(episode, pubStatus);
                  return (
                  <tr key={episode.id}>
                    {profile.role === 'ADMIN' && (
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.has(episode.id)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(episode.id);
                            else next.delete(episode.id);
                            setSelected(next);
                          }}
                          aria-label={`Select ${episode.title}`}
                        />
                      </td>
                    )}
                    <td>
                      <span style={{ fontFamily: 'monospace', opacity: 0.8, fontSize: '0.9em', letterSpacing: '0.5px' }}>{episode.episode_id}</span>
                    </td>
                    <td>
                      <Link to={`/admin/episodes/${episode.id}`}>{episode.title}</Link>
                      {episode.episode_number && (
                        <span className="muted small"> #{episode.episode_number}</span>
                      )}
                    </td>
                    <td>{episode.program?.name ?? '--'}</td>
                    <td>{episode.host_name ?? episode.assignee?.full_name ?? '--'}</td>
                    <td className="small">
                      {episode.audio_file
                        ? formatDuration(
                            episode.audio_file.duration_seconds ?? episode.duration_seconds,
                          )
                        : <span className="muted">None</span>}
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', alignItems: 'flex-start' }}>
                        <UnifiedStatusBadge episode={episode} />
                        {episode.status === 'APPROVED' && (
                          (() => {
                            const isAdminOrProducer = profile.role === 'ADMIN' || profile.role === 'PRODUCER';
                            const pubStatus = publishSummary.statusMap.get(episode.id) ?? resolveEpisodePublishStatus(episode);
                            const schedAt = episode.scheduled_at ?? episode.homepage_publish_at ?? null;
                            const pubAt = episode.published_at ?? (pubStatus === 'PUBLISHED' ? episode.homepage_publish_at : null) ?? null;
                            const expAt = episode.expires_at ?? episode.homepage_expires_at ?? null;

                            return (
                              <>
                                <button
                                  type="button"
                                  className="link-reset"
                                  style={{
                                    background: 'transparent',
                                    border: 'none',
                                    padding: 0,
                                    cursor: isAdminOrProducer ? 'pointer' : 'default',
                                  }}
                                  title={
                                    isAdminOrProducer
                                      ? 'Click to manage publishing schedule'
                                      : `Publishing status: ${pubStatus}`
                                  }
                                  onClick={() => isAdminOrProducer && setSchedulingEpisode(episode)}
                                >
                                  <PublishStatusBadge status={pubStatus} />
                                </button>
                                {pubStatus === 'SCHEDULED' && schedAt && (
                                  <span className="small muted" style={{ fontSize: '0.72rem' }}>
                                    Publishes {formatDateTime(schedAt)}
                                  </span>
                                )}
                                {pubStatus === 'PUBLISHED' && pubAt && (
                                  <span className="small muted" style={{ fontSize: '0.72rem' }}>
                                    Published {formatDateTime(pubAt)}
                                  </span>
                                )}
                                {pubStatus === 'EXPIRED' && expAt && (
                                  <span className="small muted" style={{ fontSize: '0.72rem' }}>
                                    Expired {formatDateTime(expAt)}
                                  </span>
                                )}
                                {pubStatus === 'FAILED' && (
                                  <span className="small" style={{ fontSize: '0.72rem', color: 'var(--accent)' }}>
                                    {episode.publish_error ?? 'Publishing failed'}
                                  </span>
                                )}
                              </>
                            );
                          })()
                        )}
                      </div>
                    </td>
                    <td className="small muted">{formatDate(episode.updated_at)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <Link
                        to={`/admin/episodes/${episode.id}`}
                        className="btn btn-outline small"
                        style={{ padding: '0.25rem 0.6rem', fontSize: '0.82rem', textDecoration: 'none', display: 'inline-block' }}
                      >
                        Manage
                      </Link>
                      {isShareable && (
                        <button
                          type="button"
                          className="btn btn-outline small btn-share-episode"
                          style={{
                            padding: '0.25rem 0.5rem',
                            fontSize: '0.82rem',
                            marginLeft: '0.4rem',
                            color: '#1d4ed8',
                            borderColor: '#bfdbfe',
                            backgroundColor: '#eff6ff',
                          }}
                          title="Share scheduled episode public link"
                          onClick={() => setSharingEpisode(episode)}
                        >
                          Share
                        </button>
                      )}
                      {(episode.final_audio_file_id || episode.audio_file_id) && (
                        <button
                          type="button"
                          className="btn btn-outline small"
                          style={{ padding: '0.25rem 0.5rem', fontSize: '0.82rem', marginLeft: '0.4rem' }}
                          title="Open in Mixota Audio Editor"
                          onClick={() => {
                            const recId = episode.final_audio_file_id || episode.audio_file_id!;
                            void mixotaService.openInMixota({
                              recordingId: recId,
                              episodeId: episode.id,
                              title: episode.title,
                              targetField: 'final_audio_file_id',
                            });
                          }}
                        >
                          Mixota
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              </tbody>
            </table>
          </div>
        )}
        {profile.role === 'ADMIN' && (episodes.data ?? []).length > 0 && (
          <div className="actions-row" style={{ marginTop: '1.5rem', padding: '1rem', background: 'var(--surface-sunken)', borderRadius: '8px', flexWrap: 'wrap' }}>
            <span className="small muted" style={{ alignSelf: 'center' }}>
              {selected.size > 0 ? `${selected.size} selected` : 'Bulk downloads'}
            </span>
            <button
              type="button"
              className="small primary"
              disabled={busy}
              onClick={async () => {
                const eps = (episodes.data ?? []).filter(ep => ep.audio_file && !ep.audio_file.deleted_at);
                const files = eps.map(ep => ({
                  storagePath: ep.audio_file!.storage_path,
                  filename: `RAW_${ep.id}_${ep.audio_file!.file_name}`
                }));
                if (files.length === 0) {
                  setError('No valid raw audio files available in this list.');
                  return;
                }
                setBusy(true);
                try {
                  await downloadBulkZip(files, 'vit_all_raw_audio.zip');
                  setSelected(new Set());
                } catch(e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Download All Raw
            </button>
            <button
              type="button"
              className="small primary"
              disabled={busy}
              onClick={async () => {
                const eps = (episodes.data ?? []).filter(ep => ep.final_audio_file);
                const files = eps.map(ep => ({
                  storagePath: ep.final_audio_file!.storage_path,
                  filename: `FINAL_${ep.id}_${ep.final_audio_file!.file_name}`
                }));
                if (files.length === 0) {
                  setError('No valid final audio files available in this list.');
                  return;
                }
                setBusy(true);
                try {
                  await downloadBulkZip(files, 'vit_all_final_audio.zip');
                  setSelected(new Set());
                } catch(e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Download All Final
            </button>
            
            {selected.size > 0 && (
              <>
                <div style={{ width: '1px', background: 'var(--border)', margin: '0 0.5rem' }} />
                <button
                  type="button"
                  className="small"
                  disabled={busy}
                  onClick={async () => {
                    const eps = (episodes.data ?? []).filter(ep => selected.has(ep.id) && ep.audio_file && !ep.audio_file.deleted_at);
                    const files = eps.map(ep => ({
                      storagePath: ep.audio_file!.storage_path,
                      filename: `RAW_${ep.id}_${ep.audio_file!.file_name}`
                    }));
                    if (files.length === 0) {
                      setError('No valid raw audio files selected.');
                      return;
                    }
                    setBusy(true);
                    try {
                      await downloadBulkZip(files, 'vit_selected_raw_audio.zip');
                      setSelected(new Set());
                    } catch(e) {
                      setError(errorMessage(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Download Selected Raw
                </button>
                <button
                  type="button"
                  className="small"
                  disabled={busy}
                  onClick={async () => {
                    const eps = (episodes.data ?? []).filter(ep => selected.has(ep.id) && ep.final_audio_file);
                    const files = eps.map(ep => ({
                      storagePath: ep.final_audio_file!.storage_path,
                      filename: `FINAL_${ep.id}_${ep.final_audio_file!.file_name}`
                    }));
                    if (files.length === 0) {
                      setError('No valid final audio files selected.');
                      return;
                    }
                    setBusy(true);
                    try {
                      await downloadBulkZip(files, 'vit_selected_final_audio.zip');
                      setSelected(new Set());
                    } catch(e) {
                      setError(errorMessage(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Download Selected Final
                </button>
              </>
            )}
          </div>
        )}
      </section>

      {schedulingEpisode && (
        <HomepageScheduleDialog
          episode={schedulingEpisode}
          onClose={() => setSchedulingEpisode(null)}
          onSaved={(msg) => {
            setSchedulingEpisode(null);
            setNotice(msg);
            void Promise.all([episodes.reload(), counts.reload()]);
          }}
        />
      )}

      {sharingEpisode && (
        <ShareEpisodeDialog
          episode={{
            id: sharingEpisode.id,
            title: sharingEpisode.title,
            program: sharingEpisode.program,
            scheduled_at: sharingEpisode.scheduled_at,
            homepage_publish_at: sharingEpisode.homepage_publish_at,
          }}
          onClose={() => setSharingEpisode(null)}
        />
      )}
    </>
  );
}

function EpisodeEmptyState({
  activeTab,
  hasFilters,
  onResetFilters,
  canCreate,
  onCreate,
}: {
  activeTab: TabKey;
  hasFilters: boolean;
  onResetFilters: () => void;
  canCreate: boolean;
  onCreate: () => void;
}) {
  const getEmptyDetails = () => {
    if (hasFilters) {
      return {
        title: 'No matching episodes',
        desc: 'No episodes matched your current search and filter settings. Try adjusting or clearing your filters to see more results.',
        showReset: true,
      };
    }
    switch (activeTab) {
      case 'DRAFT':
        return {
          title: 'No draft episodes',
          desc: 'There are no episodes in draft without audio. Create a draft to start producing a new radio show.',
          actionText: canCreate ? 'New episode draft' : undefined,
          actionFn: onCreate,
        };
      case 'RAW_AUDIO':
        return {
          title: 'No raw audio episodes',
          desc: 'There are no draft episodes with raw audio uploaded. Attach audio to a draft to proceed.',
        };
      case 'PENDING_QC':
        return {
          title: 'No episodes pending QC',
          desc: 'The QC pipeline is currently clear. Episodes submitted for Quality Control review will appear here.',
        };
      case 'APPROVED':
        return {
          title: 'No approved episodes',
          desc: 'No episodes have been approved yet. Episodes that pass QC review become approved and ready for broadcast scheduling.',
        };
      case 'REJECTED':
        return {
          title: 'No rejected episodes',
          desc: 'No episodes have been rejected. Any episodes flagged by QC with requested revisions will be shown here.',
        };
      case 'ARCHIVED':
        return {
          title: 'No archived episodes',
          desc: 'Archived episodes are preserved here for historical records and reference.',
        };
      case 'ALL':
      default:
        return {
          title: 'No episodes found',
          desc: 'No episodes have been created yet. Start by creating the station’s first episode.',
          actionText: canCreate ? 'Create first episode' : undefined,
          actionFn: onCreate,
        };
    }
  };

  const details = getEmptyDetails();

  return (
    <div className="episode-empty-state">
      <div className="episode-empty-icon" aria-hidden="true">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      </div>
      <h3 className="episode-empty-title">{details.title}</h3>
      <p className="episode-empty-desc">{details.desc}</p>
      {details.showReset && (
        <button
          type="button"
          className="btn btn-outline small"
          onClick={onResetFilters}
          style={{ marginTop: '0.85rem' }}
        >
          Clear filters
        </button>
      )}
      {details.actionText && details.actionFn && (
        <button
          type="button"
          className="primary small"
          onClick={details.actionFn}
          style={{ marginTop: '0.85rem' }}
        >
          {details.actionText}
        </button>
      )}
    </div>
  );
}
