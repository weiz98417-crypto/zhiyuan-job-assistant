export interface AppRow {
  id?: number; num: number; date: string; company: string; role: string;
  score: number; status: string; pdf_generated: number; report_path: string; notes: string;
  jd_id?: number | null; source_url?: string | null; metadata_json?: string; user_id?: string | null;
  created_at?: string; updated_at?: string;
}

export interface ApplicationEventRow {
  id?: number;
  user_id?: string;
  application_id: number;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  note: string;
  source: string;
  metadata_json: string;
  created_at?: string;
}

export interface ReportRow {
  id?: number; report_num: number; date: string; company: string; role: string;
  archetype: string; overall_score: number; legitimacy: string; blocks_json: string; keywords_json: string; source_hash?: string; created_at?: string;
}

export interface JDRow {
  id?: number; user_id?: string | null; company: string; role: string; source_type: string;
  source_url?: string; body: string; keywords_json: string; report_id?: number; created_at?: string;
}

export interface ProfileRow {
  id: number; data_json: string; goals_json: string; history_json: string; last_updated: string;
}

export interface SignalRow {
  id?: number;
  source: string;
  signal_type: string;
  content_json: string;
  session_id?: string;
  created_at: string;
}

export interface SignalQuery {
  signal_type?: string;
  source?: string;
  since?: string; // ISO date string
  limit?: number;
}

export interface ReferenceResumeRow {
  id: number;
  user_id?: string | null;
  name: string;
  source: string;
  sections_json: string;
  raw_text: string;
  tags: string;
  notes: string;
  role_category?: string;
  industry_tags?: string;
  seniority?: string;
  visibility?: string;
  status?: string;
  quality_score?: number;
  anonymized?: number | boolean;
  shared_text_redacted?: string;
  source_hash?: string;
  metadata_json?: string;
  approved_by?: string | null;
  approved_at?: string | null;
  updated_at?: string;
  created_at: string;
}

export interface ReferenceResumeSummary {
  id: number;
  user_id?: string | null;
  name: string;
  source: string;
  tags: string;
  notes: string;
  role_category?: string;
  visibility?: string;
  status?: string;
  quality_score?: number;
  anonymized?: number | boolean;
  created_at: string;
  updated_at?: string;
}

export interface ReferenceResumeInsertInput {
  name: string;
  source: string;
  sections_json: string;
  raw_text: string;
  tags?: string;
  notes?: string;
  role_category?: string;
  industry_tags?: string;
  seniority?: string;
  visibility?: string;
  status?: string;
  quality_score?: number;
  anonymized?: number | boolean;
  shared_text_redacted?: string;
  source_hash?: string;
  metadata_json?: string;
  approved_by?: string | null;
  approved_at?: string | null;
  created_at: string;
}

export interface PreferenceRow {
  id?: number;
  section_id: string;
  variant_type: string;
  action: string;
  operation?: string;
  original_text?: string;
  optimized_text?: string;
}

export interface NewsCacheRow {
  id?: number;
  source: string;
  source_name?: string;
  title: string;
  summary?: string;
  url?: string;
  published_at?: string;
  cached_at: string;
}
