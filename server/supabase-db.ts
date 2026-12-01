import crypto from 'node:crypto';
import { getCleanDatabaseUrl } from '../src/db/index.ts';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from './supabase-admin.ts';
import type {
  Announcement,
  CandidateAdmissionDecision,
  CandidateProgressionRecord,
  CompetitionPhase,
  CompetitionPhaseId,
  ContactMessageRecord,
  ContactPayload,
  DepotResourceItem,
  DepotResourceKind,
  MediaAssetKey,
  NewsArticle,
  PhaseExternalFormConfig,
  PhaseTestDetails,
  PublicationStatus,
  RegistrationPayload,
  RegistrationRecord,
  SiteDisplayConfig,
  SubmissionKind,
  SubmissionStatus,
} from '../src/types/competition';

export interface SupabaseStoreSnapshot {
  phases: CompetitionPhase[];
  announcements: Announcement[];
  news: NewsArticle[];
  registrations: RegistrationRecord[];
  contacts: ContactMessageRecord[];
  candidateProgressions: Record<string, CandidateProgressionRecord>;
  settings: {
    googleAppsScriptUrl: string;
    googleFormActionUrl: string;
    officialEmail: string;
    siteDisplay: SiteDisplayConfig;
  };
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const DEFAULT_DEPOT_RESOURCES: DepotResourceItem[] = [
  {
    id: 'default-video-compressor',
    title: 'Réduire la taille de votre vidéo (max 100 Mo par vidéo · 50 Mo conseillés)',
    body: "Vos deux vidéos (Vidéo 1 et Vidéo 2) se déposent directement ici sur la plateforme (maximum 100 Mo par fichier ; sur l'hébergement gratuit, viser ≤ 50 Mo garantit un envoi sans erreur). Si votre enregistrement dépasse cette taille, compressez-le avec Proton Video Compressor (Android) tout en gardant une image nette et une voix claire.",
    kind: 'tool',
    actionLabel: 'Télécharger Proton Video Compressor (Play Store)',
    actionUrl:
      'https://play.google.com/store/apps/details?id=com.arthur.hritik.proton.video.compressor',
    pinned: true,
    active: true,
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:00:00.000Z',
  },
];

const VALID_DEPOT_RESOURCE_KINDS: DepotResourceKind[] = [
  'info',
  'tool',
  'warning',
  'video_help',
];

export function normalizeDepotResources(
  raw: unknown,
): DepotResourceItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return [];
  const nowIso = new Date().toISOString();
  const out: DepotResourceItem[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 140) : '';
    const body = typeof rec.body === 'string' ? rec.body.trim().slice(0, 1500) : '';
    if (!title || !body) continue;
    const kind: DepotResourceKind = VALID_DEPOT_RESOURCE_KINDS.includes(
      rec.kind as DepotResourceKind,
    )
      ? (rec.kind as DepotResourceKind)
      : 'info';
    const rawUrl =
      typeof rec.actionUrl === 'string' ? rec.actionUrl.trim().slice(0, 1000) : '';
    const safeUrl = isSafeHttpUrl(rawUrl) ? rawUrl : '';
    const rawLabel =
      typeof rec.actionLabel === 'string' ? rec.actionLabel.trim().slice(0, 80) : '';
    const actionLabel = safeUrl ? rawLabel || 'Ouvrir le lien' : undefined;
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 80)
        : crypto.randomUUID();
    out.push({
      id,
      title,
      body,
      kind,
      ...(actionLabel ? { actionLabel } : {}),
      ...(safeUrl ? { actionUrl: safeUrl } : {}),
      pinned: Boolean(rec.pinned),
      active: rec.active !== false,
      createdAt:
        typeof rec.createdAt === 'string' && rec.createdAt.trim()
          ? rec.createdAt
          : nowIso,
      updatedAt:
        typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? rec.updatedAt
          : nowIso,
    });
  }
  return out;
}

function normalizeExternalForms(
  raw: unknown,
): Record<string, PhaseExternalFormConfig> {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: Record<string, PhaseExternalFormConfig> = {};
  for (const phaseId of ['phase-1', 'phase-2']) {
    const entry = src[phaseId];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawUrl =
      typeof rec.googleFormUrl === 'string'
        ? rec.googleFormUrl.trim().slice(0, 1000)
        : '';
    const googleFormUrl = isSafeHttpUrl(rawUrl) ? rawUrl : '';
    const enabled = Boolean(rec.enabled) && Boolean(googleFormUrl);
    const instructions =
      typeof rec.instructions === 'string'
        ? rec.instructions.trim().slice(0, 500)
        : '';
    if (enabled || googleFormUrl || instructions) {
      out[phaseId] = {
        enabled,
        googleFormUrl,
        ...(instructions ? { instructions } : {}),
      };
    }
  }
  return out;
}

export function parseSiteDisplayValue(raw: unknown): SiteDisplayConfig {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      obj = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      obj = null;
    }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  }
  const mode = obj?.mode === 'phase_single_page' ? 'phase_single_page' : 'multi_page';
  const activePhaseId =
    typeof obj?.activePhaseId === 'string' && ['phase-1', 'phase-2', 'phase-3'].includes(obj.activePhaseId)
      ? obj.activePhaseId
      : 'phase-1';
  const customNotice =
    typeof obj?.customNotice === 'string' ? obj.customNotice.trim().slice(0, 400) : '';
  const externalForms = normalizeExternalForms(obj?.externalForms);
  const parsedResources = normalizeDepotResources(obj?.depotResources);
  const depotResources =
    parsedResources !== undefined ? parsedResources : DEFAULT_DEPOT_RESOURCES;
  return { mode, activePhaseId, customNotice, externalForms, depotResources };
}

const VALID_PHASE_IDS: CompetitionPhaseId[] = ['phase-1', 'phase-2', 'phase-3'];
const VALID_DECISIONS: CandidateAdmissionDecision[] = [
  'active',
  'admitted',
  'eliminated',
];

export function normalizeCandidateProgressionEntry(
  registrationId: string,
  raw: unknown,
): CandidateProgressionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const currentPhaseId: CompetitionPhaseId = VALID_PHASE_IDS.includes(
    rec.currentPhaseId as CompetitionPhaseId,
  )
    ? (rec.currentPhaseId as CompetitionPhaseId)
    : 'phase-1';
  const decision: CandidateAdmissionDecision = VALID_DECISIONS.includes(
    rec.decision as CandidateAdmissionDecision,
  )
    ? (rec.decision as CandidateAdmissionDecision)
    : 'active';
  const score =
    typeof rec.score === 'string' && rec.score.trim()
      ? rec.score.trim().slice(0, 40)
      : undefined;
  const recommendation =
    typeof rec.recommendation === 'string' && rec.recommendation.trim()
      ? rec.recommendation.trim().slice(0, 1500)
      : undefined;
  const decidedAt =
    typeof rec.decidedAt === 'string' && rec.decidedAt.trim()
      ? rec.decidedAt.trim()
      : undefined;
  const updatedAt =
    typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
      ? rec.updatedAt.trim()
      : new Date().toISOString();

  return {
    registrationId,
    currentPhaseId,
    decision,
    ...(score ? { score } : {}),
    ...(recommendation ? { recommendation } : {}),
    ...(decidedAt ? { decidedAt } : {}),
    updatedAt,
  };
}

export function normalizeCandidateProgressionsMap(
  raw: unknown,
): Record<string, CandidateProgressionRecord> {
  let obj: unknown = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, CandidateProgressionRecord> = {};
  for (const [regId, val] of Object.entries(obj as Record<string, unknown>)) {
    const cleanId = regId.trim();
    if (!cleanId) continue;
    const normalized = normalizeCandidateProgressionEntry(cleanId, val);
    if (normalized) {
      out[cleanId] = normalized;
    }
  }
  return out;
}

export interface DbPhaseRowLike {
  id: string;
  number: number;
  title: string;
  shortDescription: string;
  format: 'En ligne' | 'En présentiel';
  statusLabel: 'À venir' | 'Ouverte' | 'En cours' | 'Verrouillée' | 'Clôturée';
  isRevealed: boolean;
  submissionsOpen: boolean;
  submissionDeadline: Date | string | null;
  imageKey: MediaAssetKey;
  testDetails: PhaseTestDetails | null;
  sortOrder: number;
}

export interface DbRegistrationRowLike {
  id: string;
  referenceCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthDate: string;
  gender: 'Féminin' | 'Masculin' | 'Préfère ne pas préciser';
  institution: string;
  department: string;
  studyLevel: string;
  studentId: string;
  motivation: string;
  readingExperience: string;
  acceptRules: boolean;
  syncedToGoogleSheets: boolean;
  syncTarget: 'google_apps_script' | 'google_forms' | 'local_archive';
  createdAt: Date | string;
}

export interface DbSubmissionRowLike {
  id: string;
  registrationId: string;
  phaseId: string;
  kind: SubmissionKind;
  storagePath: string | null;
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  textContent: string | null;
  status: SubmissionStatus;
  organizerNote: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

let preferRestFlag = false;

function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME,
  );
}

export function shouldUseSupabaseRestFallback(): boolean {
  if (!isSupabaseAdminConfigured()) return false;
  if (preferRestFlag) return true;
  // Sur Vercel, l'hôte direct db.<ref>.supabase.co est IPv6 uniquement (ENOTFOUND sur AWS Lambda IPv4)
  const dbUrl = getCleanDatabaseUrl();
  if (!dbUrl) return true;
  if (isServerlessRuntime() && /@db\.[a-z0-9]+\.supabase\.(co|com)/i.test(dbUrl)) {
    return true;
  }
  return false;
}

export function markPreferSupabaseRest(): void {
  if (isSupabaseAdminConfigured()) {
    preferRestFlag = true;
  }
}

export function isNetworkOrDnsError(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 4) return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    originalError?: unknown;
    errors?: unknown[];
  };
  const code = String(e.code || '').toUpperCase();
  const msg = String(e.message || '').toLowerCase();
  if (
    [
      'ENOTFOUND',
      'EAI_AGAIN',
      'ENETUNREACH',
      'EHOSTUNREACH',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ECONNRESET',
    ].includes(code)
  ) {
    return true;
  }
  if (
    msg.includes('getaddrinfo') ||
    msg.includes('enotfound') ||
    msg.includes('enetunreach') ||
    msg.includes('ehostunreach') ||
    msg.includes('econnrefused') ||
    msg.includes('timeout')
  ) {
    return true;
  }
  if (e.cause && isNetworkOrDnsError(e.cause, depth + 1)) return true;
  if (e.originalError && isNetworkOrDnsError(e.originalError, depth + 1)) return true;
  if (Array.isArray(e.errors)) {
    return e.errors.some((nested) => isNetworkOrDnsError(nested, depth + 1));
  }
  return false;
}

export function isPgFallbackEligibleError(err: unknown, depth = 0): boolean {
  if (isNetworkOrDnsError(err, depth)) return true;
  if (!err || typeof err !== 'object' || depth > 4) return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    originalError?: unknown;
    errors?: unknown[];
  };
  const code = String(e.code || '').toUpperCase();
  const msg = String(e.message || '').toLowerCase();
  if (
    [
      '28P01', // password authentication failed
      '28000', // invalid authorization specification
      'XX000', // Supabase pooler tenant/user not found / internal auth
      '3D000', // invalid catalog name
      '08001', // sqlclient unable to establish sqlconnection
      '08006', // connection failure
      '57P01', // admin shutdown
      '57P03', // cannot connect now
    ].includes(code)
  ) {
    return true;
  }
  if (
    msg.includes('password authentication failed') ||
    msg.includes('tenant or user not found') ||
    msg.includes('no pg_hba.conf entry') ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('remaining connection slots are reserved')
  ) {
    return true;
  }
  if (e.cause && isPgFallbackEligibleError(e.cause, depth + 1)) return true;
  if (e.originalError && isPgFallbackEligibleError(e.originalError, depth + 1)) return true;
  if (Array.isArray(e.errors)) {
    return e.errors.some((nested) => isPgFallbackEligibleError(nested, depth + 1));
  }
  return false;
}

function mapPhaseFromRest(row: Record<string, any>): CompetitionPhase {
  return {
    id: String(row.id),
    number: String(row.phase_number ?? 1).padStart(2, '0'),
    title: String(row.title || ''),
    shortDescription: String(row.short_description || ''),
    format: (row.format || 'En ligne') as CompetitionPhase['format'],
    statusLabel: (row.status_label || 'À venir') as CompetitionPhase['statusLabel'],
    isRevealed: Boolean(row.is_revealed),
    submissionsOpen: Boolean(row.submissions_open),
    submissionDeadline: row.submission_deadline ? String(row.submission_deadline) : null,
    imageKey: (row.image_key || 'campus') as MediaAssetKey,
    testDetails: (row.test_details || null) as PhaseTestDetails | null,
  };
}

export function mapPhaseRowLikeFromRest(row: Record<string, any>): DbPhaseRowLike {
  return {
    id: String(row.id),
    number: Number(row.phase_number ?? 1),
    title: String(row.title || ''),
    shortDescription: String(row.short_description || ''),
    format: (row.format || 'En ligne') as DbPhaseRowLike['format'],
    statusLabel: (row.status_label || 'À venir') as DbPhaseRowLike['statusLabel'],
    isRevealed: Boolean(row.is_revealed),
    submissionsOpen: Boolean(row.submissions_open),
    submissionDeadline: row.submission_deadline ? String(row.submission_deadline) : null,
    imageKey: (row.image_key || 'campus') as MediaAssetKey,
    testDetails: (row.test_details || null) as PhaseTestDetails | null,
    sortOrder: Number(row.display_order ?? 0),
  };
}

function mapAnnouncementFromRest(row: Record<string, any>): Announcement {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    excerpt: String(row.excerpt),
    content: String(row.content),
    publishedAt: String(row.published_at),
    scheduledAt: row.scheduled_at ? String(row.scheduled_at) : undefined,
    status: (row.status || 'draft') as PublicationStatus,
    category: String(row.category || 'Officiel'),
    imageKey: (row.image_key || 'campus') as MediaAssetKey,
  };
}

function mapNewsFromRest(row: Record<string, any>): NewsArticle {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    category: (row.category || 'Vie du concours') as NewsArticle['category'],
    publishedAt: String(row.published_at),
    readTime: String(row.read_time || '2 min'),
    excerpt: String(row.excerpt),
    content: Array.isArray(row.content) ? row.content : [],
    imageKey: (row.image_key || 'campus') as MediaAssetKey,
    featured: Boolean(row.featured),
    status: (row.status || 'published') as PublicationStatus,
  };
}

function mapRegistrationFromRest(row: Record<string, any>): DbRegistrationRowLike {
  return {
    id: String(row.id),
    referenceCode: String(row.reference_code),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    email: String(row.email),
    phone: String(row.phone),
    birthDate: String(row.birth_date),
    gender: (row.gender || 'Féminin') as RegistrationRecord['gender'],
    institution: String(row.institution),
    department: String(row.department),
    studyLevel: String(row.study_level),
    studentId: String(row.student_id),
    motivation: String(row.motivation),
    readingExperience: String(row.reading_experience || ''),
    acceptRules: Boolean(row.accept_rules ?? true),
    syncedToGoogleSheets: Boolean(row.synced_to_google_sheets),
    syncTarget: (row.sync_target || 'local_archive') as RegistrationRecord['syncTarget'],
    createdAt: String(row.created_at),
  };
}

function mapSubmissionFromRest(row: Record<string, any>): DbSubmissionRowLike {
  return {
    id: String(row.id),
    registrationId: String(row.registration_id),
    phaseId: String(row.phase_id),
    kind: (row.kind || 'file') as SubmissionKind,
    storagePath: row.storage_path ? String(row.storage_path) : null,
    fileName: row.file_name ? String(row.file_name) : null,
    mimeType: row.mime_type ? String(row.mime_type) : null,
    sizeBytes:
      row.size_bytes !== null && row.size_bytes !== undefined
        ? Number(row.size_bytes)
        : null,
    textContent: row.text_content !== null && row.text_content !== undefined ? String(row.text_content) : null,
    status: (row.status || 'received') as SubmissionStatus,
    organizerNote: String(row.organizer_note || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

async function seedDefaultsViaRestIfEmpty(defaults: {
  phases: CompetitionPhase[];
  announcements: Announcement[];
  news: NewsArticle[];
}): Promise<void> {
  const admin = getSupabaseAdmin();

  const { data: existingPhases } = await admin
    .from('competition_phases')
    .select('id')
    .limit(1);
  if (!existingPhases || existingPhases.length === 0) {
    await admin.from('competition_phases').upsert(
      defaults.phases.map((p, idx) => ({
        id: p.id,
        phase_number: parseInt(p.number, 10) || idx + 1,
        title: p.title,
        short_description: p.shortDescription,
        format: p.format,
        status_label: p.statusLabel,
        is_revealed: p.isRevealed,
        submissions_open: Boolean(p.submissionsOpen),
        submission_deadline: p.submissionDeadline || null,
        image_key: p.imageKey,
        test_details: p.testDetails || null,
        display_order: idx + 1,
      })),
      { onConflict: 'id' },
    );
  }

  const { data: existingAnn } = await admin
    .from('announcements')
    .select('id')
    .limit(1);
  if (!existingAnn || existingAnn.length === 0) {
    await admin.from('announcements').upsert(
      defaults.announcements.map((a) => ({
        id: crypto.randomUUID(),
        slug: a.slug,
        title: a.title,
        excerpt: a.excerpt,
        content: a.content,
        published_at: a.publishedAt,
        scheduled_at: a.scheduledAt || null,
        status: a.status,
        category: a.category,
        image_key: a.imageKey,
      })),
      { onConflict: 'slug' },
    );
  }

  const { data: existingNews } = await admin
    .from('news_articles')
    .select('id')
    .limit(1);
  if (!existingNews || existingNews.length === 0) {
    await admin.from('news_articles').upsert(
      defaults.news.map((n) => ({
        id: crypto.randomUUID(),
        slug: n.slug,
        title: n.title,
        category: n.category,
        published_at: n.publishedAt,
        read_time: n.readTime,
        excerpt: n.excerpt,
        content: n.content,
        image_key: n.imageKey,
        featured: Boolean(n.featured),
        status: n.status,
      })),
      { onConflict: 'slug' },
    );
  }
}

export async function readStoreViaSupabaseRest(defaults: {
  phases: CompetitionPhase[];
  announcements: Announcement[];
  news: NewsArticle[];
}): Promise<SupabaseStoreSnapshot> {
  const admin = getSupabaseAdmin();

  const phasesRes = await admin
    .from('competition_phases')
    .select('*')
    .order('display_order', { ascending: true });
  if (phasesRes.error) {
    throw new Error(`Supabase REST (competition_phases): ${phasesRes.error.message}`);
  }

  if (!phasesRes.data || phasesRes.data.length === 0) {
    await seedDefaultsViaRestIfEmpty(defaults);
  }

  const [pRes, aRes, nRes, rRes, cRes, sRes] = await Promise.all([
    admin.from('competition_phases').select('*').order('display_order', { ascending: true }),
    admin.from('announcements').select('*').order('published_at', { ascending: false }),
    admin.from('news_articles').select('*').order('published_at', { ascending: false }),
    admin.from('registrations').select('*').order('created_at', { ascending: false }),
    admin.from('contact_messages').select('*').order('created_at', { ascending: false }),
    admin.from('site_settings').select('*'),
  ]);

  if (pRes.error) throw new Error(pRes.error.message);
  if (aRes.error) throw new Error(aRes.error.message);
  if (nRes.error) throw new Error(nRes.error.message);
  if (rRes.error) throw new Error(rRes.error.message);
  if (cRes.error) throw new Error(cRes.error.message);

  const settingsMap = new Map<string, string>();
  let rawSiteDisplay: unknown = null;
  let rawProgressions: unknown = null;
  for (const row of sRes.data || []) {
    const val = row.value;
    if (String(row.key) === 'siteDisplay') {
      rawSiteDisplay = val;
    } else if (String(row.key) === 'candidateProgressions') {
      rawProgressions = val;
    }
    settingsMap.set(
      String(row.key),
      typeof val === 'string'
        ? val
        : typeof val === 'object' && val !== null
          ? val.url || val.value || JSON.stringify(val)
          : String(val || ''),
    );
  }

  const candidateProgressions = normalizeCandidateProgressionsMap(rawProgressions);

  return {
    phases: (pRes.data || []).map(mapPhaseFromRest),
    announcements: (aRes.data || []).map(mapAnnouncementFromRest),
    news: (nRes.data || []).map(mapNewsFromRest),
    registrations: (rRes.data || []).map((r) => {
      const mapped = mapRegistrationFromRest(r);
      const progression = candidateProgressions[mapped.id];
      return {
        ...mapped,
        createdAt: String(mapped.createdAt),
        ...(progression ? { progression } : {}),
      };
    }),
    contacts: (cRes.data || []).map((c) => ({
      id: String(c.id),
      name: String(c.name),
      email: String(c.email),
      subject: String(c.subject),
      message: String(c.message),
      status: normalizeContactStatusFromDb(c.status),
      createdAt: String(c.created_at),
    })),
    candidateProgressions,
    settings: {
      googleAppsScriptUrl:
        settingsMap.get('googleAppsScriptUrl') ||
        process.env.GOOGLE_APPS_SCRIPT_URL ||
        '',
      googleFormActionUrl:
        settingsMap.get('googleFormActionUrl') ||
        process.env.GOOGLE_FORM_ACTION_URL ||
        '',
      officialEmail: 'ucaeplokossa@gmail.com',
      siteDisplay: parseSiteDisplayValue(rawSiteDisplay),
    },
  };
}

export async function createAnnouncementViaSupabaseRest(input: {
  slug: string;
  title: string;
  excerpt: string;
  content: string;
  category: string;
  status: PublicationStatus;
  scheduledAt?: string;
  imageKey: MediaAssetKey;
}): Promise<Announcement> {
  const admin = getSupabaseAdmin();
  const { data: slugRows } = await admin
    .from('announcements')
    .select('id')
    .eq('slug', input.slug)
    .limit(1);
  const uniqueSlug =
    slugRows && slugRows.length > 0
      ? `${input.slug}-${Date.now().toString().slice(-4)}`
      : input.slug;

  const { data, error } = await admin
    .from('announcements')
    .insert({
      id: crypto.randomUUID(),
      slug: uniqueSlug,
      title: input.title,
      excerpt: input.excerpt,
      content: input.content,
      category: input.category,
      status: input.status,
      scheduled_at:
        input.status === 'scheduled' && input.scheduledAt ? input.scheduledAt : null,
      published_at: new Date().toISOString(),
      image_key: input.imageKey,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || "Impossible de créer l'annonce.");
  }
  return mapAnnouncementFromRest(data);
}

export async function updateAnnouncementViaSupabaseRest(
  id: string,
  patch: {
    title?: string;
    excerpt?: string;
    content?: string;
    category?: string;
    status?: PublicationStatus;
    scheduledAt?: string;
  },
): Promise<Announcement | null> {
  const admin = getSupabaseAdmin();
  const { data: current } = await admin
    .from('announcements')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (!current) return null;

  const nextStatus = patch.status || current.status;
  const { data, error } = await admin
    .from('announcements')
    .update({
      title: patch.title?.trim() || current.title,
      excerpt: patch.excerpt?.trim() || current.excerpt,
      content: patch.content?.trim() || current.content,
      category: patch.category?.trim() || current.category,
      status: nextStatus,
      scheduled_at:
        nextStatus === 'scheduled'
          ? patch.scheduledAt || current.scheduled_at
          : null,
      published_at:
        nextStatus === 'published' && current.status !== 'published'
          ? new Date().toISOString()
          : current.published_at,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('*')
    .single();

  if (error || !data) return null;
  return mapAnnouncementFromRest(data);
}

export async function updatePhaseViaSupabaseRest(
  id: string,
  patch: {
    title?: string;
    shortDescription?: string;
    statusLabel?: CompetitionPhase['statusLabel'];
    isRevealed?: boolean;
    submissionsOpen?: boolean;
    submissionDeadline?: Date | null | undefined;
    testDetails?: Partial<PhaseTestDetails>;
  },
): Promise<CompetitionPhase | null> {
  const admin = getSupabaseAdmin();
  const { data: current, error: fetchErr } = await admin
    .from('competition_phases')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Lecture Supabase (competition_phases) impossible : ${fetchErr.message}`);
  }
  if (!current) return null;

  const existingDetails = (current.test_details || null) as PhaseTestDetails | null;
  const nextDetails: PhaseTestDetails | null = patch.testDetails
    ? {
        instructionsTitle:
          patch.testDetails.instructionsTitle !== undefined
            ? patch.testDetails.instructionsTitle
            : existingDetails?.instructionsTitle || '',
        theme:
          patch.testDetails.theme !== undefined
            ? patch.testDetails.theme
            : existingDetails?.theme || '',
        instructions:
          patch.testDetails.instructions !== undefined
            ? patch.testDetails.instructions
            : existingDetails?.instructions || '',
        submissionNote:
          patch.testDetails.submissionNote !== undefined
            ? patch.testDetails.submissionNote
            : existingDetails?.submissionNote || '',
      }
    : existingDetails;

  const nextOpen =
    current.format === 'En présentiel' || current.id === 'phase-3'
      ? false
      : typeof patch.submissionsOpen === 'boolean'
        ? patch.submissionsOpen
        : Boolean(current.submissions_open);

  const fullPayload: Record<string, unknown> = {
    title: patch.title?.trim() || current.title,
    short_description:
      patch.shortDescription?.trim() || current.short_description,
    status_label: patch.statusLabel || current.status_label,
    is_revealed:
      typeof patch.isRevealed === 'boolean' ? patch.isRevealed : current.is_revealed,
    submissions_open: nextOpen,
    submission_deadline:
      patch.submissionDeadline === undefined
        ? current.submission_deadline ?? null
        : patch.submissionDeadline
          ? patch.submissionDeadline.toISOString()
          : null,
    test_details: nextDetails,
    updated_at: new Date().toISOString(),
  };

  let { data, error } = await admin
    .from('competition_phases')
    .update(fullPayload)
    .eq('id', id)
    .select('*')
    .single();

  if (
    error &&
    (error.message.includes('submissions_open') ||
      error.message.includes('submission_deadline'))
  ) {
    if (patch.submissionsOpen !== undefined || patch.submissionDeadline !== undefined) {
      throw new Error(
        "Les colonnes d'ouverture des dépôts (submissions_open / submission_deadline) manquent dans Supabase. Exécutez supabase/init-complete.sql dans SQL Editor.",
      );
    }
    const corePayload: Record<string, unknown> = {
      title: fullPayload.title,
      short_description: fullPayload.short_description,
      status_label: fullPayload.status_label,
      is_revealed: fullPayload.is_revealed,
      test_details: fullPayload.test_details,
      updated_at: fullPayload.updated_at,
    };
    const retry = await admin
      .from('competition_phases')
      .update(corePayload)
      .eq('id', id)
      .select('*')
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (error || !data) {
    throw new Error(error?.message || `Impossible de mettre à jour la phase ${id}.`);
  }
  return mapPhaseFromRest(data);
}

export async function createNewsViaSupabaseRest(input: {
  slug: string;
  title: string;
  category: NewsArticle['category'];
  excerpt: string;
  paragraphs: string[];
  readTime: string;
  imageKey: MediaAssetKey;
  status: PublicationStatus;
}): Promise<NewsArticle> {
  const admin = getSupabaseAdmin();
  const { data: slugRows } = await admin
    .from('news_articles')
    .select('id')
    .eq('slug', input.slug)
    .limit(1);
  const uniqueSlug =
    slugRows && slugRows.length > 0
      ? `${input.slug}-${Date.now().toString().slice(-4)}`
      : input.slug;

  const { data, error } = await admin
    .from('news_articles')
    .insert({
      id: crypto.randomUUID(),
      slug: uniqueSlug,
      title: input.title,
      category: input.category,
      published_at: new Date().toISOString(),
      read_time: input.readTime,
      excerpt: input.excerpt,
      content: input.paragraphs,
      image_key: input.imageKey,
      featured: false,
      status: input.status,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message || "Impossible de publier l'actualité.");
  }
  return mapNewsFromRest(data);
}

export async function updateNewsViaSupabaseRest(
  id: string,
  patch: {
    title?: string;
    excerpt?: string;
    paragraphs?: string[];
    category?: NewsArticle['category'];
    status?: PublicationStatus;
    imageKey?: MediaAssetKey;
  },
): Promise<NewsArticle | null> {
  const admin = getSupabaseAdmin();
  const { data: current } = await admin
    .from('news_articles')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (!current) return null;

  const { data, error } = await admin
    .from('news_articles')
    .update({
      title: patch.title?.trim() || current.title,
      excerpt: patch.excerpt?.trim() || current.excerpt,
      content: patch.paragraphs || current.content,
      category: patch.category || current.category,
      status: patch.status || current.status,
      image_key: patch.imageKey || current.image_key,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('*')
    .single();

  if (error || !data) return null;
  return mapNewsFromRest(data);
}

export async function updateSettingsViaSupabaseRest(cleanUrl: string): Promise<{
  googleAppsScriptUrl: string;
  googleFormActionUrl: string;
  officialEmail: string;
}> {
  const admin = getSupabaseAdmin();
  const { error } = await admin.from('site_settings').upsert(
    {
      key: 'googleAppsScriptUrl',
      value: { url: cleanUrl },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' },
  );
  if (error) {
    throw new Error(error.message);
  }
  return {
    googleAppsScriptUrl: cleanUrl,
    googleFormActionUrl: process.env.GOOGLE_FORM_ACTION_URL || '',
    officialEmail: 'ucaeplokossa@gmail.com',
  };
}

export async function updateSiteDisplayViaSupabaseRest(
  config: SiteDisplayConfig,
): Promise<SiteDisplayConfig> {
  const normalized = parseSiteDisplayValue(config);
  const admin = getSupabaseAdmin();
  const { error } = await admin.from('site_settings').upsert(
    {
      key: 'siteDisplay',
      value: normalized,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' },
  );
  if (error) {
    throw new Error(error.message);
  }
  return normalized;
}

export async function readCandidateProgressionsViaSupabaseRest(): Promise<
  Record<string, CandidateProgressionRecord>
> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('site_settings')
    .select('value')
    .eq('key', 'candidateProgressions')
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return normalizeCandidateProgressionsMap(data?.value);
}

export async function saveCandidateProgressionsViaSupabaseRest(
  map: Record<string, CandidateProgressionRecord>,
): Promise<Record<string, CandidateProgressionRecord>> {
  const normalized = normalizeCandidateProgressionsMap(map);
  const admin = getSupabaseAdmin();
  const { error } = await admin.from('site_settings').upsert(
    {
      key: 'candidateProgressions',
      value: normalized,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' },
  );
  if (error) {
    throw new Error(error.message);
  }
  return normalized;
}

export async function readSiteSettingViaSupabaseRest(
  key: string,
): Promise<unknown> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('site_settings')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return data?.value ?? null;
}

export async function saveSiteSettingViaSupabaseRest(
  key: string,
  value: unknown,
): Promise<void> {
  const admin = getSupabaseAdmin();
  const { error } = await admin.from('site_settings').upsert(
    {
      key,
      value,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' },
  );
  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteRegistrationViaSupabaseRest(
  registrationId: string,
): Promise<boolean> {
  const admin = getSupabaseAdmin();
  await admin
    .from('submissions')
    .delete()
    .eq('registration_id', registrationId)
    .then(() => undefined);

  const { data, error } = await admin
    .from('registrations')
    .delete()
    .eq('id', registrationId)
    .select('id');

  if (error) {
    throw new Error(error.message);
  }
  return Array.isArray(data) && data.length > 0;
}

export async function saveRegistrationViaSupabaseRest(
  payload: RegistrationPayload,
  normalizedEmail: string,
  normalizedMatricule: string,
): Promise<{ record: RegistrationRecord; gasUrl: string }> {
  const admin = getSupabaseAdmin();

  const { data: existingDup } = await admin
    .from('registrations')
    .select('id,email,student_id')
    .or(`email.eq.${normalizedEmail},student_id.eq.${normalizedMatricule}`)
    .limit(1);

  if (existingDup && existingDup.length > 0) {
    const dup = existingDup[0];
    const msg =
      String(dup.student_id || '').toUpperCase() === normalizedMatricule
        ? 'Une inscription existe déjà avec ce numéro matricule.'
        : 'Une inscription existe déjà avec cette adresse e-mail.';
    const conflictErr = new Error(msg);
    (conflictErr as Error & { statusCode?: number }).statusCode = 409;
    throw conflictErr;
  }

  const { data: latestRefs } = await admin
    .from('registrations')
    .select('reference_code')
    .order('created_at', { ascending: false })
    .limit(50);

  let maxNum = 0;
  for (const r of latestRefs || []) {
    const m = String(r.reference_code || '').match(/(\d+)$/);
    if (m) {
      const parsed = parseInt(m[1], 10);
      if (!Number.isNaN(parsed) && parsed > maxNum) maxNum = parsed;
    }
  }
  const referenceCode = `UCAEP-2026-${String(maxNum + 1).padStart(4, '0')}`;

  const { data: gasRow } = await admin
    .from('site_settings')
    .select('value')
    .eq('key', 'googleAppsScriptUrl')
    .maybeSingle();

  const rawGas = gasRow?.value;
  const gasUrl =
    (typeof rawGas === 'string'
      ? rawGas
      : (rawGas as { url?: string } | null)?.url) ||
    process.env.GOOGLE_APPS_SCRIPT_URL ||
    '';

  const nowIso = new Date().toISOString();
  const record: RegistrationRecord = {
    ...payload,
    email: normalizedEmail,
    studentId: normalizedMatricule,
    id: crypto.randomUUID(),
    referenceCode,
    createdAt: nowIso,
    syncedToGoogleSheets: false,
    syncTarget: gasUrl ? 'google_apps_script' : 'local_archive',
  };

  const { error: insertErr } = await admin.from('registrations').insert({
    id: record.id,
    reference_code: record.referenceCode,
    first_name: record.firstName,
    last_name: record.lastName,
    email: record.email,
    phone: record.phone,
    birth_date: record.birthDate,
    gender: record.gender,
    institution: record.institution,
    department: record.department,
    study_level: record.studyLevel,
    student_id: record.studentId,
    motivation: record.motivation,
    reading_experience: record.readingExperience || '',
    accept_rules: Boolean(record.acceptRules),
    status: 'registered',
    synced_to_google_sheets: false,
    sync_target: record.syncTarget,
    created_at: nowIso,
  });

  if (insertErr) {
    if (insertErr.code === '23505') {
      const conflictErr = new Error(
        'Une inscription existe déjà avec cette adresse e-mail ou ce numéro matricule.',
      );
      (conflictErr as Error & { statusCode?: number }).statusCode = 409;
      throw conflictErr;
    }
    throw new Error(insertErr.message);
  }

  return { record, gasUrl };
}

export async function markRegistrationSyncedViaSupabaseRest(id: string): Promise<void> {
  const admin = getSupabaseAdmin();
  await admin
    .from('registrations')
    .update({ synced_to_google_sheets: true })
    .eq('id', id);
}

export const TREATED_DB_STATUSES = [
  'traite',
  'traité',
  'resolved',
  'replied',
  'read',
  'lu',
  'done',
  'closed',
  'cloture',
  'clôturé',
  'ferme',
  'archived',
  'archivé',
] as const;

export const UNREAD_DB_STATUSES = [
  'non_lu',
  'nouveau',
  'unread',
  'new',
  'pending',
  'en_attente',
  'open',
  'ouvert',
  'received',
] as const;

export function normalizeContactStatusFromDb(raw: unknown): 'non_lu' | 'traite' {
  const val = String(raw || '').trim().toLowerCase();
  if ((TREATED_DB_STATUSES as readonly string[]).includes(val)) {
    return 'traite';
  }
  return 'non_lu';
}

export function isContactStatusCheckError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    cause?: { code?: unknown; message?: unknown };
  };
  const code = String(e.cause?.code || e.code || '');
  const msg = String(e.cause?.message || e.message || '').toLowerCase();
  return (
    code === '23514' ||
    code === '23502' ||
    msg.includes('contact_messages_status_check') ||
    msg.includes('check constraint')
  );
}

export async function saveContactViaSupabaseRest(
  payload: ContactPayload,
): Promise<ContactMessageRecord> {
  const admin = getSupabaseAdmin();
  const baseRow = {
    id: crypto.randomUUID(),
    name: payload.name,
    email: payload.email,
    subject: payload.subject,
    message: payload.message,
    created_at: new Date().toISOString(),
  };

  // 1) Essai en laissant PostgreSQL appliquer la valeur DEFAULT de la colonne status
  const defaultAttempt = await admin
    .from('contact_messages')
    .insert(baseRow)
    .select('*')
    .single();

  if (!defaultAttempt.error && defaultAttempt.data) {
    return {
      ...payload,
      id: String(defaultAttempt.data.id),
      status: normalizeContactStatusFromDb(defaultAttempt.data.status),
      createdAt: String(defaultAttempt.data.created_at || baseRow.created_at),
    };
  }

  let lastError = defaultAttempt.error;

  // 2) Repli sur les valeurs possibles si la colonne status n'a pas de DEFAULT ou rejette une contrainte CHECK
  for (const candidateStatus of UNREAD_DB_STATUSES) {
    const attempt = await admin
      .from('contact_messages')
      .insert({ ...baseRow, status: candidateStatus })
      .select('*')
      .single();

    if (!attempt.error && attempt.data) {
      return {
        ...payload,
        id: String(attempt.data.id),
        status: normalizeContactStatusFromDb(attempt.data.status),
        createdAt: String(attempt.data.created_at || baseRow.created_at),
      };
    }
    lastError = attempt.error;
    if (!isContactStatusCheckError(attempt.error)) {
      break;
    }
  }

  throw new Error(lastError?.message || "Impossible d'enregistrer votre message.");
}

export async function updateContactStatusViaSupabaseRest(
  id: string,
  status: 'non_lu' | 'traite',
): Promise<ContactMessageRecord | null> {
  const admin = getSupabaseAdmin();
  const candidates = status === 'traite' ? TREATED_DB_STATUSES : UNREAD_DB_STATUSES;
  let lastError: { message?: string } | null = null;

  for (const candidate of candidates) {
    const { data, error } = await admin
      .from('contact_messages')
      .update({ status: candidate })
      .eq('id', id)
      .select('*')
      .maybeSingle();

    if (!error) {
      if (!data) return null;
      return {
        id: String(data.id),
        name: String(data.name),
        email: String(data.email),
        subject: String(data.subject),
        message: String(data.message),
        status: normalizeContactStatusFromDb(data.status),
        createdAt: String(data.created_at),
      };
    }

    lastError = error;
    if (!isContactStatusCheckError(error)) {
      break;
    }
  }

  throw new Error(
    lastError?.message || 'Impossible de mettre à jour le statut du message.',
  );
}

export function normalizeCandidateRefCode(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
}

export async function verifyCandidateViaSupabaseRest(
  cleanRef: string,
  cleanEmail: string,
): Promise<{ candidate: DbRegistrationRowLike | null; emailFound: boolean }> {
  const admin = getSupabaseAdmin();
  const normRef = normalizeCandidateRefCode(cleanRef);
  const targetEmail = cleanEmail.trim().toLowerCase();

  // Recherche par e-mail d'abord (tolère les variations d'espaces/tirets sur le code)
  const { data: byEmail, error: emailErr } = await admin
    .from('registrations')
    .select('*')
    .ilike('email', targetEmail)
    .limit(5);

  if (emailErr) throw new Error(emailErr.message);

  let candidates = byEmail || [];
  if (candidates.length === 0) {
    // Secours si l'e-mail en base comporte un espace superflu
    const { data: allRows, error: allErr } = await admin
      .from('registrations')
      .select('*')
      .limit(500);
    if (allErr) throw new Error(allErr.message);
    candidates = (allRows || []).filter(
      (r) => String(r.email || '').trim().toLowerCase() === targetEmail,
    );
  }

  if (candidates.length === 0) {
    return { candidate: null, emailFound: false };
  }

  const matched = candidates.find(
    (r) => normalizeCandidateRefCode(String(r.reference_code || '')) === normRef,
  );

  return {
    candidate: matched ? mapRegistrationFromRest(matched) : null,
    emailFound: true,
  };
}

export async function getRegistrationByIdViaSupabaseRest(
  registrationId: string,
): Promise<DbRegistrationRowLike | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('registrations')
    .select('*')
    .eq('id', registrationId)
    .limit(1);
  if (error) throw new Error(error.message);
  return data?.[0] ? mapRegistrationFromRest(data[0]) : null;
}

export async function listRegistrationsViaSupabaseRest(): Promise<DbRegistrationRowLike[]> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('registrations')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data || []).map(mapRegistrationFromRest);
}

export async function listPhasesViaSupabaseRest(): Promise<DbPhaseRowLike[]> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('competition_phases')
    .select('*')
    .order('display_order', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map(mapPhaseRowLikeFromRest);
}

export async function getPhaseByIdViaSupabaseRest(
  phaseId: string,
): Promise<DbPhaseRowLike | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('competition_phases')
    .select('*')
    .eq('id', phaseId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapPhaseRowLikeFromRest(data) : null;
}

function isMissingSubmissionsTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('submissions') && (msg.includes('schema cache') || msg.includes('does not exist'))
  );
}

export async function getCandidateSubmissionsViaSupabaseRest(
  registrationId: string,
): Promise<DbSubmissionRowLike[]> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('submissions')
    .select('*')
    .eq('registration_id', registrationId);
  if (error) {
    if (isMissingSubmissionsTableError(error)) {
      return [];
    }
    throw new Error(error.message);
  }
  return (data || []).map(mapSubmissionFromRest);
}

export async function getSubmissionForCandidatePhaseViaSupabaseRest(
  registrationId: string,
  phaseId: string,
): Promise<DbSubmissionRowLike | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('submissions')
    .select('*')
    .eq('registration_id', registrationId)
    .eq('phase_id', phaseId)
    .maybeSingle();
  if (error) {
    if (isMissingSubmissionsTableError(error)) {
      return null;
    }
    throw new Error(error.message);
  }
  return data ? mapSubmissionFromRest(data) : null;
}

export async function upsertSubmissionViaSupabaseRest(values: {
  id: string;
  registrationId: string;
  phaseId: string;
  kind: SubmissionKind;
  storagePath: string | null;
  fileName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  textContent: string | null;
  status: SubmissionStatus;
  organizerNote: string;
}): Promise<DbSubmissionRowLike> {
  const admin = getSupabaseAdmin();
  const nowIso = new Date().toISOString();
  const { data, error } = await admin
    .from('submissions')
    .upsert(
      {
        id: values.id,
        registration_id: values.registrationId,
        phase_id: values.phaseId,
        kind: values.kind,
        storage_path: values.storagePath,
        file_name: values.fileName,
        mime_type: values.mimeType,
        size_bytes: values.sizeBytes,
        text_content: values.textContent,
        status: values.status,
        organizer_note: values.organizerNote,
        created_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'registration_id,phase_id' },
    )
    .select('*')
    .single();

  if (error || !data) {
    if (isMissingSubmissionsTableError(error)) {
      throw new Error(
        "La table 'submissions' n'est pas encore créée dans Supabase. Exécutez le script supabase/init-complete.sql dans SQL Editor.",
      );
    }
    throw new Error(error?.message || "Impossible d'enregistrer le dépôt.");
  }
  return mapSubmissionFromRest(data);
}

export async function listAdminSubmissionsViaSupabaseRest(filters?: {
  phaseId?: string;
  status?: string;
}): Promise<
  Array<{
    submission: DbSubmissionRowLike;
    registration: DbRegistrationRowLike;
    phase: DbPhaseRowLike;
  }>
> {
  const admin = getSupabaseAdmin();
  let query = admin
    .from('submissions')
    .select('*')
    .order('updated_at', { ascending: false });

  if (filters?.phaseId && filters.phaseId !== 'all') {
    query = query.eq('phase_id', filters.phaseId);
  }
  if (filters?.status && ['received', 'validated', 'rejected'].includes(filters.status)) {
    query = query.eq('status', filters.status);
  }

  const [subRes, regRes, phRes] = await Promise.all([
    query,
    admin.from('registrations').select('*'),
    admin.from('competition_phases').select('*'),
  ]);

  if (subRes.error) {
    if (isMissingSubmissionsTableError(subRes.error)) {
      return [];
    }
    throw new Error(subRes.error.message);
  }
  if (regRes.error) throw new Error(regRes.error.message);
  if (phRes.error) throw new Error(phRes.error.message);

  const regById = new Map((regRes.data || []).map((r) => [String(r.id), mapRegistrationFromRest(r)]));
  const phById = new Map((phRes.data || []).map((p) => [String(p.id), mapPhaseRowLikeFromRest(p)]));

  const results: Array<{
    submission: DbSubmissionRowLike;
    registration: DbRegistrationRowLike;
    phase: DbPhaseRowLike;
  }> = [];

  for (const row of subRes.data || []) {
    const submission = mapSubmissionFromRest(row);
    const registration = regById.get(submission.registrationId);
    const phase = phById.get(submission.phaseId);
    if (registration && phase) {
      results.push({ submission, registration, phase });
    }
  }

  return results;
}

export async function getSubmissionByIdViaSupabaseRest(
  submissionId: string,
): Promise<DbSubmissionRowLike | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('submissions')
    .select('*')
    .eq('id', submissionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? mapSubmissionFromRest(data) : null;
}

export async function updateSubmissionReviewViaSupabaseRest(
  submissionId: string,
  patch: {
    status: SubmissionStatus;
    organizerNote: string;
    kind?: SubmissionKind;
    storagePath?: string | null;
    fileName?: string | null;
    mimeType?: string | null;
    textContent?: string | null;
    sizeBytes?: number | null;
  },
): Promise<DbSubmissionRowLike> {
  const admin = getSupabaseAdmin();
  const payload: Record<string, unknown> = {
    status: patch.status,
    organizer_note: patch.organizerNote,
    updated_at: new Date().toISOString(),
  };
  if (patch.kind !== undefined) {
    payload.kind = patch.kind;
  }
  if (patch.storagePath !== undefined) {
    payload.storage_path = patch.storagePath;
  }
  if (patch.fileName !== undefined) {
    payload.file_name = patch.fileName;
  }
  if (patch.mimeType !== undefined) {
    payload.mime_type = patch.mimeType;
  }
  if (patch.textContent !== undefined) {
    payload.text_content = patch.textContent;
  }
  if (patch.sizeBytes !== undefined) {
    payload.size_bytes = patch.sizeBytes;
  }
  const { data, error } = await admin
    .from('submissions')
    .update(payload)
    .eq('id', submissionId)
    .select('*')
    .single();
  if (error || !data) {
    throw new Error(error?.message || 'Dépôt introuvable.');
  }
  return mapSubmissionFromRest(data);
}
