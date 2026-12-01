import crypto from 'node:crypto';
import type express from 'express';
import {
  MAX_UPLOAD_BYTES,
  isVideoMimeType,
  normalizeSubmissionMimeType,
} from '../src/lib/submissions-config.ts';
import {
  getCandidateProgressionForRegistration,
  getCandidateProgressionsMap,
  persistSiteSettingValue,
  readSiteSettingValue,
  withSiteSettingWriteLock,
} from './store.ts';
import {
  createPublicVideoStreamUrl,
  deleteStoredFileIfExists,
  extractSubmissionBundle,
  fetchAllRegistrationsAndPhases,
  fetchAllSubmissionsWithRelations,
  getRegistrationByIdForAdmin,
  prepareAdminVideoStorageUpload,
  resolveVideoSlotAccess,
  sanitizeFileName,
  verifyUploadedVideoInStorage,
  type SubmissionUploadMode,
} from './submissions.ts';
import type {
  AdminPublicShowcaseItem,
  CandidateEngagementRecord,
  PublicCandidateVideoItem,
  PublicEncouragementComment,
  PublicReactionKind,
  PublicVideoSlotPlayable,
  PublishedCandidateVideoEntry,
  VideoSlotSubmission,
} from '../src/types/competition';

const PUBLIC_COOKIE_NAME = 'ucaep_vid';
const VALID_REACTIONS: PublicReactionKind[] = [
  'bravo',
  'eloquent',
  'inspirant',
  'coup_de_coeur',
];

export class PublicVideoHttpError extends Error {
  statusCode: number;
  alreadyVoted?: boolean;

  constructor(statusCode: number, message: string, alreadyVoted = false) {
    super(message);
    this.statusCode = statusCode;
    this.alreadyVoted = alreadyVoted;
  }
}

export function isPublicVideoHttpError(err: unknown): err is PublicVideoHttpError {
  return err instanceof PublicVideoHttpError;
}

export interface PublicVisitorIdentity {
  cookieHash: string;
  clientKeyHash: string | null;
}

function getVisitorSigningSecret(): string {
  const raw =
    (process.env.ORGANIZER_ACCESS_CODE || '').trim() ||
    (process.env.SUPABASE_SECRET_KEY || '').trim() ||
    'ucaep-public-visitor-secret-2026';
  return crypto.createHash('sha256').update(`ucaep-visitor:${raw}`).digest('hex');
}

function signVisitorId(visitorId: string): string {
  const sig = crypto
    .createHmac('sha256', getVisitorSigningSecret())
    .update(visitorId)
    .digest('base64url');
  return `${visitorId}.${sig}`;
}

function verifySignedVisitorCookie(rawCookieValue: string): string | null {
  const parts = (rawCookieValue || '').trim().split('.');
  if (parts.length !== 2) return null;
  const [visitorId, sig] = parts;
  if (!/^[a-zA-Z0-9_-]{12,80}$/.test(visitorId)) return null;
  const expected = crypto
    .createHmac('sha256', getVisitorSigningSecret())
    .update(visitorId)
    .digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  return visitorId;
}

function parseCookies(headerValue: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headerValue) return out;
  for (const part of headerValue.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function hashVisitorToken(token: string): string {
  return crypto
    .createHash('sha256')
    .update(`ucaep-vote-id:${token}`)
    .digest('hex')
    .slice(0, 32);
}

export function resolvePublicVisitorIdentity(
  req: express.Request,
  res: express.Response,
): PublicVisitorIdentity {
  const cookies = parseCookies(req.headers.cookie);
  const existingCookieVal = cookies[PUBLIC_COOKIE_NAME];
  let visitorId = existingCookieVal
    ? verifySignedVisitorCookie(existingCookieVal)
    : null;

  if (!visitorId) {
    visitorId = crypto.randomUUID();
    const signedCookie = signVisitorId(visitorId);
    const protoHeader = req.headers['x-forwarded-proto'];
    const isHttps =
      req.secure ||
      (typeof protoHeader === 'string' && protoHeader.split(',')[0].trim() === 'https');

    const attrs = [
      `${PUBLIC_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
      'Path=/',
      `Max-Age=${365 * 24 * 60 * 60}`,
      'HttpOnly',
      isHttps ? 'SameSite=None' : 'SameSite=Lax',
    ];
    if (isHttps) {
      attrs.push('Secure', 'Partitioned');
    }
    res.append('Set-Cookie', attrs.join('; '));
  }

  const headerClient = req.headers['x-ucaep-visitor-id'];
  const rawClient = Array.isArray(headerClient) ? headerClient[0] : headerClient || '';
  const cleanClient = /^[a-zA-Z0-9_-]{12,80}$/.test(rawClient.trim())
    ? rawClient.trim()
    : null;

  return {
    cookieHash: hashVisitorToken(`cookie:${visitorId}`),
    clientKeyHash: cleanClient ? hashVisitorToken(`client:${cleanClient}`) : null,
  };
}

// Anti-spam léger en mémoire : compatible Wi-Fi campus NAT tout en bloquant le spam automatisé
const voteRateMap = new Map<string, number[]>();
const commentRateMap = new Map<string, number[]>();

export function enforcePublicEngagementRateLimit(
  ip: string,
  kind: 'vote' | 'comment',
): void {
  const now = Date.now();
  const cleanIp = (ip || 'unknown').trim() || 'unknown';
  const bucket = kind === 'comment' ? commentRateMap : voteRateMap;
  const windowMs = kind === 'comment' ? 5 * 60_000 : 60_000;
  const maxReqs = kind === 'comment' ? 8 : 45;

  const list = (bucket.get(cleanIp) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= maxReqs) {
    throw new PublicVideoHttpError(
      429,
      kind === 'comment'
        ? 'Vous avez envoyé plusieurs messages récemment. Merci de patienter quelques minutes.'
        : 'Trop de requêtes en peu de temps. Réessayez dans un instant.',
    );
  }
  list.push(now);
  bucket.set(cleanIp, list);

  if (bucket.size > 3000) {
    for (const [k, tsList] of bucket.entries()) {
      const fresh = tsList.filter((ts) => now - ts < windowMs);
      if (fresh.length === 0) bucket.delete(k);
      else bucket.set(k, fresh);
    }
  }
}

function emptyReactionsMap(): Record<PublicReactionKind, number> {
  return {
    bravo: 0,
    eloquent: 0,
    inspirant: 0,
    coup_de_coeur: 0,
  };
}

function emptyReactionVotersMap(): Record<PublicReactionKind, string[]> {
  return {
    bravo: [],
    eloquent: [],
    inspirant: [],
    coup_de_coeur: [],
  };
}

function normalizeStoredVideoSlot(raw: unknown): VideoSlotSubmission | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Partial<VideoSlotSubmission>;
  if (!s.storagePath || typeof s.storagePath !== 'string') return null;
  return {
    storagePath: String(s.storagePath),
    fileName: String(s.fileName || 'video.mp4'),
    mimeType: String(s.mimeType || 'video/mp4'),
    sizeBytes: Math.max(0, Number(s.sizeBytes || 0)),
    status:
      s.status === 'validated' || s.status === 'rejected' || s.status === 'received'
        ? s.status
        : 'validated',
    note: typeof s.note === 'string' ? s.note : '',
    uploadedAt: String(s.uploadedAt || new Date().toISOString()),
  };
}

function normalizePublishedVideosMap(
  raw: unknown,
): Record<string, PublishedCandidateVideoEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, PublishedCandidateVideoEntry> = {};
  for (const [regId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const item = val as Partial<PublishedCandidateVideoEntry>;
    const publicVideo1 = normalizeStoredVideoSlot(item.publicVideo1);
    const publicVideo2 = normalizeStoredVideoSlot(item.publicVideo2);
    const submissionId =
      typeof item.submissionId === 'string' && item.submissionId.trim()
        ? item.submissionId.trim()
        : null;
    if (!item.shortCode) continue;
    if (!submissionId && !publicVideo1 && !publicVideo2) continue;

    out[regId] = {
      registrationId: String(item.registrationId || regId),
      submissionId,
      phaseId: String(item.phaseId || 'phase-1'),
      shortCode: String(item.shortCode).trim().toLowerCase(),
      published: Boolean(item.published),
      publishedAt: String(item.publishedAt || new Date().toISOString()),
      updatedAt: String(item.updatedAt || new Date().toISOString()),
      ...(publicVideo1 ? { publicVideo1 } : {}),
      ...(publicVideo2 ? { publicVideo2 } : {}),
    };
  }
  return out;
}

function normalizeEngagementRecord(
  regId: string,
  raw: unknown,
): CandidateEngagementRecord {
  const item =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Partial<CandidateEngagementRecord>)
      : {};

  const reactions = emptyReactionsMap();
  const reactionVoterHashes = emptyReactionVotersMap();
  for (const kind of VALID_REACTIONS) {
    reactions[kind] = Math.max(0, Math.floor(Number(item.reactions?.[kind] || 0)));
    const voters = item.reactionVoterHashes?.[kind];
    reactionVoterHashes[kind] = Array.isArray(voters)
      ? voters.filter((v): v is string => typeof v === 'string').slice(-5000)
      : [];
  }

  const comments: PublicEncouragementComment[] = Array.isArray(item.comments)
    ? item.comments
        .filter(
          (c): c is PublicEncouragementComment =>
            Boolean(c && typeof c === 'object' && c.id && c.authorName && c.message),
        )
        .slice(0, 40)
    : [];

  return {
    registrationId: regId,
    heartsCount: Math.max(0, Math.floor(Number(item.heartsCount || 0))),
    heartVoterHashes: Array.isArray(item.heartVoterHashes)
      ? item.heartVoterHashes
          .filter((v): v is string => typeof v === 'string')
          .slice(-5000)
      : [],
    reactions,
    reactionVoterHashes,
    comments,
    updatedAt: String(item.updatedAt || new Date().toISOString()),
  };
}

function normalizeEngagementMap(
  raw: unknown,
): Record<string, CandidateEngagementRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, CandidateEngagementRecord> = {};
  for (const [regId, val] of Object.entries(raw as Record<string, unknown>)) {
    out[regId] = normalizeEngagementRecord(regId, val);
  }
  return out;
}

export function deriveCandidateShortCode(
  referenceCode: string,
  existingMap: Record<string, PublishedCandidateVideoEntry>,
  registrationId: string,
): string {
  const existingForSame = existingMap[registrationId]?.shortCode;
  if (existingForSame) return existingForSame;

  const cleanRef = (referenceCode || '').trim().toLowerCase();
  const parts = cleanRef.split('-').filter(Boolean);
  const trailing = parts.length > 0 ? parts[parts.length - 1] : '';
  const primaryCandidate =
    trailing && /^[a-z0-9]{3,16}$/.test(trailing)
      ? trailing
      : cleanRef.replace(/[^a-z0-9-]/g, '');

  const fallbackCandidate = cleanRef.replace(/[^a-z0-9-]/g, '') || registrationId.slice(0, 8);

  const takenCodes = new Set(
    Object.values(existingMap)
      .filter((entry) => entry.registrationId !== registrationId)
      .map((entry) => entry.shortCode.toLowerCase()),
  );

  if (primaryCandidate && !takenCodes.has(primaryCandidate)) {
    return primaryCandidate;
  }
  if (fallbackCandidate && !takenCodes.has(fallbackCandidate)) {
    return fallbackCandidate;
  }
  return `${primaryCandidate || 'c'}-${registrationId.slice(0, 4).toLowerCase()}`;
}

export async function setAdminSubmissionPublication(input: {
  submissionId: string;
  published: boolean;
}): Promise<PublishedCandidateVideoEntry> {
  const allRows = await fetchAllSubmissionsWithRelations();
  const match = allRows.find((r) => r.submission.id === input.submissionId);
  if (!match) {
    throw new PublicVideoHttpError(404, 'Dossier de dépôt introuvable.');
  }

  const { submission, registration } = match;
  const bundle = extractSubmissionBundle(submission);

  if (input.published) {
    if (!bundle.video1 && !bundle.video2) {
      throw new PublicVideoHttpError(
        400,
        'Ce candidat n’a encore déposé aucune vidéo exploitable (Vidéo 1 ou Vidéo 2).',
      );
    }
    const progression = await getCandidateProgressionForRegistration(registration.id);
    if (progression?.decision === 'eliminated') {
      throw new PublicVideoHttpError(
        400,
        'Ce candidat a été déclaré non admis : ses vidéos ne peuvent pas être mises en ligne.',
      );
    }
  }

  return withSiteSettingWriteLock('publishedVideos', async () => {
    const raw = await readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    );
    const currentMap = normalizePublishedVideosMap(raw);
    const prev = currentMap[registration.id];
    const nowIso = new Date().toISOString();
    const shortCode = deriveCandidateShortCode(
      registration.referenceCode,
      currentMap,
      registration.id,
    );

    const entry: PublishedCandidateVideoEntry = {
      registrationId: registration.id,
      submissionId: submission.id,
      phaseId: submission.phaseId,
      shortCode,
      published: input.published,
      publishedAt: input.published ? prev?.publishedAt || nowIso : prev?.publishedAt || nowIso,
      updatedAt: nowIso,
      ...(prev?.publicVideo1 ? { publicVideo1: prev.publicVideo1 } : {}),
      ...(prev?.publicVideo2 ? { publicVideo2: prev.publicVideo2 } : {}),
    };

    const nextMap = { ...currentMap, [registration.id]: entry };
    await persistSiteSettingValue('publishedVideos', nextMap);
    return entry;
  });
}

export async function unpublishCandidateByRegistrationId(
  registrationId: string,
): Promise<void> {
  await withSiteSettingWriteLock('publishedVideos', async () => {
    const raw = await readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    );
    const currentMap = normalizePublishedVideosMap(raw);
    const prev = currentMap[registrationId];
    if (!prev || !prev.published) return;
    const nextMap = {
      ...currentMap,
      [registrationId]: {
        ...prev,
        published: false,
        updatedAt: new Date().toISOString(),
      },
    };
    await persistSiteSettingValue('publishedVideos', nextMap);
  });
}

export interface AdminPublicShowcaseSummary {
  registrationId: string;
  published: boolean;
  shortCode: string | null;
  hasVideo1: boolean;
  hasVideo2: boolean;
  video1Name: string | null;
  video2Name: string | null;
  heartsCount: number;
  reactionsTotal: number;
  commentsCount: number;
}

export async function listAdminPublicShowcaseSummaries(): Promise<{
  items: Record<string, AdminPublicShowcaseSummary>;
}> {
  const [rawPublished, rawEngagement] = await Promise.all([
    readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    ),
    readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    ),
  ]);
  const pubMap = normalizePublishedVideosMap(rawPublished);
  const engMap = normalizeEngagementMap(rawEngagement);

  const items: Record<string, AdminPublicShowcaseSummary> = {};
  for (const [regId, entry] of Object.entries(pubMap)) {
    const eng = engMap[regId];
    const reactionsTotal = eng?.reactions
      ? Number(eng.reactions.bravo || 0) +
        Number(eng.reactions.eloquent || 0) +
        Number(eng.reactions.inspirant || 0) +
        Number(eng.reactions.coup_de_coeur || 0)
      : 0;
    items[regId] = {
      registrationId: regId,
      published: Boolean(entry.published),
      shortCode: entry.shortCode || null,
      hasVideo1: Boolean(entry.publicVideo1),
      hasVideo2: Boolean(entry.publicVideo2),
      video1Name: entry.publicVideo1?.fileName || null,
      video2Name: entry.publicVideo2?.fileName || null,
      heartsCount: Number(eng?.heartsCount || 0),
      reactionsTotal,
      commentsCount: Array.isArray(eng?.comments) ? eng.comments.length : 0,
    };
  }

  return { items };
}

export async function getAdminPublicShowcaseForCandidate(
  registrationId: string,
): Promise<AdminPublicShowcaseItem> {
  const cleanId = (registrationId || '').trim();
  const candidate = await getRegistrationByIdForAdmin(cleanId);
  if (!candidate) {
    throw new PublicVideoHttpError(404, 'Candidat inscrit introuvable.');
  }

  const [rawPublished, rawEngagement, progression] = await Promise.all([
    readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    ),
    readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    ),
    getCandidateProgressionForRegistration(cleanId),
  ]);

  const pubMap = normalizePublishedVideosMap(rawPublished);
  const engMap = normalizeEngagementMap(rawEngagement);
  const entry = pubMap[cleanId];
  const eng = engMap[cleanId];

  const [publicVideo1, publicVideo2] = await Promise.all([
    resolveVideoSlotAccess(entry?.publicVideo1),
    resolveVideoSlotAccess(entry?.publicVideo2),
  ]);

  const reactionsTotal = eng?.reactions
    ? Number(eng.reactions.bravo || 0) +
      Number(eng.reactions.eloquent || 0) +
      Number(eng.reactions.inspirant || 0) +
      Number(eng.reactions.coup_de_coeur || 0)
    : 0;

  return {
    registrationId: candidate.id,
    referenceCode: candidate.referenceCode,
    candidateName: `${candidate.firstName} ${candidate.lastName}`,
    department: candidate.department,
    studyLevel: candidate.studyLevel,
    phaseId: entry?.phaseId || progression?.currentPhaseId || 'phase-1',
    shortCode: entry?.shortCode || null,
    published: Boolean(entry?.published),
    publishedAt: entry?.publishedAt || null,
    publicVideo1,
    publicVideo2,
    heartsCount: Number(eng?.heartsCount || 0),
    reactionsTotal,
    commentsCount: Array.isArray(eng?.comments) ? eng.comments.length : 0,
  };
}

export async function initAdminPublicVideoUpload(input: {
  registrationId: string;
  videoSlot: 1 | 2;
  fileName: string;
  mimeType?: string;
  sizeBytes: number;
}): Promise<{
  uploadMode: SubmissionUploadMode;
  storagePath: string;
  token: string;
  signedUrl: string;
  normalizedMimeType: string;
  maxBytes: number;
}> {
  const candidate = await getRegistrationByIdForAdmin(input.registrationId);
  if (!candidate) {
    throw new PublicVideoHttpError(404, 'Candidat inscrit introuvable.');
  }

  const progression = await getCandidateProgressionForRegistration(candidate.id);
  if (progression?.decision === 'eliminated') {
    throw new PublicVideoHttpError(
      400,
      'Ce candidat a été déclaré non admis : ses vidéos ne peuvent pas être mises en ligne.',
    );
  }

  const vSlot: 1 | 2 = input.videoSlot === 2 ? 2 : 1;
  const rawFileName = (input.fileName || '').trim();
  const sizeBytes = Number(input.sizeBytes);
  if (!rawFileName) {
    throw new PublicVideoHttpError(400, 'Le nom du fichier vidéo est obligatoire.');
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new PublicVideoHttpError(400, 'Ce fichier semble vide (0 octet).');
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    throw new PublicVideoHttpError(
      400,
      'Cette vidéo dépasse la limite autorisée de 100 Mo. Compressez-la avant de l’importer.',
    );
  }

  const normalizedMime = normalizeSubmissionMimeType(rawFileName, input.mimeType);
  if (!normalizedMime || !isVideoMimeType(normalizedMime)) {
    throw new PublicVideoHttpError(
      400,
      'Format non autorisé. Importez une vidéo MP4, MOV ou WebM (max 100 Mo).',
    );
  }

  const cleanName = sanitizeFileName(rawFileName);
  const storagePath = `${candidate.referenceCode}/public-showcase/video-${vSlot}-${Date.now()}-${cleanName}`;

  return prepareAdminVideoStorageUpload({
    storagePath,
    mimeType: normalizedMime,
  });
}

export async function completeAdminPublicVideoUpload(input: {
  registrationId: string;
  videoSlot: 1 | 2;
  storagePath: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
}): Promise<AdminPublicShowcaseItem> {
  const candidate = await getRegistrationByIdForAdmin(input.registrationId);
  if (!candidate) {
    throw new PublicVideoHttpError(404, 'Candidat inscrit introuvable.');
  }

  const vSlot: 1 | 2 = input.videoSlot === 2 ? 2 : 1;
  const storagePath = (input.storagePath || '').trim();
  const expectedPrefix = `${candidate.referenceCode}/public-showcase/`;
  if (
    !storagePath ||
    !storagePath.startsWith(expectedPrefix) ||
    storagePath.includes('..') ||
    storagePath.slice(expectedPrefix.length).includes('/')
  ) {
    throw new PublicVideoHttpError(
      400,
      'Chemin de stockage invalide pour la galerie publique de ce candidat.',
    );
  }

  const objectName = storagePath.slice(expectedPrefix.length);
  const folder = `${candidate.referenceCode}/public-showcase`;
  const rawFileName = (input.fileName || '').trim() || objectName;
  const normalizedMime = normalizeSubmissionMimeType(rawFileName, input.mimeType);
  if (!normalizedMime || !isVideoMimeType(normalizedMime)) {
    throw new PublicVideoHttpError(
      400,
      'Format de vidéo non autorisé (MP4, MOV ou WebM requis).',
    );
  }

  const storedSize = await verifyUploadedVideoInStorage({
    folder,
    objectName,
    storagePath,
    fallbackSizeBytes: input.sizeBytes,
  });

  const progression = await getCandidateProgressionForRegistration(candidate.id);
  const safeDisplayName = rawFileName.slice(0, 180);
  const nowIso = new Date().toISOString();
  const newVideoSlot: VideoSlotSubmission = {
    storagePath,
    fileName: safeDisplayName,
    mimeType: normalizedMime,
    sizeBytes: storedSize,
    status: 'validated',
    note: '',
    uploadedAt: nowIso,
  };

  let oldPublicPath: string | null = null;

  await withSiteSettingWriteLock('publishedVideos', async () => {
    const raw = await readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    );
    const currentMap = normalizePublishedVideosMap(raw);
    const prev = currentMap[candidate.id];
    const shortCode = deriveCandidateShortCode(
      candidate.referenceCode,
      currentMap,
      candidate.id,
    );

    oldPublicPath =
      vSlot === 1
        ? prev?.publicVideo1?.storagePath || null
        : prev?.publicVideo2?.storagePath || null;

    const entry: PublishedCandidateVideoEntry = {
      registrationId: candidate.id,
      submissionId: prev?.submissionId || null,
      phaseId: prev?.phaseId || progression?.currentPhaseId || 'phase-1',
      shortCode,
      published: Boolean(prev?.published),
      publishedAt: prev?.publishedAt || nowIso,
      updatedAt: nowIso,
      publicVideo1: vSlot === 1 ? newVideoSlot : prev?.publicVideo1 || null,
      publicVideo2: vSlot === 2 ? newVideoSlot : prev?.publicVideo2 || null,
    };

    await persistSiteSettingValue('publishedVideos', {
      ...currentMap,
      [candidate.id]: entry,
    });
  });

  if (oldPublicPath && oldPublicPath !== storagePath) {
    await deleteStoredFileIfExists(oldPublicPath);
  }

  return getAdminPublicShowcaseForCandidate(candidate.id);
}

export async function deleteAdminPublicVideoSlot(
  registrationId: string,
  videoSlot: 1 | 2,
): Promise<AdminPublicShowcaseItem> {
  const candidate = await getRegistrationByIdForAdmin(registrationId);
  if (!candidate) {
    throw new PublicVideoHttpError(404, 'Candidat inscrit introuvable.');
  }

  let removedPath: string | null = null;

  await withSiteSettingWriteLock('publishedVideos', async () => {
    const raw = await readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    );
    const currentMap = normalizePublishedVideosMap(raw);
    const prev = currentMap[candidate.id];
    if (!prev) return;

    removedPath =
      videoSlot === 1
        ? prev.publicVideo1?.storagePath || null
        : prev.publicVideo2?.storagePath || null;

    const nextV1 = videoSlot === 1 ? null : prev.publicVideo1 || null;
    const nextV2 = videoSlot === 2 ? null : prev.publicVideo2 || null;

    const nextMap = { ...currentMap };
    if (!nextV1 && !nextV2 && !prev.submissionId) {
      delete nextMap[candidate.id];
    } else {
      nextMap[candidate.id] = {
        ...prev,
        publicVideo1: nextV1,
        publicVideo2: nextV2,
        published: Boolean(nextV1 || nextV2) ? prev.published : false,
        updatedAt: new Date().toISOString(),
      };
    }
    await persistSiteSettingValue('publishedVideos', nextMap);
  });

  if (removedPath) {
    await deleteStoredFileIfExists(removedPath);
  }

  return getAdminPublicShowcaseForCandidate(candidate.id);
}

export async function setCandidatePublicPublication(input: {
  registrationId: string;
  published: boolean;
}): Promise<AdminPublicShowcaseItem> {
  const candidate = await getRegistrationByIdForAdmin(input.registrationId);
  if (!candidate) {
    throw new PublicVideoHttpError(404, 'Candidat inscrit introuvable.');
  }

  const progression = await getCandidateProgressionForRegistration(candidate.id);
  if (input.published && progression?.decision === 'eliminated') {
    throw new PublicVideoHttpError(
      400,
      'Ce candidat a été déclaré non admis : ses vidéos ne peuvent pas être mises en ligne.',
    );
  }

  await withSiteSettingWriteLock('publishedVideos', async () => {
    const raw = await readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    );
    const currentMap = normalizePublishedVideosMap(raw);
    const prev = currentMap[candidate.id];
    const hasPublicSlots = Boolean(prev?.publicVideo1 || prev?.publicVideo2);

    if (input.published && !hasPublicSlots && !prev?.submissionId) {
      throw new PublicVideoHttpError(
        400,
        'Importez d’abord au moins une vidéo (Vidéo 1 ou Vidéo 2) pour ce candidat avant de mettre en ligne.',
      );
    }

    if (!prev) {
      throw new PublicVideoHttpError(
        400,
        'Importez d’abord au moins une vidéo (Vidéo 1 ou Vidéo 2) pour ce candidat.',
      );
    }

    const nowIso = new Date().toISOString();
    const entry: PublishedCandidateVideoEntry = {
      ...prev,
      published: Boolean(input.published),
      publishedAt: input.published ? prev.publishedAt || nowIso : prev.publishedAt || nowIso,
      updatedAt: nowIso,
    };

    await persistSiteSettingValue('publishedVideos', {
      ...currentMap,
      [candidate.id]: entry,
    });
  });

  return getAdminPublicShowcaseForCandidate(candidate.id);
}

function hasViewerVoted(
  hashes: string[],
  identity: PublicVisitorIdentity | null,
): boolean {
  if (!identity) return false;
  if (hashes.includes(identity.cookieHash)) return true;
  if (identity.clientKeyHash && hashes.includes(identity.clientKeyHash)) return true;
  return false;
}

async function buildPublicItemForEntry(params: {
  entry: PublishedCandidateVideoEntry;
  registration: Awaited<
    ReturnType<typeof fetchAllRegistrationsAndPhases>
  >['registrations'][number];
  phase:
    | Awaited<ReturnType<typeof fetchAllRegistrationsAndPhases>>['phases'][number]
    | undefined;
  submissionRow:
    | Awaited<ReturnType<typeof fetchAllSubmissionsWithRelations>>[number]
    | undefined;
  engagement: CandidateEngagementRecord;
  identity: PublicVisitorIdentity | null;
}): Promise<PublicCandidateVideoItem | null> {
  const { entry, registration, phase, submissionRow, engagement, identity } = params;
  const bundle = submissionRow ? extractSubmissionBundle(submissionRow.submission) : null;

  const rawVideo1 = entry.publicVideo1 ?? bundle?.video1 ?? null;
  const rawVideo2 = entry.publicVideo2 ?? bundle?.video2 ?? null;

  const [stream1, stream2] = await Promise.all([
    createPublicVideoStreamUrl(rawVideo1),
    createPublicVideoStreamUrl(rawVideo2),
  ]);

  const video1: PublicVideoSlotPlayable | null =
    rawVideo1 && stream1
      ? {
          slot: 1,
          title: 'Vidéo 1 — Épreuve 1',
          mimeType: rawVideo1.mimeType,
          sizeBytes: rawVideo1.sizeBytes,
          streamUrl: stream1,
        }
      : null;

  const video2: PublicVideoSlotPlayable | null =
    rawVideo2 && stream2
      ? {
          slot: 2,
          title: 'Vidéo 2 — Épreuve 2',
          mimeType: rawVideo2.mimeType,
          sizeBytes: rawVideo2.sizeBytes,
          streamUrl: stream2,
        }
      : null;

  if (!video1 && !video2) return null;

  const viewerReactions = VALID_REACTIONS.filter((kind) =>
    hasViewerVoted(engagement.reactionVoterHashes[kind] || [], identity),
  );

  return {
    registrationId: registration.id,
    submissionId: submissionRow?.submission.id || entry.submissionId || null,
    referenceCode: registration.referenceCode,
    shortCode: entry.shortCode,
    shortPath: `/v/${entry.shortCode}`,
    candidateName: `${registration.firstName} ${registration.lastName}`,
    department: registration.department,
    studyLevel: registration.studyLevel,
    phaseId: phase?.id || entry.phaseId || 'phase-1',
    phaseNumber: phase ? String(phase.number).padStart(2, '0') : '01',
    phaseTitle: phase?.title || 'La Plume',
    publishedAt: entry.publishedAt,
    video1,
    video2,
    heartsCount: engagement.heartsCount,
    reactions: engagement.reactions,
    comments: engagement.comments,
    viewerHasHearted: hasViewerVoted(engagement.heartVoterHashes, identity),
    viewerReactions,
  };
}

export async function listPublicCandidateVideos(
  identity: PublicVisitorIdentity | null,
  filters?: {
    phaseId?: string;
    q?: string;
    sort?: 'recent' | 'hearts' | 'reactions';
  },
): Promise<{
  items: PublicCandidateVideoItem[];
  totalPublished: number;
}> {
  const [rawPublished, rawEngagement, regAndPhases, allRows, progressions] =
    await Promise.all([
      readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
        'publishedVideos',
        {},
      ),
      readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
        'videoEngagement',
        {},
      ),
      fetchAllRegistrationsAndPhases(),
      fetchAllSubmissionsWithRelations().catch(() => []),
      getCandidateProgressionsMap(),
    ]);

  const publishedMap = normalizePublishedVideosMap(rawPublished);
  const engagementMap = normalizeEngagementMap(rawEngagement);
  const regById = new Map(regAndPhases.registrations.map((r) => [r.id, r]));
  const phaseById = new Map(regAndPhases.phases.map((p) => [p.id, p]));
  const rowBySubmissionId = new Map(allRows.map((r) => [r.submission.id, r]));

  const activeEntries = Object.values(publishedMap).filter((entry) => {
    if (!entry.published) return false;
    if (progressions[entry.registrationId]?.decision === 'eliminated') return false;
    if (!regById.has(entry.registrationId)) return false;
    const hasPublicVideos = Boolean(entry.publicVideo1 || entry.publicVideo2);
    const hasSubmissionRow = Boolean(
      entry.submissionId && rowBySubmissionId.has(entry.submissionId),
    );
    return hasPublicVideos || hasSubmissionRow;
  });

  const built = (
    await Promise.all(
      activeEntries.map((entry) => {
        const registration = regById.get(entry.registrationId)!;
        const submissionRow = entry.submissionId
          ? rowBySubmissionId.get(entry.submissionId)
          : undefined;
        const phase =
          phaseById.get(entry.phaseId) ||
          submissionRow?.phase ||
          phaseById.get(progressions[entry.registrationId]?.currentPhaseId || 'phase-1') ||
          regAndPhases.phases[0];
        const engagement =
          engagementMap[entry.registrationId] ||
          normalizeEngagementRecord(entry.registrationId, null);
        return buildPublicItemForEntry({
          entry,
          registration,
          phase,
          submissionRow,
          engagement,
          identity,
        });
      }),
    )
  ).filter((item): item is PublicCandidateVideoItem => Boolean(item));

  const totalPublished = built.length;
  let filtered = built;

  if (filters?.phaseId && filters.phaseId !== 'all') {
    filtered = filtered.filter((item) => item.phaseId === filters.phaseId);
  }

  if (filters?.q && filters.q.trim()) {
    const q = filters.q.trim().toLowerCase();
    filtered = filtered.filter(
      (item) =>
        item.candidateName.toLowerCase().includes(q) ||
        item.department.toLowerCase().includes(q) ||
        item.shortCode.toLowerCase().includes(q) ||
        item.referenceCode.toLowerCase().includes(q),
    );
  }

  const sortMode = filters?.sort || 'recent';
  filtered.sort((a, b) => {
    if (sortMode === 'hearts') {
      if (b.heartsCount !== a.heartsCount) return b.heartsCount - a.heartsCount;
    } else if (sortMode === 'reactions') {
      const totalA =
        a.heartsCount +
        a.reactions.bravo +
        a.reactions.eloquent +
        a.reactions.inspirant +
        a.reactions.coup_de_coeur;
      const totalB =
        b.heartsCount +
        b.reactions.bravo +
        b.reactions.eloquent +
        b.reactions.inspirant +
        b.reactions.coup_de_coeur;
      if (totalB !== totalA) return totalB - totalA;
    }
    return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
  });

  return { items: filtered, totalPublished };
}

export async function getPublicCandidateVideoByCode(
  rawCode: string,
  identity: PublicVisitorIdentity | null,
): Promise<PublicCandidateVideoItem> {
  const cleanCode = decodeURIComponent((rawCode || '').trim()).toLowerCase();
  if (!cleanCode) {
    throw new PublicVideoHttpError(400, 'Code candidat manquant.');
  }

  const [rawPublished, rawEngagement, regAndPhases, allRows, progressions] =
    await Promise.all([
      readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
        'publishedVideos',
        {},
      ),
      readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
        'videoEngagement',
        {},
      ),
      fetchAllRegistrationsAndPhases(),
      fetchAllSubmissionsWithRelations().catch(() => []),
      getCandidateProgressionsMap(),
    ]);

  const publishedMap = normalizePublishedVideosMap(rawPublished);
  const engagementMap = normalizeEngagementMap(rawEngagement);
  const regById = new Map(regAndPhases.registrations.map((r) => [r.id, r]));
  const phaseById = new Map(regAndPhases.phases.map((p) => [p.id, p]));
  const rowBySubmissionId = new Map(allRows.map((r) => [r.submission.id, r]));

  const matchEntry = Object.values(publishedMap).find((entry) => {
    if (!entry.published) return false;
    if (progressions[entry.registrationId]?.decision === 'eliminated') return false;
    const reg = regById.get(entry.registrationId);
    if (!reg) return false;
    const hasPublicVideos = Boolean(entry.publicVideo1 || entry.publicVideo2);
    const hasSubmissionRow = Boolean(
      entry.submissionId && rowBySubmissionId.has(entry.submissionId),
    );
    if (!hasPublicVideos && !hasSubmissionRow) return false;
    const shortMatch = entry.shortCode.toLowerCase() === cleanCode;
    const refMatch = reg.referenceCode.toLowerCase() === cleanCode;
    return shortMatch || refMatch;
  });

  if (!matchEntry) {
    throw new PublicVideoHttpError(
      404,
      'Aucune prestation vidéo publiée ne correspond à ce lien.',
    );
  }

  const registration = regById.get(matchEntry.registrationId)!;
  const submissionRow = matchEntry.submissionId
    ? rowBySubmissionId.get(matchEntry.submissionId)
    : undefined;
  const phase =
    phaseById.get(matchEntry.phaseId) ||
    submissionRow?.phase ||
    phaseById.get(progressions[matchEntry.registrationId]?.currentPhaseId || 'phase-1') ||
    regAndPhases.phases[0];
  const engagement =
    engagementMap[matchEntry.registrationId] ||
    normalizeEngagementRecord(matchEntry.registrationId, null);

  const built = await buildPublicItemForEntry({
    entry: matchEntry,
    registration,
    phase,
    submissionRow,
    engagement,
    identity,
  });

  if (!built) {
    throw new PublicVideoHttpError(
      404,
      'Les vidéos de ce candidat ne sont plus disponibles.',
    );
  }

  return built;
}

async function assertCandidateCurrentlyPublished(registrationId: string): Promise<void> {
  const [rawPublished, progression] = await Promise.all([
    readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    ),
    getCandidateProgressionForRegistration(registrationId),
  ]);

  if (progression?.decision === 'eliminated') {
    throw new PublicVideoHttpError(404, 'Ce candidat n’est plus affiché en galerie publique.');
  }

  const publishedMap = normalizePublishedVideosMap(rawPublished);
  const entry = publishedMap[registrationId];
  if (!entry || !entry.published) {
    throw new PublicVideoHttpError(
      404,
      'Les vidéos de ce candidat ne sont pas encore publiées.',
    );
  }
}

export async function recordPublicHeart(
  registrationId: string,
  identity: PublicVisitorIdentity,
): Promise<{
  heartsCount: number;
  viewerHasHearted: boolean;
}> {
  await assertCandidateCurrentlyPublished(registrationId);

  return withSiteSettingWriteLock('videoEngagement', async () => {
    const raw = await readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    );
    const map = normalizeEngagementMap(raw);
    const current = map[registrationId] || normalizeEngagementRecord(registrationId, null);

    if (hasViewerVoted(current.heartVoterHashes, identity)) {
      throw new PublicVideoHttpError(
        409,
        'Vous avez déjà envoyé votre cœur à ce candidat (1 cœur maximum par personne).',
        true,
      );
    }

    const nextHashes = [...current.heartVoterHashes, identity.cookieHash];
    if (identity.clientKeyHash && identity.clientKeyHash !== identity.cookieHash) {
      nextHashes.push(identity.clientKeyHash);
    }

    const updated: CandidateEngagementRecord = {
      ...current,
      heartsCount: current.heartsCount + 1,
      heartVoterHashes: nextHashes.slice(-5000),
      updatedAt: new Date().toISOString(),
    };

    await persistSiteSettingValue('videoEngagement', {
      ...map,
      [registrationId]: updated,
    });

    return {
      heartsCount: updated.heartsCount,
      viewerHasHearted: true,
    };
  });
}

export async function recordPublicReaction(
  registrationId: string,
  rawReaction: string,
  identity: PublicVisitorIdentity,
): Promise<{
  reactions: Record<PublicReactionKind, number>;
  viewerReactions: PublicReactionKind[];
}> {
  if (!VALID_REACTIONS.includes(rawReaction as PublicReactionKind)) {
    throw new PublicVideoHttpError(400, 'Type de réaction invalide.');
  }
  const kind = rawReaction as PublicReactionKind;

  await assertCandidateCurrentlyPublished(registrationId);

  return withSiteSettingWriteLock('videoEngagement', async () => {
    const raw = await readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    );
    const map = normalizeEngagementMap(raw);
    const current = map[registrationId] || normalizeEngagementRecord(registrationId, null);

    const kindHashes = current.reactionVoterHashes[kind] || [];
    if (hasViewerVoted(kindHashes, identity)) {
      throw new PublicVideoHttpError(
        409,
        'Vous avez déjà enregistré cette réaction pour ce candidat.',
        true,
      );
    }

    const nextKindHashes = [...kindHashes, identity.cookieHash];
    if (identity.clientKeyHash && identity.clientKeyHash !== identity.cookieHash) {
      nextKindHashes.push(identity.clientKeyHash);
    }

    const updated: CandidateEngagementRecord = {
      ...current,
      reactions: {
        ...current.reactions,
        [kind]: (current.reactions[kind] || 0) + 1,
      },
      reactionVoterHashes: {
        ...current.reactionVoterHashes,
        [kind]: nextKindHashes.slice(-5000),
      },
      updatedAt: new Date().toISOString(),
    };

    await persistSiteSettingValue('videoEngagement', {
      ...map,
      [registrationId]: updated,
    });

    const viewerReactions = VALID_REACTIONS.filter((k) =>
      hasViewerVoted(updated.reactionVoterHashes[k] || [], identity),
    );

    return {
      reactions: updated.reactions,
      viewerReactions,
    };
  });
}

function sanitizePlainCommentText(raw: string, maxLen: number): string {
  return (raw || '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export async function addPublicComment(
  registrationId: string,
  input: { authorName: string; message: string },
  clientIp: string,
): Promise<{
  comments: PublicEncouragementComment[];
}> {
  enforcePublicEngagementRateLimit(clientIp, 'comment');
  await assertCandidateCurrentlyPublished(registrationId);

  const authorName = sanitizePlainCommentText(input.authorName, 50);
  const message = sanitizePlainCommentText(input.message, 240);

  if (authorName.length < 2) {
    throw new PublicVideoHttpError(
      400,
      'Indiquez votre prénom ou pseudo (au moins 2 caractères).',
    );
  }
  if (message.length < 3) {
    throw new PublicVideoHttpError(
      400,
      'Écrivez un message d’encouragement (au moins 3 caractères).',
    );
  }

  return withSiteSettingWriteLock('videoEngagement', async () => {
    const raw = await readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    );
    const map = normalizeEngagementMap(raw);
    const current = map[registrationId] || normalizeEngagementRecord(registrationId, null);

    const newComment: PublicEncouragementComment = {
      id: crypto.randomUUID(),
      authorName,
      message,
      createdAt: new Date().toISOString(),
    };

    const nextComments = [newComment, ...current.comments].slice(0, 40);
    const updated: CandidateEngagementRecord = {
      ...current,
      comments: nextComments,
      updatedAt: new Date().toISOString(),
    };

    await persistSiteSettingValue('videoEngagement', {
      ...map,
      [registrationId]: updated,
    });

    return { comments: nextComments };
  });
}

export async function getAdminVideoEngagementDetails(
  registrationId: string,
): Promise<{
  published: boolean;
  shortCode: string | null;
  heartsCount: number;
  reactions: Record<PublicReactionKind, number>;
  comments: PublicEncouragementComment[];
}> {
  const [rawPub, rawEng] = await Promise.all([
    readSiteSettingValue<Record<string, PublishedCandidateVideoEntry>>(
      'publishedVideos',
      {},
    ),
    readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    ),
  ]);
  const pubMap = normalizePublishedVideosMap(rawPub);
  const engMap = normalizeEngagementMap(rawEng);
  const pub = pubMap[registrationId];
  const eng = engMap[registrationId] || normalizeEngagementRecord(registrationId, null);
  return {
    published: Boolean(pub?.published),
    shortCode: pub?.shortCode || null,
    heartsCount: eng.heartsCount,
    reactions: eng.reactions,
    comments: eng.comments,
  };
}

export async function deletePublicCommentAdmin(
  registrationId: string,
  commentId: string,
): Promise<{ comments: PublicEncouragementComment[] }> {
  return withSiteSettingWriteLock('videoEngagement', async () => {
    const raw = await readSiteSettingValue<Record<string, CandidateEngagementRecord>>(
      'videoEngagement',
      {},
    );
    const map = normalizeEngagementMap(raw);
    const current = map[registrationId];
    if (!current) {
      return { comments: [] };
    }
    const nextComments = current.comments.filter((c) => c.id !== commentId);
    const updated: CandidateEngagementRecord = {
      ...current,
      comments: nextComments,
      updatedAt: new Date().toISOString(),
    };
    await persistSiteSettingValue('videoEngagement', {
      ...map,
      [registrationId]: updated,
    });
    return { comments: nextComments };
  });
}
