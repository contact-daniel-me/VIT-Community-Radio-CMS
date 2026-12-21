import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  EPISODE_SORT_OPTIONS,
  AUDIO_LIBRARY_SORT_OPTIONS,
  sortEpisodes,
  sortAudioLibrary,
  type AudioLibraryItem,
} from '@/utils/sorting';
import type { EpisodeWithRelations } from '@/services/episodeService';
import type { ProgramRow } from '@/types/database';

const ROOT = path.resolve(__dirname, '../../');

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('CMS Sorting Feature - Episodes, QC, and Audio Library', () => {
  const episodesPageTsx = readSrc('src/pages/EpisodesPage.tsx');
  const qcPageTsx = readSrc('src/pages/QcPage.tsx');
  const audioLibraryPageTsx = readSrc('src/pages/AudioLibraryPage.tsx');
  const sortDropdownTsx = readSrc('src/components/SortDropdown.tsx');
  const appCss = readSrc('src/styles/app.css');

  describe('1. SortDropdown Component and UI Styling', () => {
    it('defines the SortDropdown component with accessible label and select', () => {
      expect(sortDropdownTsx).toContain('sort-dropdown-wrap');
      expect(sortDropdownTsx).toContain('sort-dropdown-select');
      expect(sortDropdownTsx).toContain('sort-dropdown-label');
      expect(sortDropdownTsx).toContain('<select');
    });

    it('contains styles in app.css for the sort dropdown', () => {
      expect(appCss).toContain('.sort-dropdown-wrap');
      expect(appCss).toContain('.sort-dropdown-select');
      expect(appCss).toContain('.sort-dropdown-label');
    });

    it('exports standard sort options for episodes and audio library', () => {
      expect(EPISODE_SORT_OPTIONS.length).toBeGreaterThanOrEqual(10);
      expect(AUDIO_LIBRARY_SORT_OPTIONS.length).toBeGreaterThanOrEqual(10);
    });
  });

  describe('2. Episode Sorting Utility (sortEpisodes)', () => {
    const mockProgramA: ProgramRow = {
      id: 'prog-1',
      name: 'Alpha Talk',
      category: 'Talk',
      description: null,
      host_name: 'Host 1',
      artwork_url: null,
      default_duration_minutes: 30,
      requires_audio: true,
      active: true,
      created_by: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };

    const mockProgramB: ProgramRow = {
      id: 'prog-2',
      name: 'Beta Music',
      category: 'Music',
      description: null,
      host_name: 'Host 2',
      artwork_url: null,
      default_duration_minutes: 30,
      requires_audio: true,
      active: true,
      created_by: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };

    const mockEpisodes: EpisodeWithRelations[] = [
      {
        id: 'ep-1',
        episode_id: 'VITCR-EP-0002',
        title: 'Morning Drive',
        program_id: 'prog-2',
        program: mockProgramB,
        host_name: 'Zoe RJ',
        duration_seconds: 120,
        audio_file: {
          id: 'aud-1',
          file_name: 'morning.mp3',
          storage_path: 'raw/1.mp3',
          file_size: 2048,
          duration_seconds: 120,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          deleted_at: null,
          episode_id: 'ep-1',
          storage_provider: 'r2',
        },
        final_audio_file: {
          id: 'aud-f1',
          file_name: 'morning_final.mp3',
          storage_path: 'final/1.mp3',
          file_size: 4096,
          duration_seconds: 120,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          deleted_at: null,
          episode_id: 'ep-1',
          storage_provider: 'r2',
        },
        status: 'APPROVED',
        created_at: '2026-01-01T10:00:00Z',
        updated_at: '2026-01-05T10:00:00Z',
        submitted_at: '2026-01-02T10:00:00Z',
        reviewed_at: '2026-01-03T10:00:00Z',
        scheduled_at: null,
        published_at: null,
        expires_at: null,
        homepage_publish_at: null,
        homepage_expires_at: null,
        raw_file_delete_at: null,
        description: null,
        episode_number: 1,
        created_by: 'u1',
        assigned_rj: null,
        author: null,
        assignee: null,
        archived_at: null,
        audio_file_id: 'aud-1',
        final_audio_file_id: 'aud-f1',
      },
      {
        id: 'ep-2',
        episode_id: 'VITCR-EP-0001',
        title: 'Afternoon Beats',
        program_id: 'prog-1',
        program: mockProgramA,
        host_name: 'Alex RJ',
        duration_seconds: 300,
        audio_file: {
          id: 'aud-2',
          file_name: 'afternoon.mp3',
          storage_path: 'raw/2.mp3',
          file_size: 5120,
          duration_seconds: 300,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-02T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          deleted_at: null,
          episode_id: 'ep-2',
          storage_provider: 'r2',
        },
        final_audio_file: {
          id: 'aud-f2',
          file_name: 'afternoon_final.mp3',
          storage_path: 'final/2.mp3',
          file_size: 10240,
          duration_seconds: 300,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-02T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          deleted_at: null,
          episode_id: 'ep-2',
          storage_provider: 'r2',
        },
        status: 'PENDING_QC',
        created_at: '2026-01-02T10:00:00Z',
        updated_at: '2026-01-04T10:00:00Z',
        submitted_at: '2026-01-03T10:00:00Z',
        reviewed_at: null,
        scheduled_at: null,
        published_at: null,
        expires_at: null,
        homepage_publish_at: null,
        homepage_expires_at: null,
        raw_file_delete_at: null,
        description: null,
        episode_number: 2,
        created_by: 'u1',
        assigned_rj: null,
        author: null,
        assignee: null,
        archived_at: null,
        audio_file_id: 'aud-2',
        final_audio_file_id: 'aud-f2',
      },
    ];

    it('defines comprehensive episode sorting options', () => {
      const values = EPISODE_SORT_OPTIONS.map((o) => o.value);
      expect(values).toContain('date_desc');
      expect(values).toContain('date_asc');
      expect(values).toContain('scheduled_asc');
      expect(values).toContain('scheduled_desc');
      expect(values).toContain('name_asc');
      expect(values).toContain('name_desc');
      expect(values).toContain('duration_desc');
      expect(values).toContain('duration_asc');
      expect(values).toContain('filesize_desc');
      expect(values).toContain('filesize_asc');
      expect(values).toContain('id_asc');
      expect(values).toContain('id_desc');
      expect(values).toContain('program_asc');
      expect(values).toContain('program_desc');
      expect(values).toContain('host_asc');
      expect(values).toContain('host_desc');
    });

    it('sorts episodes by Name (A–Z and Z–A)', () => {
      const az = sortEpisodes(mockEpisodes, 'name_asc');
      expect(az[0].title).toBe('Afternoon Beats');
      expect(az[1].title).toBe('Morning Drive');

      const za = sortEpisodes(mockEpisodes, 'name_desc');
      expect(za[0].title).toBe('Morning Drive');
      expect(za[1].title).toBe('Afternoon Beats');
    });

    it('sorts episodes by Date (Newest and Oldest)', () => {
      const newest = sortEpisodes(mockEpisodes, 'date_desc');
      expect(newest[0].id).toBe('ep-1'); // updated Jan 5
      expect(newest[1].id).toBe('ep-2'); // updated Jan 4

      const oldest = sortEpisodes(mockEpisodes, 'date_asc');
      expect(oldest[0].id).toBe('ep-2');
      expect(oldest[1].id).toBe('ep-1');
    });

    it('sorts episodes chronologically by Scheduled Ascending and Scheduled Descending across schedule fields, missing dates, and search', () => {
      const scheduledMock = [
        {
          ...mockEpisodes[0],
          id: 'sched-late',
          title: 'Campus Late Release',
          scheduled_at: '2027-01-15T14:00:00Z',
          homepage_publish_at: null,
          activeSchedule: null,
        },
        {
          ...mockEpisodes[1],
          id: 'sched-early',
          title: 'Campus Early Slot',
          scheduled_at: null,
          homepage_publish_at: null,
          activeSchedule: { start_time: '2027-01-03T09:00:00Z', end_time: '2027-01-03T09:30:00Z' },
        },
        {
          ...mockEpisodes[0],
          id: 'sched-mid',
          title: 'Campus Mid Homepage',
          scheduled_at: null,
          homepage_publish_at: '2027-01-08T10:30:00Z',
          activeSchedule: null,
        },
        {
          ...mockEpisodes[1],
          id: 'sched-missing',
          title: 'Unscheduled Item',
          scheduled_at: null,
          homepage_publish_at: null,
          activeSchedule: null,
        },
        {
          ...mockEpisodes[0],
          id: 'sched-invalid',
          title: 'Invalid Date Item',
          scheduled_at: 'not-a-valid-date',
          homepage_publish_at: null,
          activeSchedule: null,
        },
      ];

      const asc = sortEpisodes(scheduledMock, 'scheduled_asc');
      expect(asc.slice(0, 3).map((e) => e.id)).toEqual(['sched-early', 'sched-mid', 'sched-late']);
      expect(asc.slice(3).map((e) => e.id)).toContain('sched-missing');
      expect(asc.slice(3).map((e) => e.id)).toContain('sched-invalid');

      const desc = sortEpisodes(scheduledMock, 'scheduled_desc');
      expect(desc.slice(0, 3).map((e) => e.id)).toEqual(['sched-late', 'sched-mid', 'sched-early']);
      expect(desc.slice(3).map((e) => e.id)).toContain('sched-missing');
      expect(desc.slice(3).map((e) => e.id)).toContain('sched-invalid');

      // Combined with search filter ("campus")
      const searchedAsc = sortEpisodes(
        scheduledMock.filter((e) => e.title.toLowerCase().includes('campus')),
        'scheduled_asc',
      );
      expect(searchedAsc.map((e) => e.id)).toEqual(['sched-early', 'sched-mid', 'sched-late']);
    });

    it('sorts episodes by Duration', () => {
      const longest = sortEpisodes(mockEpisodes, 'duration_desc');
      expect(longest[0].title).toBe('Afternoon Beats'); // 300s
      expect(longest[1].title).toBe('Morning Drive'); // 120s

      const shortest = sortEpisodes(mockEpisodes, 'duration_asc');
      expect(shortest[0].title).toBe('Morning Drive');
      expect(shortest[1].title).toBe('Afternoon Beats');
    });

    it('sorts episodes by File Size', () => {
      const largest = sortEpisodes(mockEpisodes, 'filesize_desc');
      expect(largest[0].title).toBe('Afternoon Beats'); // 10240 bytes

      const smallest = sortEpisodes(mockEpisodes, 'filesize_asc');
      expect(smallest[0].title).toBe('Morning Drive'); // 4096 bytes
    });

    it('sorts episodes by Episode ID', () => {
      const azId = sortEpisodes(mockEpisodes, 'id_asc');
      expect(azId[0].episode_id).toBe('VITCR-EP-0001');
      expect(azId[1].episode_id).toBe('VITCR-EP-0002');
    });

    it('sorts episodes by Host Name and Program Name', () => {
      const hostAz = sortEpisodes(mockEpisodes, 'host_asc');
      expect(hostAz[0].host_name).toBe('Alex RJ');
      expect(hostAz[1].host_name).toBe('Zoe RJ');

      const progAz = sortEpisodes(mockEpisodes, 'program_asc');
      expect(progAz[0].program?.name).toBe('Alpha Talk');
      expect(progAz[1].program?.name).toBe('Beta Music');
    });
  });

  describe('3. Audio Library Sorting Utility (sortAudioLibrary)', () => {
    const mockAudioItems: AudioLibraryItem[] = [
      {
        file: {
          id: 'f1',
          file_name: 'zebra_anthem.mp3',
          storage_path: 'raw/zebra.mp3',
          file_size: 9000,
          duration_seconds: 400,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-01T10:00:00Z',
          updated_at: '2026-01-01T10:00:00Z',
          deleted_at: null,
          episode_id: 'ep-1',
          storage_provider: 'r2',
        },
        episode: {
          id: 'ep-1',
          episode_id: 'VITCR-EP-0010',
          title: 'Wildlife Special',
          program_id: 'p1',
          duration_seconds: 400,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          status: 'APPROVED',
          title_slug: null,
          program: { id: 'p1', name: 'Nature Watch', category: 'Talk', description: null, host_name: null, artwork_url: null, default_duration_minutes: 30, requires_audio: true, active: true, created_by: null, created_at: '', updated_at: '' },
        } as any,
        category: 'raw',
        isOldTake: false,
      },
      {
        file: {
          id: 'f2',
          file_name: 'acoustic_intro.mp3',
          storage_path: 'final/acoustic.mp3',
          file_size: 3000,
          duration_seconds: 150,
          mime_type: 'audio/mpeg',
          uploaded_by: 'u1',
          created_at: '2026-01-05T10:00:00Z',
          updated_at: '2026-01-05T10:00:00Z',
          deleted_at: null,
          episode_id: 'ep-2',
          storage_provider: 'r2',
        },
        episode: {
          id: 'ep-2',
          episode_id: 'VITCR-EP-0005',
          title: 'Campus Melodies',
          program_id: 'p2',
          duration_seconds: 150,
          created_at: '2026-01-05T00:00:00Z',
          updated_at: '2026-01-05T00:00:00Z',
          status: 'APPROVED',
          title_slug: null,
          program: { id: 'p2', name: 'Campus Life', category: 'Music', description: null, host_name: null, artwork_url: null, default_duration_minutes: 30, requires_audio: true, active: true, created_by: null, created_at: '', updated_at: '' },
        } as any,
        category: 'final',
        isOldTake: false,
      },
    ];

    it('sorts audio files by File Name (A–Z and Z–A)', () => {
      const az = sortAudioLibrary(mockAudioItems, 'name_asc');
      expect(az[0].file.file_name).toBe('acoustic_intro.mp3');
      expect(az[1].file.file_name).toBe('zebra_anthem.mp3');

      const za = sortAudioLibrary(mockAudioItems, 'name_desc');
      expect(za[0].file.file_name).toBe('zebra_anthem.mp3');
      expect(za[1].file.file_name).toBe('acoustic_intro.mp3');
    });

    it('sorts audio files by Date, Duration, and File Size', () => {
      const newest = sortAudioLibrary(mockAudioItems, 'date_desc');
      expect(newest[0].file.file_name).toBe('acoustic_intro.mp3'); // Jan 5

      const longest = sortAudioLibrary(mockAudioItems, 'duration_desc');
      expect(longest[0].file.duration_seconds).toBe(400);

      const largest = sortAudioLibrary(mockAudioItems, 'filesize_desc');
      expect(largest[0].file.file_size).toBe(9000);
    });

    it('sorts audio files by Episode Title, Program Name, and Episode ID', () => {
      const epAz = sortAudioLibrary(mockAudioItems, 'episode_asc');
      expect(epAz[0].episode?.title).toBe('Campus Melodies');

      const progAz = sortAudioLibrary(mockAudioItems, 'program_asc');
      expect(progAz[0].episode?.program?.name).toBe('Campus Life');

      const idAz = sortAudioLibrary(mockAudioItems, 'id_asc');
      expect(idAz[0].episode?.episode_id).toBe('VITCR-EP-0005');
    });
  });

  describe('4. Page Integrations', () => {
    it('integrates SortDropdown in EpisodesPage', () => {
      expect(episodesPageTsx).toContain('import { SortDropdown } from \'@/components/SortDropdown\';');
      expect(episodesPageTsx).toContain('EPISODE_SORT_OPTIONS');
      expect(episodesPageTsx).toContain('sortEpisodes');
      expect(episodesPageTsx).toContain('episodes-sort-select');
    });

    it('integrates SortDropdown in QcPage for reviewers and non-reviewers with Scheduled sorting & persistence', () => {
      expect(qcPageTsx).toContain('import { SortDropdown } from \'@/components/SortDropdown\';');
      expect(qcPageTsx).toContain('EPISODE_SORT_OPTIONS');
      expect(qcPageTsx).toContain('sortEpisodes');
      expect(qcPageTsx).toContain('qc-reviewer-sort');
      expect(qcPageTsx).toContain('qc-nonreviewer-sort');
      expect(qcPageTsx).toContain('vitcr_qc_sort_by');
      expect(EPISODE_SORT_OPTIONS).toContainEqual({ value: 'scheduled_asc', label: 'Scheduled Ascending' });
      expect(EPISODE_SORT_OPTIONS).toContainEqual({ value: 'scheduled_desc', label: 'Scheduled Descending' });
    });

    it('integrates SortDropdown in AudioLibraryPage', () => {
      expect(audioLibraryPageTsx).toContain('import { SortDropdown } from \'@/components/SortDropdown\';');
      expect(audioLibraryPageTsx).toContain('AUDIO_LIBRARY_SORT_OPTIONS');
      expect(audioLibraryPageTsx).toContain('sortAudioLibrary');
      expect(audioLibraryPageTsx).toContain('audio-library-sort-select');
    });
  });
});
