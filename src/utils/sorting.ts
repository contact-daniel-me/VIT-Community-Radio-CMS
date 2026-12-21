import type { EpisodeWithRelations } from '@/services/episodeService';
import type { AudioFileRow } from '@/types/database';

export interface AudioLibraryItem {
  file: AudioFileRow;
  episode: EpisodeWithRelations | null;
  category: 'raw' | 'final';
  isOldTake: boolean;
}

export interface SortOption {
  value: string;
  label: string;
}

export const EPISODE_SORT_OPTIONS: SortOption[] = [
  { value: 'date_desc', label: 'Date (Newest first)' },
  { value: 'date_asc', label: 'Date (Oldest first)' },
  { value: 'scheduled_asc', label: 'Scheduled Ascending' },
  { value: 'scheduled_desc', label: 'Scheduled Descending' },
  { value: 'name_asc', label: 'Name (A–Z)' },
  { value: 'name_desc', label: 'Name (Z–A)' },
  { value: 'duration_desc', label: 'Duration (Longest first)' },
  { value: 'duration_asc', label: 'Duration (Shortest first)' },
  { value: 'filesize_desc', label: 'File Size (Largest first)' },
  { value: 'filesize_asc', label: 'File Size (Smallest first)' },
  { value: 'id_asc', label: 'Episode ID (A–Z)' },
  { value: 'id_desc', label: 'Episode ID (Z–A)' },
  { value: 'program_asc', label: 'Program Name (A–Z)' },
  { value: 'program_desc', label: 'Program Name (Z–A)' },
  { value: 'host_asc', label: 'Host Name (A–Z)' },
  { value: 'host_desc', label: 'Host Name (Z–A)' },
];

export const AUDIO_LIBRARY_SORT_OPTIONS: SortOption[] = [
  { value: 'date_desc', label: 'Date (Newest first)' },
  { value: 'date_asc', label: 'Date (Oldest first)' },
  { value: 'name_asc', label: 'File Name (A–Z)' },
  { value: 'name_desc', label: 'File Name (Z–A)' },
  { value: 'duration_desc', label: 'Duration (Longest first)' },
  { value: 'duration_asc', label: 'Duration (Shortest first)' },
  { value: 'filesize_desc', label: 'File Size (Largest first)' },
  { value: 'filesize_asc', label: 'File Size (Smallest first)' },
  { value: 'episode_asc', label: 'Episode Title (A–Z)' },
  { value: 'episode_desc', label: 'Episode Title (Z–A)' },
  { value: 'program_asc', label: 'Program Name (A–Z)' },
  { value: 'program_desc', label: 'Program Name (Z–A)' },
  { value: 'id_asc', label: 'Episode ID (A–Z)' },
  { value: 'id_desc', label: 'Episode ID (Z–A)' },
];

export interface EpisodeScheduleSortable extends EpisodeWithRelations {
  homepageScheduledAt?: string | null;
  publishedAt?: string | null;
  activeSchedule?: { start_time?: string | null; end_time?: string | null } | null;
}

/**
 * Extracts the canonical numeric epoch (ms) for an episode's scheduled broadcast
 * or release timestamp. Returns null when no valid scheduled date/time exists.
 */
export function getScheduledTimestampMs(ep: EpisodeScheduleSortable): number | null {
  const candidates = [
    ep.activeSchedule?.start_time,
    ep.homepageScheduledAt,
    ep.scheduled_at,
    ep.homepage_publish_at,
  ];
  const validEpochs: number[] = [];
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      validEpochs.push(ms);
    }
  }
  if (validEpochs.length === 0) return null;
  validEpochs.sort((a, b) => a - b);
  return validEpochs[0];
}

/**
 * Sorts an array of episodes by the selected criteria.
 * Creates a new array without mutating the source.
 */
export function sortEpisodes<T extends EpisodeScheduleSortable>(
  episodes: T[],
  sortBy: string = 'date_desc',
): T[] {
  const list = [...episodes];

  return list.sort((a, b) => {
    switch (sortBy) {
      case 'date_asc': {
        const timeA = new Date(a.updated_at || a.created_at || 0).getTime();
        const timeB = new Date(b.updated_at || b.created_at || 0).getTime();
        return timeA - timeB;
      }
      case 'date_desc': {
        const timeA = new Date(a.updated_at || a.created_at || 0).getTime();
        const timeB = new Date(b.updated_at || b.created_at || 0).getTime();
        return timeB - timeA;
      }
      case 'scheduled_asc':
      case 'scheduled_desc': {
        const schedA = getScheduledTimestampMs(a);
        const schedB = getScheduledTimestampMs(b);
        if (schedA !== null && schedB !== null) {
          if (schedA !== schedB) {
            return sortBy === 'scheduled_asc' ? schedA - schedB : schedB - schedA;
          }
        } else if (schedA !== null) {
          return -1;
        } else if (schedB !== null) {
          return 1;
        }
        const fallbackA = Date.parse(a.reviewed_at || a.updated_at || a.created_at || '') || 0;
        const fallbackB = Date.parse(b.reviewed_at || b.updated_at || b.created_at || '') || 0;
        if (fallbackB !== fallbackA) return fallbackB - fallbackA;
        return (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base', numeric: true });
      }
      case 'name_asc': {
        const titleA = a.title || '';
        const titleB = b.title || '';
        return titleA.localeCompare(titleB, undefined, { sensitivity: 'base', numeric: true });
      }
      case 'name_desc': {
        const titleA = a.title || '';
        const titleB = b.title || '';
        return titleB.localeCompare(titleA, undefined, { sensitivity: 'base', numeric: true });
      }
      case 'duration_desc': {
        const durA = a.final_audio_file?.duration_seconds ?? a.audio_file?.duration_seconds ?? a.duration_seconds ?? 0;
        const durB = b.final_audio_file?.duration_seconds ?? b.audio_file?.duration_seconds ?? b.duration_seconds ?? 0;
        return durB - durA;
      }
      case 'duration_asc': {
        const durA = a.final_audio_file?.duration_seconds ?? a.audio_file?.duration_seconds ?? a.duration_seconds ?? 0;
        const durB = b.final_audio_file?.duration_seconds ?? b.audio_file?.duration_seconds ?? b.duration_seconds ?? 0;
        return durA - durB;
      }
      case 'filesize_desc': {
        const sizeA = a.final_audio_file?.file_size ?? a.audio_file?.file_size ?? 0;
        const sizeB = b.final_audio_file?.file_size ?? b.audio_file?.file_size ?? 0;
        return sizeB - sizeA;
      }
      case 'filesize_asc': {
        const sizeA = a.final_audio_file?.file_size ?? a.audio_file?.file_size ?? 0;
        const sizeB = b.final_audio_file?.file_size ?? b.audio_file?.file_size ?? 0;
        return sizeA - sizeB;
      }
      case 'id_asc': {
        const idA = a.episode_id || '';
        const idB = b.episode_id || '';
        return idA.localeCompare(idB, undefined, { numeric: true });
      }
      case 'id_desc': {
        const idA = a.episode_id || '';
        const idB = b.episode_id || '';
        return idB.localeCompare(idA, undefined, { numeric: true });
      }
      case 'program_asc': {
        const progA = a.program?.name || '';
        const progB = b.program?.name || '';
        return progA.localeCompare(progB, undefined, { sensitivity: 'base' });
      }
      case 'program_desc': {
        const progA = a.program?.name || '';
        const progB = b.program?.name || '';
        return progB.localeCompare(progA, undefined, { sensitivity: 'base' });
      }
      case 'host_asc': {
        const hostA = a.host_name ?? a.assignee?.full_name ?? '';
        const hostB = b.host_name ?? b.assignee?.full_name ?? '';
        return hostA.localeCompare(hostB, undefined, { sensitivity: 'base' });
      }
      case 'host_desc': {
        const hostA = a.host_name ?? a.assignee?.full_name ?? '';
        const hostB = b.host_name ?? b.assignee?.full_name ?? '';
        return hostB.localeCompare(hostA, undefined, { sensitivity: 'base' });
      }
      default:
        return 0;
    }
  });
}

/**
 * Sorts an array of AudioLibraryItems by the selected criteria.
 * Creates a new array without mutating the source.
 */
export function sortAudioLibrary(
  items: AudioLibraryItem[],
  sortBy: string = 'date_desc',
): AudioLibraryItem[] {
  const list = [...items];

  return list.sort((a, b) => {
    switch (sortBy) {
      case 'date_asc': {
        const timeA = new Date(a.file.created_at || 0).getTime();
        const timeB = new Date(b.file.created_at || 0).getTime();
        return timeA - timeB;
      }
      case 'date_desc': {
        const timeA = new Date(a.file.created_at || 0).getTime();
        const timeB = new Date(b.file.created_at || 0).getTime();
        return timeB - timeA;
      }
      case 'name_asc': {
        const nameA = a.file.file_name || '';
        const nameB = b.file.file_name || '';
        return nameA.localeCompare(nameB, undefined, { sensitivity: 'base', numeric: true });
      }
      case 'name_desc': {
        const nameA = a.file.file_name || '';
        const nameB = b.file.file_name || '';
        return nameB.localeCompare(nameA, undefined, { sensitivity: 'base', numeric: true });
      }
      case 'duration_desc': {
        const durA = a.file.duration_seconds ?? 0;
        const durB = b.file.duration_seconds ?? 0;
        return durB - durA;
      }
      case 'duration_asc': {
        const durA = a.file.duration_seconds ?? 0;
        const durB = b.file.duration_seconds ?? 0;
        return durA - durB;
      }
      case 'filesize_desc': {
        const sizeA = a.file.file_size ?? 0;
        const sizeB = b.file.file_size ?? 0;
        return sizeB - sizeA;
      }
      case 'filesize_asc': {
        const sizeA = a.file.file_size ?? 0;
        const sizeB = b.file.file_size ?? 0;
        return sizeA - sizeB;
      }
      case 'episode_asc': {
        const epA = a.episode?.title || '';
        const epB = b.episode?.title || '';
        return epA.localeCompare(epB, undefined, { sensitivity: 'base' });
      }
      case 'episode_desc': {
        const epA = a.episode?.title || '';
        const epB = b.episode?.title || '';
        return epB.localeCompare(epA, undefined, { sensitivity: 'base' });
      }
      case 'program_asc': {
        const progA = a.episode?.program?.name || '';
        const progB = b.episode?.program?.name || '';
        return progA.localeCompare(progB, undefined, { sensitivity: 'base' });
      }
      case 'program_desc': {
        const progA = a.episode?.program?.name || '';
        const progB = b.episode?.program?.name || '';
        return progB.localeCompare(progA, undefined, { sensitivity: 'base' });
      }
      case 'id_asc': {
        const idA = a.episode?.episode_id || '';
        const idB = b.episode?.episode_id || '';
        return idA.localeCompare(idB, undefined, { numeric: true });
      }
      case 'id_desc': {
        const idA = a.episode?.episode_id || '';
        const idB = b.episode?.episode_id || '';
        return idB.localeCompare(idA, undefined, { numeric: true });
      }
      default:
        return 0;
    }
  });
}
