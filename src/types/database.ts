/**
 * Database types.
 *
 * Hand-maintained to mirror supabase/migrations exactly, in the same shape that
 * `supabase gen types typescript` produces, so it can be swapped for generated
 * output later without touching the services.
 *
 * IMPORTANT: every Row/View type below must be a `type` alias, never an
 * `interface`. supabase-js requires each Row to satisfy `Record<string, unknown>`;
 * an interface has no implicit index signature and silently fails that check,
 * which makes the WHOLE Database type stop matching GenericSchema. The symptom
 * is not an error here -- it is every `.insert()` and `.update()` in the service
 * layer collapsing to `never`, with the errors reported in those files instead.
 *
 * The `Relationships` entries are what let PostgREST embedded selects
 * (`program:programs!episodes_program_id_fkey (...)`) type-check.
 */

export type UserRole = 'ADMIN' | 'PRODUCER' | 'RJ' | 'QC' | 'EDITOR' | 'SECTION_HEAD';

export type EpisodeStatus =
  | 'DRAFT'
  | 'PENDING_QC'
  | 'APPROVED'
  | 'REJECTED'
  | 'ARCHIVED';

export type PublishLifecycleStatus =
  | 'DRAFT'
  | 'SCHEDULED'
  | 'PUBLISHED'
  | 'EXPIRED'
  | 'FAILED'
  | 'ARCHIVED';

/** Display / UI lifecycle bucket separating unapproved/saved drafts from QC-approved unscheduled items. */
export type ContentLifecycleBucket = PublishLifecycleStatus | 'NOT_SCHEDULED';

export type SyncContentLifecycleResult = {
  promoted_episodes: number;
  expired_episodes: number;
  failed_episodes: number;
  promoted_announcements: number;
  expired_announcements: number;
  failed_announcements: number;
  synced_schedules: number;
  synced_at: string;
};

export type AnnouncementStatus =
  | 'DRAFT'
  | 'PUBLISHED'
  | 'SCHEDULED'
  | 'EXPIRED'
  | 'FAILED'
  | 'ARCHIVED';

export type QcDecision = 'APPROVED' | 'REJECTED';

export type ScheduleStatus = 'SCHEDULED' | 'ON_AIR' | 'COMPLETED' | 'CANCELLED';

export type BroadcastStatus = 'OFFLINE' | 'ON_AIR';

export type EntityType =
  | 'PROGRAM'
  | 'EPISODE'
  | 'AUDIO_FILE'
  | 'SCHEDULE'
  | 'BROADCAST'
  | 'PROFILE';

export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type BookingStatus = 'CONFIRMED' | 'CANCELLED' | 'COMPLETED' | 'NO_SHOW';
export type BookingRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export type StudioBookingRequestRow = {
  id: string;
  user_id: string;
  program_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  language: ShowLanguage;
  script_status: ScriptApproval;
  script_approver: string | null;
  self_edit: boolean;
  editor_id: string | null;
  notes: string | null;
  submitted_script?: string | null;
  studio_name?: string | null;
  status: BookingRequestStatus;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};
export type BookingOrigin = 'RJ' | 'ADMIN_OVERRIDE';
export type ShowLanguage = 'TAMIL' | 'ENGLISH' | 'HINDI' | 'TELUGU' | 'MALAYALAM';
export type ScriptApproval = 'YES' | 'NO' | 'PENDING';

export type StudioBookingRow = {
  id: string;
  /** Allocated by the database (VCR-2026-000123). Never generated client-side. */
  reference: string;
  rj_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  program_id: string;
  language: ShowLanguage;
  script_status: ScriptApproval;
  script_approver: string | null;
  self_edit: boolean;
  editor_id: string | null;
  status: BookingStatus;
  origin: BookingOrigin;
  override_reason: string | null;
  notes: string | null;
  submitted_script?: string | null;
  episode_id: string | null;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
};

export type StudioHolidayRow = {
  id: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  slots?: string[] | null;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
};

export type FeedbackType = 'IDENTIFIED' | 'ANONYMOUS';

export type FeedbackCategory =
  | 'IDEA'
  | 'BUG'
  | 'STUDIO'
  | 'BOOKING'
  | 'TECHNICAL'
  | 'APPRECIATION'
  | 'OTHER';

export type FeedbackStatus = 'NEW' | 'IN_REVIEW' | 'RESOLVED' | 'ARCHIVED';

export type FeedbackSubmissionRow = {
  id: string;
  reference: string;
  feedback_type: FeedbackType;
  user_id: string | null;
  category: FeedbackCategory;
  subject: string;
  message: string;
  rating: number | null;
  status: FeedbackStatus;
  admin_response: string | null;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
};

export type FeedbackAdminNoteRow = {
  id: string;
  feedback_id: string;
  author_id: string;
  note: string;
  created_at: string;
};

export type FeedbackWithUser = FeedbackSubmissionRow & {
  submitter?: Pick<ProfileRow, 'id' | 'full_name' | 'email' | 'role'> | null;
};

export type SlotKind =
  | 'ANNOUNCEMENT'
  | 'SEGMENT'
  | 'ROTATING_BLOCK'
  | 'REBROADCAST'
  | 'FEATURE';

/** A row of the Fixed Point Chart (migration 09). Times are station-local. */
export type StationSlotRow = {
  id: string;
  title: string;
  kind: SlotKind;
  start_time: string;
  end_time: string;
  days: number[];
  program_id: string | null;
  notes: string | null;
  effective_from: string;
  active: boolean;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
}

export type PublicChartRow = {
  id: string;
  title: string;
  kind: SlotKind;
  start_time: string;
  end_time: string;
  days: number[];
  notes: string | null;
  effective_from: string;
  program_name: string | null;
  program_category: string | null;
}

/** Occupancy only. The public view carries nothing else -- see migration 11. */
export type PublicStudioSlotRow = {
  booking_date: string;
  start_time: string;
  end_time: string;
}

/** Per-studio occupancy view added for multi-studio independent booking availability. */
export type PublicStudioOccupancyRow = {
  booking_date: string;
  start_time: string;
  end_time: string;
  studio_name: string;
}

export type ProfileRow = {
  id: string;
  full_name: string;
  email: string;
  role: UserRole;
  avatar_url: string | null;
  active: boolean;
  /** When an admin first activated the account. NULL = still awaiting approval. */
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ProgramRow = {
  id: string;
  name: string;
  description: string | null;
  host_name: string | null;
  category: string;
  artwork_url: string | null;
  default_duration_minutes: number;
  requires_audio: boolean;
  active: boolean;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
}

export type EpisodeRow = {
  id: string;
  episode_id: string;
  program_id: string;
  title: string;
  description: string | null;
  episode_number: number | null;
  host_name: string | null;
  assigned_rj: string | null;
  audio_file_id: string | null;
  final_audio_file_id: string | null;
  duration_seconds: number | null;
  status: EpisodeStatus;
  submitted_at: string | null;
  reviewed_at: string | null;
  raw_file_delete_at: string | null;
  archived_at: string | null;
  show_on_homepage?: boolean;
  homepage_publish_at?: string | null;
  homepage_expires_at?: string | null;
  publish_status?: PublishLifecycleStatus;
  scheduled_at?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
  publish_error?: string | null;
  publish_attempts?: number;
  last_publish_attempt_at?: string | null;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
}

export type AudioFileRow = {
  id: string;
  episode_id: string;
  file_name: string;
  storage_path: string;
  storage_provider?: 'supabase' | 'r2';
  storage_checksum?: string | null;
  storage_migrated_at?: string | null;
  mime_type: string;
  file_size: number;
  duration_seconds: number | null;
  uploaded_by: string | null;
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type HomepageFeaturedAudioRow = {
  id: string;
  episode_id: string;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type QcReviewRow = {
  id: string;
  episode_id: string;
  reviewer_id: string | null;
  decision: QcDecision;
  comment: string | null;
  created_at: string;
}

export type ScheduleRow = {
  id: string;
  program_id: string;
  episode_id: string | null;
  start_time: string;
  end_time: string;
  status: ScheduleStatus;
  notes: string | null;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  updated_at: string;
}

export type AnnouncementRow = {
  id: string;
  title: string;
  message: string;
  status: AnnouncementStatus;
  published_at: string | null;
  scheduled_at: string | null;
  expires_at: string | null;
  publish_error?: string | null;
  publish_attempts?: number;
  last_publish_attempt_at?: string | null;
  created_at: string;
  updated_at: string;
  created_by: string;
}

export type BroadcastStateRow = {
  id: boolean;
  status: BroadcastStatus;
  current_schedule_id: string | null;
  started_at: string | null;
  updated_by: string | null;
  updated_at: string;
}

export type ActivityLogRow = {
  id: string;
  user_id: string | null;
  action: string;
  entity_type: EntityType;
  entity_id: string | null;
  metadata: Record<string, Json>;
  created_at: string;
}

export type ScheduleDetailsRow = {
  id: string;
  program_id: string;
  episode_id: string | null;
  start_time: string;
  end_time: string;
  status: ScheduleStatus;
  notes: string | null;
  created_by: string | null;
  studio_name?: string | null;
  created_at: string;
  program_name: string;
  program_category: string;
  episode_title: string | null;
  episode_number: number | null;
  host_name: string | null;
  audio_storage_path: string | null;
  audio_duration_seconds: number | null;
}

export type CurrentBroadcastRow = {
  broadcast_status: BroadcastStatus;
  started_at: string | null;
  schedule_id: string | null;
  program_id: string | null;
  episode_id: string | null;
  program_name: string | null;
  episode_title: string | null;
  host_name: string | null;
  start_time: string | null;
  end_time: string | null;
  schedule_status: ScheduleStatus | null;
  audio_storage_path: string | null;
}

export type BadgeRarity = 'COMMON' | 'UNCOMMON' | 'RARE' | 'EPIC' | 'LEGENDARY';

export type UserBadgeRow = {
  user_id: string;
  badge_key: string;
  earned_at: string;
}

export type GamificationBadgeRow = {
  id: string;
  badge_key: string;
  name: string;
  description: string;
  requirement: string;
  icon: string;
  rarity: BadgeRarity;
  xp: number;
  threshold: number;
  metric: string;
  almost_threshold: number | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export type GamificationLevelRow = {
  id: string;
  level: number;
  title: string;
  min_xp: number;
  created_at: string;
  updated_at: string;
}

export type GamificationXpRuleRow = {
  id: string;
  action: string;
  description: string;
  xp_reward: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export type UserGamificationAdjustmentRow = {
  id: string;
  user_id: string;
  admin_id: string;
  xp_adjustment: number;
  reason: string | null;
  created_at: string;
}

/** Curated, anonymous-readable projection for the public homepage. */
export type PublicNowPlayingRow = {
  broadcast_status: BroadcastStatus;
  started_at: string | null;
  program_name: string | null;
  episode_title: string | null;
  host_name: string | null;
  start_time: string | null;
  end_time: string | null;
};

export type PublicTopAudioRow = {
  display_order: number;
  episode_id: string;
  title: string;
  description: string | null;
  host_name: string | null;
  duration_seconds: number | null;
  program_name: string;
  program_category: string;
  storage_path: string;
  file_name: string;
  audio_duration_seconds: number | null;
  created_at: string;
};

export type PublicApprovedEpisodeRow = {
  episode_id: string;
  title: string;
  description: string | null;
  host_name: string | null;
  duration_seconds: number | null;
  program_id?: string;
  program_name: string;
  program_category: string;
  storage_path: string;
  storage_provider?: 'supabase' | 'r2';
  file_name: string;
  audio_duration_seconds: number | null;
  created_at: string;
  show_on_homepage?: boolean;
  homepage_publish_at?: string | null;
  homepage_expires_at?: string | null;
  publish_status?: PublishLifecycleStatus;
  scheduled_at?: string | null;
  published_at?: string | null;
  expires_at?: string | null;
};

/** Projection for publicly shared scheduled episodes. */
export type SharedScheduledEpisode = {
  is_eligible: boolean;
  error?: string;
  episode_id: string;
  title: string;
  description: string | null;
  host_name: string | null;
  program_id: string;
  program_name: string;
  program_category: string;
  artwork_url: string | null;
  duration_seconds: number | null;
  scheduled_at: string | null;
  storage_path: string;
  storage_provider?: 'supabase' | 'r2';
  file_name: string;
};

/** A cached podcast episode from the Spotify/Anchor RSS feed. */
export type PodcastEpisodeRow = {
  id: string;
  rss_guid: string;
  title: string;
  description: string | null;
  audio_url: string;
  spotify_url: string | null;
  artwork_url: string | null;
  duration: string | null;
  pub_date: string | null;
  episode_number: number | null;
  last_synced_at: string;
  created_at: string;
  updated_at: string;
};

export type PublicScheduleRow = {
  id: string;
  program_name: string;
  episode_title: string | null;
  host_name: string | null;
  start_time: string;
  end_time: string;
  status: ScheduleStatus;
};

export type PublicProgramRow = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  host_name: string | null;
  artwork_url: string | null;
  aired_episode_count: number;
  last_aired_at: string | null;
};

export type PublicEpisodeRow = {
  id: string;
  title: string;
  description: string | null;
  episode_number: number | null;
  host_name: string | null;
  program_id: string;
  program_name: string;
  program_category: string;
  duration_seconds: number | null;
  aired_at: string;
};

export type DeviceCategory = 'Desktop' | 'Mobile' | 'Tablet';

export type VisitorSessionRow = {
  id: string;
  anonymous_session_id: string;
  user_id: string | null;
  started_at: string;
  last_seen_at: string;
  ended_at: string | null;
  current_path: string;
  current_activity: string;
  device_category: DeviceCategory;
  traffic_source: string;
  is_active: boolean;
  is_listening: boolean;
  metadata: Record<string, unknown>;
};

export type UserActivityLogRow = {
  id: string;
  user_id: string | null;
  anonymous_session_id: string | null;
  event_name: string;
  page_path: string;
  activity_description: string;
  event_metadata: Record<string, unknown>;
  created_at: string;
};

export type ListeningStatus = 'active' | 'paused' | 'completed' | 'stopped' | 'error' | 'expired';

export type AudioListeningSessionRow = {
  id: string;
  user_id: string | null;
  anonymous_session_id: string;
  audio_source_id: string;
  source_type: 'live' | 'episode' | 'podcast';
  started_at: string;
  last_heartbeat_at: string;
  ended_at: string | null;
  total_listening_seconds: number;
  listening_status: ListeningStatus;
  device_category: string;
};

export type AnalyticsEventRow = {
  id: string;
  session_id: string;
  user_id: string | null;
  event_name: string;
  event_timestamp: string;
  event_metadata: Record<string, unknown>;
  idempotency_key: string | null;
};

/** Columns the database fills in itself are optional on insert. */
type Insertable<Row, Required extends keyof Row> = Pick<Row, Required> &
  Partial<Omit<Row, Required>>;

/** Tables with no client write policy still need object types here. */
type NoWrites = Record<string, never>;

export type Database = {
  public: {
    Tables: {
      visitor_sessions: {
        Row: VisitorSessionRow;
        Insert: Insertable<VisitorSessionRow, 'anonymous_session_id'>;
        Update: Partial<VisitorSessionRow>;
        Relationships: [
          {
            foreignKeyName: 'visitor_sessions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      user_activity_logs: {
        Row: UserActivityLogRow;
        Insert: Insertable<UserActivityLogRow, 'event_name'>;
        Update: Partial<UserActivityLogRow>;
        Relationships: [
          {
            foreignKeyName: 'user_activity_logs_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      audio_listening_sessions: {
        Row: AudioListeningSessionRow;
        Insert: Insertable<AudioListeningSessionRow, 'anonymous_session_id' | 'audio_source_id'>;
        Update: Partial<AudioListeningSessionRow>;
        Relationships: [
          {
            foreignKeyName: 'audio_listening_sessions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      analytics_events: {
        Row: AnalyticsEventRow;
        Insert: Insertable<AnalyticsEventRow, 'session_id' | 'event_name'>;
        Update: Partial<AnalyticsEventRow>;
        Relationships: [
          {
            foreignKeyName: 'analytics_events_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      profiles: {
        Row: ProfileRow;
        Insert: Insertable<ProfileRow, 'id' | 'full_name' | 'email'>;
        Update: Partial<ProfileRow>;
        Relationships: [];
      };
      announcements: {
        Row: AnnouncementRow;
        Insert: Insertable<AnnouncementRow, 'title' | 'message' | 'status' | 'created_by'>;
        Update: Partial<AnnouncementRow>;
        Relationships: [
          {
            foreignKeyName: 'announcements_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          }
        ];
      };
      programs: {
        Row: ProgramRow;
        Insert: Insertable<ProgramRow, 'name'>;
        Update: Partial<ProgramRow>;
        Relationships: [
          {
            foreignKeyName: 'programs_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      episodes: {
        Row: EpisodeRow;
        Insert: Insertable<EpisodeRow, 'program_id' | 'title'>;
        Update: Partial<EpisodeRow>;
        Relationships: [
          {
            foreignKeyName: 'episodes_program_id_fkey';
            columns: ['program_id'];
            isOneToOne: false;
            referencedRelation: 'programs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'episodes_audio_file_id_fkey';
            columns: ['audio_file_id'];
            isOneToOne: false;
            referencedRelation: 'audio_files';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'episodes_final_audio_file_id_fkey';
            columns: ['final_audio_file_id'];
            isOneToOne: false;
            referencedRelation: 'audio_files';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'episodes_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'episodes_assigned_rj_fkey';
            columns: ['assigned_rj'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      audio_files: {
        Row: AudioFileRow;
        Insert: Insertable<
          AudioFileRow,
          'episode_id' | 'file_name' | 'storage_path' | 'mime_type' | 'file_size'
        >;
        Update: Partial<AudioFileRow>;
        Relationships: [
          {
            foreignKeyName: 'audio_files_episode_id_fkey';
            columns: ['episode_id'];
            isOneToOne: false;
            referencedRelation: 'episodes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'audio_files_uploaded_by_fkey';
            columns: ['uploaded_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      qc_reviews: {
        Row: QcReviewRow;
        // Written only by approve_episode / reject_episode. No client policy.
        Insert: NoWrites;
        Update: NoWrites;
        Relationships: [
          {
            foreignKeyName: 'qc_reviews_episode_id_fkey';
            columns: ['episode_id'];
            isOneToOne: false;
            referencedRelation: 'episodes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'qc_reviews_reviewer_id_fkey';
            columns: ['reviewer_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      schedules: {
        Row: ScheduleRow;
        Insert: Insertable<ScheduleRow, 'program_id' | 'start_time' | 'end_time'>;
        Update: Partial<ScheduleRow>;
        Relationships: [
          {
            foreignKeyName: 'schedules_program_id_fkey';
            columns: ['program_id'];
            isOneToOne: false;
            referencedRelation: 'programs';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'schedules_episode_id_fkey';
            columns: ['episode_id'];
            isOneToOne: false;
            referencedRelation: 'episodes';
            referencedColumns: ['id'];
          },
        ];
      };
      broadcast_state: {
        Row: BroadcastStateRow;
        // Written only by start_broadcast / end_broadcast / sync_broadcast_state.
        Insert: NoWrites;
        Update: NoWrites;
        Relationships: [
          {
            foreignKeyName: 'broadcast_state_current_schedule_id_fkey';
            columns: ['current_schedule_id'];
            isOneToOne: false;
            referencedRelation: 'schedules';
            referencedColumns: ['id'];
          },
        ];
      };
      station_slots: {
        Row: StationSlotRow;
        Insert: Insertable<StationSlotRow, 'title' | 'start_time' | 'end_time'>;
        Update: Partial<StationSlotRow>;
        Relationships: [
          {
            foreignKeyName: 'station_slots_program_id_fkey';
            columns: ['program_id'];
            isOneToOne: false;
            referencedRelation: 'programs';
            referencedColumns: ['id'];
          },
        ];
      };
      studio_bookings: {
        Row: StudioBookingRow;
        Insert: Insertable<
          StudioBookingRow,
          'rj_id' | 'booking_date' | 'start_time' | 'end_time' | 'program_id' | 'language'
        >;
        Update: Partial<StudioBookingRow>;
        Relationships: [
          {
            foreignKeyName: 'studio_bookings_rj_id_fkey';
            columns: ['rj_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'studio_bookings_editor_id_fkey';
            columns: ['editor_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'studio_bookings_episode_id_fkey';
            columns: ['episode_id'];
            isOneToOne: false;
            referencedRelation: 'episodes';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'studio_bookings_program_id_fkey';
            columns: ['program_id'];
            isOneToOne: false;
            referencedRelation: 'programs';
            referencedColumns: ['id'];
          },
        ];
      };
      studio_booking_requests: {
        Row: StudioBookingRequestRow;
        Insert: Insertable<
          StudioBookingRequestRow,
          'user_id' | 'program_id' | 'booking_date' | 'start_time' | 'end_time' | 'language'
        >;
        Update: Partial<StudioBookingRequestRow>;
        Relationships: [
          {
            foreignKeyName: 'studio_booking_requests_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'studio_booking_requests_program_id_fkey';
            columns: ['program_id'];
            isOneToOne: false;
            referencedRelation: 'programs';
            referencedColumns: ['id'];
          },
        ];
      };
      studio_holidays: {
        Row: StudioHolidayRow;
        Insert: Insertable<StudioHolidayRow, 'start_date' | 'end_date'>;
        Update: Partial<StudioHolidayRow>;
        Relationships: [
          {
            foreignKeyName: 'studio_holidays_created_by_fkey';
            columns: ['created_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      activity_logs: {
        Row: ActivityLogRow;
        // Written only by app.log(). Append-only audit trail.
        Insert: NoWrites;
        Update: NoWrites;
        Relationships: [
          {
            foreignKeyName: 'activity_logs_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      homepage_featured_audio: {
        Row: HomepageFeaturedAudioRow;
        Insert: Insertable<HomepageFeaturedAudioRow, 'episode_id' | 'display_order'>;
        Update: Partial<HomepageFeaturedAudioRow>;
        Relationships: [
          {
            foreignKeyName: 'homepage_featured_audio_episode_id_fkey';
            columns: ['episode_id'];
            isOneToOne: true;
            referencedRelation: 'episodes';
            referencedColumns: ['id'];
          },
        ];
      };
      podcast_episodes: {
        Row: PodcastEpisodeRow;
        Insert: Insertable<PodcastEpisodeRow, 'rss_guid' | 'title' | 'audio_url'>;
        Update: Partial<PodcastEpisodeRow>;
        Relationships: [];
      };
      gamification_badges: {
        Row: GamificationBadgeRow;
        Insert: Insertable<GamificationBadgeRow, 'badge_key' | 'name' | 'description' | 'requirement' | 'icon' | 'rarity' | 'xp' | 'threshold' | 'metric'>;
        Update: Partial<GamificationBadgeRow>;
        Relationships: [];
      };
      gamification_levels: {
        Row: GamificationLevelRow;
        Insert: Insertable<GamificationLevelRow, 'level' | 'title' | 'min_xp'>;
        Update: Partial<GamificationLevelRow>;
        Relationships: [];
      };
      gamification_xp_rules: {
        Row: GamificationXpRuleRow;
        Insert: Insertable<GamificationXpRuleRow, 'action' | 'description' | 'xp_reward'>;
        Update: Partial<GamificationXpRuleRow>;
        Relationships: [];
      };
      user_badges: {
        Row: UserBadgeRow;
        Insert: Insertable<UserBadgeRow, 'user_id' | 'badge_key'>;
        Update: Partial<UserBadgeRow>;
        Relationships: [
          {
            foreignKeyName: 'user_badges_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      user_gamification_adjustments: {
        Row: UserGamificationAdjustmentRow;
        Insert: Insertable<UserGamificationAdjustmentRow, 'user_id' | 'admin_id' | 'xp_adjustment'>;
        Update: Partial<UserGamificationAdjustmentRow>;
        Relationships: [
          {
            foreignKeyName: 'user_gamification_adjustments_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_gamification_adjustments_admin_id_fkey';
            columns: ['admin_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      feedback_submissions: {
        Row: FeedbackSubmissionRow;
        Insert: Insertable<FeedbackSubmissionRow, 'feedback_type' | 'category' | 'subject' | 'message'>;
        Update: Partial<FeedbackSubmissionRow>;
        Relationships: [
          {
            foreignKeyName: 'feedback_submissions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'feedback_submissions_resolved_by_fkey';
            columns: ['resolved_by'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      feedback_admin_notes: {
        Row: FeedbackAdminNoteRow;
        Insert: Insertable<FeedbackAdminNoteRow, 'feedback_id' | 'author_id' | 'note'>;
        Update: Partial<FeedbackAdminNoteRow>;
        Relationships: [
          {
            foreignKeyName: 'feedback_admin_notes_feedback_id_fkey';
            columns: ['feedback_id'];
            isOneToOne: false;
            referencedRelation: 'feedback_submissions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'feedback_admin_notes_author_id_fkey';
            columns: ['author_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      v_schedule_details: { Row: ScheduleDetailsRow; Relationships: [] };
      v_current_broadcast: { Row: CurrentBroadcastRow; Relationships: [] };
      v_next_broadcast: { Row: ScheduleDetailsRow; Relationships: [] };
      v_public_now_playing: { Row: PublicNowPlayingRow; Relationships: [] };
      v_public_top_audio: { Row: PublicTopAudioRow; Relationships: [] };
      v_public_schedule_today: { Row: PublicScheduleRow; Relationships: [] };
      v_public_programs: { Row: PublicProgramRow; Relationships: [] };
      v_public_recent_episodes: { Row: PublicEpisodeRow; Relationships: [] };
      v_public_fixed_point_chart: { Row: PublicChartRow; Relationships: [] };
      v_public_studio_calendar: { Row: PublicStudioSlotRow; Relationships: [] };
      v_public_studio_occupancy: { Row: PublicStudioOccupancyRow; Relationships: [] };
      v_public_approved_episodes: { Row: PublicApprovedEpisodeRow; Relationships: [] };
      v_my_feedback: { Row: FeedbackSubmissionRow; Relationships: [] };
    };
    Functions: {
      submit_episode_for_qc: { Args: { p_episode_id: string }; Returns: EpisodeRow };
      approve_episode: {
        Args: { p_episode_id: string; p_comment?: string | null };
        Returns: EpisodeRow;
      };
      reject_episode: { Args: { p_episode_id: string; p_comment: string }; Returns: EpisodeRow };
      reopen_episode: { Args: { p_episode_id: string }; Returns: EpisodeRow };
      archive_episode: { Args: { p_episode_id: string }; Returns: EpisodeRow };
      activate_episode: { Args: { p_episode_id: string }; Returns: EpisodeRow };
      schedule_episode: {
        Args: {
          p_program_id: string;
          p_episode_id: string | null;
          p_start_time: string;
          p_end_time: string;
          p_notes?: string | null;
        };
        Returns: ScheduleRow;
      };
      cancel_schedule: {
        Args: { p_schedule_id: string; p_reason?: string | null };
        Returns: ScheduleRow;
      };
      delete_schedule: {
        Args: { p_schedule_id: string };
        Returns: void;
      };
      start_broadcast: { Args: { p_schedule_id: string }; Returns: BroadcastStateRow };
      end_broadcast: { Args: Record<PropertyKey, never>; Returns: BroadcastStateRow };
      sync_broadcast_state: { Args: Record<PropertyKey, never>; Returns: BroadcastStateRow };
      create_studio_booking: {
        Args: {
          p_rj_id: string;
          p_booking_date: string;
          p_start_time: string;
          p_end_time: string;
          p_program_id: string;
          p_language: ShowLanguage;
          p_script_status?: ScriptApproval;
          p_script_approver?: string | null;
          p_self_edit?: boolean;
          p_editor_id?: string | null;
          p_notes?: string | null;
          p_origin?: BookingOrigin;
          p_override_reason?: string | null;
          p_studio_name?: string;
          p_allow_conflict_override?: boolean;
          p_submitted_script?: string | null;
        };
        Returns: StudioBookingRow;
      };
      delete_user: {
        Args: { p_user_id: string };
        Returns: { id: string; email: string; full_name: string };
      };
      admin_set_user_password: {
        Args: { p_user_id: string; p_new_password: string };
        Returns: { id: string; email: string; full_name: string };
      };
      delete_episode: {
        Args: { p_episode_id: string };
        Returns: {
          id: string;
          title: string;
          audio: { id: string; storage_path: string }[];
        };
      };
      get_dashboard_metrics: {
        Args: Record<PropertyKey, never>;
        Returns: {
          pipeline: {
            booked: number;
            approved: number;
            audio_upload: number;
            final_upload: number;
            qc_done: number;
          };
          todays_slots: number;
          pending_qc: number;
        };
      };
      get_expiring_raw_audio: {
        Args: Record<PropertyKey, never>;
        Returns: { episode_id: string; title: string; days_remaining: number }[];
      };
      admin_attach_audio: {
        Args: {
          p_episode_id: string;
          p_audio_file_id: string;
          p_target_column: 'audio_file_id' | 'final_audio_file_id';
        };
        Returns: void;
      };
      schedule_episode_homepage: {
        Args: {
          p_episode_id: string;
          p_show_on_homepage: boolean;
          p_homepage_publish_at?: string | null;
          p_homepage_expires_at?: string | null;
          p_title?: string | null;
          p_description?: string | null;
        };
        Returns: EpisodeRow;
      };
      unschedule_episode_homepage: {
        Args: { p_episode_id: string };
        Returns: EpisodeRow;
      };
      fail_episode_publish: {
        Args: { p_episode_id: string; p_error: string };
        Returns: EpisodeRow;
      };
      retry_episode_publish: {
        Args: { p_episode_id: string; p_scheduled_at?: string | null };
        Returns: EpisodeRow;
      };
      unschedule_announcement: {
        Args: { p_announcement_id: string };
        Returns: AnnouncementRow;
      };
      fail_announcement_publish: {
        Args: { p_announcement_id: string; p_error: string };
        Returns: AnnouncementRow;
      };
      retry_announcement_publish: {
        Args: { p_announcement_id: string; p_scheduled_at?: string | null };
        Returns: AnnouncementRow;
      };
      sync_content_lifecycle: {
        Args: Record<PropertyKey, never>;
        Returns: SyncContentLifecycleResult;
      };
      sync_podcast_episodes: {
        Args: {
          p_episodes: Json;
        };
        Returns: {
          success: boolean;
          synced: number;
          total: number;
        };
      };
      cleanup_stale_analytics_sessions: {
        Args: Record<PropertyKey, never>;
        Returns: void;
      };
      record_heartbeat: {
        Args: {
          p_anonymous_session_id: string;
          p_current_path?: string;
          p_current_activity?: string;
          p_device_category?: string;
          p_is_listening?: boolean;
          p_traffic_source?: string;
          p_metadata?: Json;
        };
        Returns: string;
      };
      record_user_activity: {
        Args: {
          p_event_name: string;
          p_page_path?: string;
          p_activity_description?: string;
          p_anonymous_session_id?: string | null;
          p_metadata?: Json;
          p_idempotency_key?: string | null;
        };
        Returns: string;
      };
      audio_heartbeat: {
        Args: {
          p_session_id: string | null;
          p_anonymous_session_id: string;
          p_audio_source_id: string;
          p_source_type: string;
          p_seconds_increment: number;
          p_status: string;
          p_device_category?: string;
        };
        Returns: string;
      };
      get_analytics_overview: {
        Args: {
          p_start_date?: string;
          p_end_date?: string;
        };
        Returns: Json;
      };
      get_live_visitors: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      get_audio_analytics: {
        Args: {
          p_start_date?: string;
          p_end_date?: string;
        };
        Returns: Json;
      };
      get_booking_analytics: {
        Args: {
          p_start_date?: string;
          p_end_date?: string;
        };
        Returns: Json;
      };
      get_traffic_audience_analytics: {
        Args: {
          p_start_date?: string;
          p_end_date?: string;
        };
        Returns: Json;
      };
    };
    Enums: {
      user_role: UserRole;
      episode_status: EpisodeStatus;
      qc_decision: QcDecision;
      schedule_status: ScheduleStatus;
      broadcast_status: BroadcastStatus;
      booking_status: BookingStatus;
      booking_origin: BookingOrigin;
      show_language: ShowLanguage;
      script_approval: ScriptApproval;
    };
    CompositeTypes: Record<string, never>;
  };
}
