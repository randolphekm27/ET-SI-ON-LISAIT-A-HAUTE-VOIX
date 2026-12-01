import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isCloudSqlConfigured } from '../src/db/index.ts';
import { isSupabaseAdminConfigured } from './supabase-admin.ts';
import {
  createAnnouncementRecord,
  createNewsRecord,
  deleteRegistrationRecord,
  isAnnouncementPublic,
  isSafeHttpUrl,
  readStore,
  reconcileActiveExternalFormPhasesOnce,
  sanitizeAnnouncementForPublic,
  sanitizeNewsForPublic,
  sanitizePhaseForPublic,
  saveContactMessage,
  saveRegistration,
  updateAnnouncementRecord,
  updateCandidateProgressionRecord,
  updateContactStatusRecord,
  updateNewsRecord,
  updatePhaseRecord,
  updateSettingsRecord,
  updateSiteDisplayRecord,
  normalizeSiteDisplayConfig,
} from './store.ts';
import {
  completeCandidateSubmission,
  deleteAllStoredFilesForCandidate,
  enforceSubmissionRateLimit,
  getAdminSubmissionAccess,
  getCandidateSubmissionStatus,
  getSubmissionsPublicConfig,
  handleLocalFileUpload,
  initCandidateSubmission,
  isSubmissionHttpError,
  listAdminSubmissions,
  purgeAdminSubmissionVideo,
  resolveLocalSubmissionFile,
  resolveLocalSubmissionFileMeta,
  updateAdminSubmissionReview,
} from './submissions.ts';
import {
  addPublicComment,
  completeAdminPublicVideoUpload,
  deleteAdminPublicVideoSlot,
  deletePublicCommentAdmin,
  enforcePublicEngagementRateLimit,
  getAdminPublicShowcaseForCandidate,
  getAdminVideoEngagementDetails,
  getPublicCandidateVideoByCode,
  initAdminPublicVideoUpload,
  isPublicVideoHttpError,
  listAdminPublicShowcaseSummaries,
  listPublicCandidateVideos,
  recordPublicHeart,
  recordPublicReaction,
  resolvePublicVisitorIdentity,
  setAdminSubmissionPublication,
  setCandidatePublicPublication,
  unpublishCandidateByRegistrationId,
} from './public-videos.ts';
import type {
  CandidateAdmissionDecision,
  CompetitionPhaseId,
  DepotResourceItem,
  DepotResourceKind,
  MediaAssetKey,
  NewsArticle,
  PublicationStatus,
  RegistrationPayload,
  SiteDisplayConfig,
  SubmissionKind,
  SubmissionStatus,
} from '../src/types/competition';

const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000; // la session organisateur dure 8 heures

function getOrganizerCodes(): string[] {
  let envVal = (process.env.ORGANIZER_ACCESS_CODE || '').trim();
  if (
    (envVal.startsWith('"') && envVal.endsWith('"')) ||
    (envVal.startsWith("'") && envVal.endsWith("'"))
  ) {
    envVal = envVal.slice(1, -1).trim();
  }
  if (!envVal) return [];
  return envVal
    .split(',')
    .map((c) => c.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function isOrganizerCodeValid(inputCode: string): boolean {
  const codes = getOrganizerCodes();
  if (codes.length === 0) return false;
  if (!inputCode || typeof inputCode !== 'string') return false;
  const trimmed = inputCode.trim();
  if (!trimmed) return false;
  // Comparaison exacte (sensible à la casse), en temps constant
  return codes.some((expected) => safeEqual(trimmed, expected));
}

function getTokenSecret(): string | null {
  const codes = getOrganizerCodes();
  if (codes.length === 0) return null;
  return crypto
    .createHash('sha256')
    .update(`ucaep-session:${codes[0]}`)
    .digest('hex');
}

function createAdminToken(): string {
  const secret = getTokenSecret();
  if (!secret) {
    throw new Error('ORGANIZER_ACCESS_CODE non configuré.');
  }
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      iat: now,
      exp: now + ADMIN_SESSION_MS,
      nonce: crypto.randomBytes(8).toString('hex'),
    }),
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  const secret = getTokenSecret();
  if (!secret) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  if (sig.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: unknown;
    };
    return typeof exp === 'number' && exp > Date.now();
  } catch {
    return false;
  }
}

function requireAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
) {
  const customHeader = req.headers['x-ucaep-admin-token'];
  const customToken = Array.isArray(customHeader)
    ? customHeader[0]
    : customHeader || '';
  if (customToken.trim() && verifyAdminToken(customToken.trim())) {
    next();
    return;
  }

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';
  if (bearerToken && verifyAdminToken(bearerToken)) {
    next();
    return;
  }

  res.status(401).json({ error: 'Connexion organisateur requise.' });
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function registerApiRoutes(app: express.Express) {
  void reconcileActiveExternalFormPhasesOnce().catch(() => {});

  // Public API: Announcements (strictly published only)
  app.get('/api/announcements', async (_req, res) => {
    try {
      const store = await readStore();
      const now = new Date();
      const published = store.announcements
        .filter((a) => isAnnouncementPublic(a, now))
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
        .map(sanitizeAnnouncementForPublic);
      res.json({ announcements: published });
    } catch {
      res.status(500).json({ error: 'Impossible de charger les annonces.' });
    }
  });

  app.get('/api/announcements/:slug', async (req, res) => {
    try {
      const store = await readStore();
      const now = new Date();
      const match = store.announcements.find(
        (a) => a.slug === req.params.slug && isAnnouncementPublic(a, now),
      );
      if (!match) {
        res.status(404).json({ error: 'Annonce introuvable.' });
        return;
      }
      res.json({ announcement: sanitizeAnnouncementForPublic(match) });
    } catch {
      res.status(500).json({ error: 'Impossible de charger cette annonce.' });
    }
  });

  // Public API: Phases (strips unreleased testDetails)
  app.get('/api/phases', async (_req, res) => {
    try {
      await reconcileActiveExternalFormPhasesOnce().catch(() => {});
      const store = await readStore();
      res.json({ phases: store.phases.map(sanitizePhaseForPublic) });
    } catch {
      res.status(500).json({ error: 'Impossible de charger le parcours.' });
    }
  });

  // Public API: Site Display Configuration (Multi-page vs Phase-Focused Single Page)
  app.get('/api/site-config', async (_req, res) => {
    try {
      await reconcileActiveExternalFormPhasesOnce().catch(() => {});
      const store = await readStore();
      const rawSiteConfig = normalizeSiteDisplayConfig(store.settings?.siteDisplay);
      const siteConfig: SiteDisplayConfig = {
        ...rawSiteConfig,
        depotResources: (rawSiteConfig.depotResources || []).filter((r) => r.active),
      };
      const rawActive =
        store.phases.find((p) => p.id === siteConfig.activePhaseId) ||
        store.phases[0] ||
        null;
      const activePhase = rawActive ? sanitizePhaseForPublic(rawActive) : null;
      const now = new Date();
      const announcements = store.announcements
        .filter((a) => isAnnouncementPublic(a, now))
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
        .slice(0, 10)
        .map(sanitizeAnnouncementForPublic);

      res.json({
        siteConfig,
        activePhase,
        phasesSummary: store.phases.map((p) => ({
          id: p.id,
          number: p.number,
          title: p.title,
          format: p.format,
          statusLabel: p.statusLabel,
        })),
        announcements,
      });
    } catch {
      res.status(500).json({ error: 'Impossible de charger la configuration du site.' });
    }
  });

  // Public API: News (strictly published only)
  app.get('/api/news', async (_req, res) => {
    try {
      const store = await readStore();
      const published = store.news
        .filter((n) => n.status === 'published')
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
        .map(sanitizeNewsForPublic);
      res.json({ news: published });
    } catch {
      res.status(500).json({ error: 'Impossible de charger les actualités.' });
    }
  });

  app.get('/api/news/:slug', async (req, res) => {
    try {
      const store = await readStore();
      const match = store.news.find(
        (n) => n.slug === req.params.slug && n.status === 'published',
      );
      if (!match) {
        res.status(404).json({ error: 'Article introuvable.' });
        return;
      }
      res.json({ article: sanitizeNewsForPublic(match) });
    } catch {
      res.status(500).json({ error: 'Impossible de charger cet article.' });
    }
  });

  // Public API: Candidate Registration
  app.post('/api/registrations', async (req, res) => {
    try {
      const body = req.body as Partial<RegistrationPayload>;

      const requiredStrings: Array<[keyof RegistrationPayload, string]> = [
        ['firstName', 'Indiquez votre prénom pour continuer.'],
        ['lastName', 'Indiquez votre nom pour continuer.'],
        ['email', 'Indiquez votre adresse e-mail pour continuer.'],
        ['phone', 'Indiquez votre numéro de téléphone pour continuer.'],
        ['birthDate', 'Indiquez votre date de naissance pour continuer.'],
        ['institution', 'Précisez votre établissement pour continuer.'],
        ['department', 'Précisez votre filière ou département pour continuer.'],
        ['studyLevel', "Précisez votre niveau d'études pour continuer."],
        ['studentId', 'Indiquez votre numéro matricule pour continuer.'],
        ['motivation', 'Dites-nous en quelques mots ce qui vous donne envie de participer.'],
      ];

      for (const [key, message] of requiredStrings) {
        const val = body[key];
        if (typeof val !== 'string' || val.trim().length === 0) {
          res.status(400).json({ error: message });
          return;
        }
      }

      if (!isValidEmail(body.email || '')) {
        res.status(400).json({ error: 'Cette adresse e-mail ne semble pas correcte.' });
        return;
      }

      const phoneTrim = (body.phone || '').trim();
      if (
        phoneTrim.length < 6 ||
        phoneTrim.length > 30 ||
        !/^[0-9+() \-.]+$/.test(phoneTrim)
      ) {
        res.status(400).json({
          error: 'Indiquez un numéro de téléphone joignable valide.',
        });
        return;
      }

      if (body.firstName!.trim().length > 100 || body.lastName!.trim().length > 100) {
        res.status(400).json({
          error:
            'Le prénom ou le nom dépasse la longueur maximale autorisée (100 caractères).',
        });
        return;
      }

      if (body.studentId!.trim().length > 50) {
        res.status(400).json({
          error: 'Le numéro matricule ne doit pas dépasser 50 caractères.',
        });
        return;
      }

      if (
        body.institution!.trim().length > 150 ||
        body.department!.trim().length > 150
      ) {
        res.status(400).json({
          error: "L'établissement ou la filière dépasse la longueur maximale autorisée.",
        });
        return;
      }

      if ((body.motivation || '').trim().length < 25) {
        res.status(400).json({
          error: 'Dites-nous en au moins 25 caractères ce qui vous donne envie de participer.',
        });
        return;
      }

      if ((body.motivation || '').trim().length > 2500) {
        res.status(400).json({
          error: 'Le texte de motivation ne doit pas dépasser 2500 caractères.',
        });
        return;
      }

      if (body.acceptRules !== true) {
        res.status(400).json({
          error: "Cochez la case d'accord pour valider votre inscription.",
        });
        return;
      }

      const payload: RegistrationPayload = {
        firstName: body.firstName!.trim(),
        lastName: body.lastName!.trim(),
        email: body.email!.trim(),
        phone: body.phone!.trim(),
        birthDate: body.birthDate!.trim(),
        gender:
          body.gender === 'Féminin' || body.gender === 'Masculin'
            ? body.gender
            : 'Préfère ne pas préciser',
        institution: body.institution!.trim(),
        department: body.department!.trim(),
        studyLevel: body.studyLevel!.trim(),
        studentId: body.studentId!.trim(),
        motivation: body.motivation!.trim(),
        readingExperience: (body.readingExperience || '').trim(),
        acceptRules: true,
      };

      const saved = await saveRegistration(payload);
      res.status(201).json({
        saved: true,
        referenceCode: saved.referenceCode,
        candidateName: `${saved.firstName} ${saved.lastName}`,
        department: saved.department,
        studyLevel: saved.studyLevel,
        createdAt: saved.createdAt,
        syncedToGoogleSheets: saved.syncedToGoogleSheets,
        syncTarget: saved.syncTarget,
      });
    } catch (error) {
      const err = error as Error & { statusCode?: number };
      if (err.statusCode === 409) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err.statusCode === 503) {
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error:
          err.message ||
          "L'envoi de votre inscription n'a pas abouti. Rien n'a été enregistré, merci de réessayer.",
      });
    }
  });

  // Public API: Contact form
  app.post('/api/contact', async (req, res) => {
    try {
      const { name, email, subject, message } = req.body as Record<string, string>;
      if (!name?.trim() || !email?.trim() || !subject?.trim() || !message?.trim()) {
        res.status(400).json({ error: 'Merci de remplir tous les champs.' });
        return;
      }
      if (!isValidEmail(email)) {
        res.status(400).json({ error: 'Cette adresse e-mail ne semble pas correcte.' });
        return;
      }
      if (name.trim().length > 100) {
        res.status(400).json({ error: 'Le nom ne doit pas dépasser 100 caractères.' });
        return;
      }
      if (subject.trim().length > 150) {
        res.status(400).json({ error: "L'objet ne doit pas dépasser 150 caractères." });
        return;
      }
      if (message.trim().length > 3000) {
        res.status(400).json({ error: 'Le message ne doit pas dépasser 3000 caractères.' });
        return;
      }

      const saved = await saveContactMessage({
        name: name.trim(),
        email: email.trim(),
        subject: subject.trim(),
        message: message.trim(),
      });
      res.status(201).json({ saved: true, id: saved.id });
    } catch (error) {
      const err = error as Error & { statusCode?: number };
      if (err.statusCode === 503) {
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error:
          err.message ||
          "Votre message n'a pas pu être envoyé pour le moment. Réessayez dans un instant.",
      });
    }
  });

  // Public API: Candidate Submissions (direct-to-storage signed upload & text submission)
  const extractClientIp = (req: express.Request): string => {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    return req.ip || 'unknown';
  };

  // Public API: Candidate difficulty report from /depot
  const SUPPORT_CATEGORY_LABELS: Record<string, string> = {
    connexion: 'Connexion / Code UCAEP',
    textes: 'Dépôt des textes',
    video_compression: 'Vidéo > 100 Mo / Compression',
    video_upload: 'Envoi ou lecture des vidéos (Vidéo 1 / Vidéo 2)',
    google_form: 'Envoi ou lecture des vidéos',
    autre: 'Autre difficulté',
  };

  app.post('/api/depot/support', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        name?: string;
        email?: string;
        referenceCode?: string;
        phaseId?: string;
        category?: string;
        message?: string;
      };

      enforceSubmissionRateLimit(extractClientIp(req), body.referenceCode);

      const cleanName = (body.name || '').trim();
      const cleanEmail = (body.email || '').trim();
      const cleanRef = (body.referenceCode || '').trim().slice(0, 40);
      const cleanPhaseId = ['phase-1', 'phase-2', 'phase-3'].includes(
        (body.phaseId || '').trim(),
      )
        ? (body.phaseId || '').trim()
        : '';
      const rawCategory = (body.category || '').trim();
      const categoryLabel = SUPPORT_CATEGORY_LABELS[rawCategory];
      const cleanMessage = (body.message || '').trim();

      if (cleanName.length < 2 || cleanName.length > 100) {
        res.status(400).json({
          error: 'Indiquez votre nom complet (entre 2 et 100 caractères).',
        });
        return;
      }
      if (!isValidEmail(cleanEmail)) {
        res.status(400).json({ error: 'Cette adresse e-mail ne semble pas correcte.' });
        return;
      }
      if (!categoryLabel) {
        res.status(400).json({
          error: 'Sélectionnez la nature de la difficulté rencontrée.',
        });
        return;
      }
      if (cleanMessage.length < 10 || cleanMessage.length > 2600) {
        res.status(400).json({
          error:
            'Décrivez votre difficulté en au moins 10 caractères (maximum 2600 caractères).',
        });
        return;
      }

      const subject = `[Difficulté Dépôt · ${categoryLabel}]`.slice(0, 150);
      const metaParts = [`Catégorie : ${categoryLabel}`];
      if (cleanRef) metaParts.push(`Code UCAEP : ${cleanRef}`);
      if (cleanPhaseId) {
        metaParts.push(
          `Phase : ${
            cleanPhaseId === 'phase-1'
              ? 'Phase 01 — La Plume'
              : cleanPhaseId === 'phase-2'
                ? 'Phase 02 — La Connaissance'
                : 'Phase 03 — La Finale'
          }`,
        );
      }

      const fullMessage = `${metaParts.join(' · ')}\n\n${cleanMessage}`.slice(0, 3000);

      const saved = await saveContactMessage({
        name: cleanName,
        email: cleanEmail,
        subject,
        message: fullMessage,
      });

      res.status(201).json({ saved: true, id: saved.id });
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const err = error as Error & { statusCode?: number };
      if (err.statusCode === 503) {
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error:
          err.message ||
          "Votre signalement n'a pas pu être transmis pour le moment. Réessayez dans un instant.",
      });
    }
  });

  app.get('/api/submissions/config', (_req, res) => {
    res.json(getSubmissionsPublicConfig());
  });

  app.post(
    '/api/submissions/local-upload',
    express.raw({ type: '*/*', limit: '105mb' }),
    async (req, res) => {
      try {
        const headerToken = req.headers['x-upload-token'];
        const token = Array.isArray(headerToken)
          ? headerToken[0] || ''
          : headerToken || '';
        const bodyBuffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(req.body || '');
        const result = await handleLocalFileUpload(token, bodyBuffer);
        res.status(200).json(result);
      } catch (error) {
        if (isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({ error: 'Échec de réception du fichier sur le serveur.' });
      }
    },
  );

  app.get('/api/submissions/local-file', async (req, res) => {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      const file = await resolveLocalSubmissionFile(token);
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${file.fileName.replace(/"/g, '')}"`,
      );
      res.send(file.buffer);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de charger ce fichier.' });
    }
  });

  app.post('/api/submissions/status', async (req, res) => {
    try {
      const { referenceCode, email } = (req.body || {}) as {
        referenceCode?: string;
        email?: string;
      };
      enforceSubmissionRateLimit(extractClientIp(req), referenceCode);
      await reconcileActiveExternalFormPhasesOnce().catch(() => {});
      const result = await getCandidateSubmissionStatus({
        referenceCode: referenceCode || '',
        email: email || '',
      });
      res.json(result);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const err = error as Error;
      console.error('[POST /api/submissions/status]', err?.message || error);
      res.status(500).json({
        error: err?.message || 'Impossible de vérifier votre dossier pour le moment.',
      });
    }
  });

  app.post('/api/submissions/init', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        referenceCode?: string;
        email?: string;
        phaseId?: string;
        kind?: SubmissionKind;
        textSlot?: number;
        videoSlot?: number;
        fileName?: string;
        mimeType?: string;
        sizeBytes?: number;
      };
      enforceSubmissionRateLimit(extractClientIp(req), body.referenceCode);
      const textSlot =
        body.textSlot === 1 || body.textSlot === 2 ? body.textSlot : undefined;
      const videoSlot =
        body.videoSlot === 1 || body.videoSlot === 2 ? body.videoSlot : undefined;
      const result = await initCandidateSubmission({
        referenceCode: body.referenceCode || '',
        email: body.email || '',
        phaseId: body.phaseId || '',
        kind: body.kind || 'file',
        textSlot,
        videoSlot,
        fileName: body.fileName,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
      });
      res.json(result);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const err = error as Error;
      console.error('[POST /api/submissions/init]', err?.message || error);
      res.status(500).json({
        error: err?.message || 'Impossible de préparer votre dépôt pour le moment.',
      });
    }
  });

  app.post('/api/submissions/complete', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        referenceCode?: string;
        email?: string;
        phaseId?: string;
        kind?: SubmissionKind;
        textSlot?: number;
        videoSlot?: number;
        storagePath?: string;
        fileName?: string;
        mimeType?: string;
        sizeBytes?: number;
        textContent?: string;
      };
      enforceSubmissionRateLimit(extractClientIp(req), body.referenceCode);
      const textSlot =
        body.textSlot === 1 || body.textSlot === 2 ? body.textSlot : undefined;
      const videoSlot =
        body.videoSlot === 1 || body.videoSlot === 2 ? body.videoSlot : undefined;
      const submission = await completeCandidateSubmission({
        referenceCode: body.referenceCode || '',
        email: body.email || '',
        phaseId: body.phaseId || '',
        kind: body.kind || 'file',
        textSlot,
        videoSlot,
        storagePath: body.storagePath,
        fileName: body.fileName,
        mimeType: body.mimeType,
        sizeBytes: body.sizeBytes,
        textContent: body.textContent,
      });
      res.status(201).json({ ok: true, submission });
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const err = error as Error;
      console.error('[POST /api/submissions/complete]', err?.message || error);
      res.status(500).json({
        error: err?.message || "Impossible d'enregistrer votre dépôt pour le moment.",
      });
    }
  });

  // Public API: Candidate Video Showcase, Short Link Resolution & Engagement
  app.get('/api/public/videos', async (req, res) => {
    try {
      const identity = resolvePublicVisitorIdentity(req, res);
      const phaseId = typeof req.query.phaseId === 'string' ? req.query.phaseId : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const rawSort = typeof req.query.sort === 'string' ? req.query.sort : 'recent';
      const sort =
        rawSort === 'hearts' || rawSort === 'reactions' ? rawSort : 'recent';
      const result = await listPublicCandidateVideos(identity, { phaseId, q, sort });
      res.json(result);
    } catch (error) {
      if (isPublicVideoHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de charger les vidéos publiées.' });
    }
  });

  app.get('/api/public/video-file', async (req, res) => {
    try {
      const token = typeof req.query.token === 'string' ? req.query.token : '';
      const meta = await resolveLocalSubmissionFileMeta(token, [
        'public-video-stream',
        'local-download',
      ]);
      const totalSize = meta.sizeBytes;
      const rangeHeader = req.headers.range;

      res.setHeader('Content-Type', meta.mimeType);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=1800');

      if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
        const [rawStart, rawEnd] = rangeHeader
          .trim()
          .replace(/^bytes=/i, '')
          .split('-');
        const start = rawStart ? parseInt(rawStart, 10) : 0;
        const end = rawEnd ? Math.min(parseInt(rawEnd, 10), totalSize - 1) : totalSize - 1;

        if (
          Number.isNaN(start) ||
          Number.isNaN(end) ||
          start < 0 ||
          start >= totalSize ||
          start > end
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }

        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(chunkSize));
        fs.createReadStream(meta.diskPath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(totalSize));
      fs.createReadStream(meta.diskPath).pipe(res);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de lire cette vidéo.' });
    }
  });

  app.get('/api/public/videos/:code', async (req, res) => {
    try {
      const identity = resolvePublicVisitorIdentity(req, res);
      const item = await getPublicCandidateVideoByCode(String(req.params.code), identity);
      res.json({ item });
    } catch (error) {
      if (isPublicVideoHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de charger cette prestation vidéo.' });
    }
  });

  app.post('/api/public/videos/:registrationId/heart', async (req, res) => {
    try {
      enforcePublicEngagementRateLimit(extractClientIp(req), 'vote');
      const identity = resolvePublicVisitorIdentity(req, res);
      const result = await recordPublicHeart(
        String(req.params.registrationId),
        identity,
      );
      res.json(result);
    } catch (error) {
      if (isPublicVideoHttpError(error)) {
        res.status(error.statusCode).json({
          error: error.message,
          alreadyVoted: Boolean(error.alreadyVoted),
        });
        return;
      }
      res.status(500).json({ error: 'Impossible d’enregistrer votre cœur pour le moment.' });
    }
  });

  app.post('/api/public/videos/:registrationId/react', async (req, res) => {
    try {
      enforcePublicEngagementRateLimit(extractClientIp(req), 'vote');
      const identity = resolvePublicVisitorIdentity(req, res);
      const reaction =
        typeof (req.body as { reaction?: unknown })?.reaction === 'string'
          ? (req.body as { reaction: string }).reaction
          : '';
      const result = await recordPublicReaction(
        String(req.params.registrationId),
        reaction,
        identity,
      );
      res.json(result);
    } catch (error) {
      if (isPublicVideoHttpError(error)) {
        res.status(error.statusCode).json({
          error: error.message,
          alreadyVoted: Boolean(error.alreadyVoted),
        });
        return;
      }
      res.status(500).json({
        error: 'Impossible d’enregistrer votre réaction pour le moment.',
      });
    }
  });

  app.post('/api/public/videos/:registrationId/comment', async (req, res) => {
    try {
      const body = (req.body || {}) as { authorName?: string; message?: string };
      const result = await addPublicComment(
        String(req.params.registrationId),
        {
          authorName: typeof body.authorName === 'string' ? body.authorName : '',
          message: typeof body.message === 'string' ? body.message : '',
        },
        extractClientIp(req),
      );
      res.status(201).json(result);
    } catch (error) {
      if (isPublicVideoHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({
        error: 'Impossible de publier votre encouragement pour le moment.',
      });
    }
  });

  // Organizer CMS Auth (access code)
  app.post('/api/admin/auth', (req, res) => {
    const configuredCodes = getOrganizerCodes();
    if (configuredCodes.length === 0) {
      res.status(503).json({
        error:
          "Le code d'accès organisateur n'est pas configuré sur le serveur (ORGANIZER_ACCESS_CODE manquant).",
      });
      return;
    }
    const { code } = (req.body || {}) as { code?: string };
    if (!code || !isOrganizerCodeValid(code)) {
      res.status(401).json({ error: "Ce code d'accès ne correspond pas." });
      return;
    }
    res.json({ token: createAdminToken() });
  });

  // Organizer CMS State
  app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    try {
      const dbConfigured = isCloudSqlConfigured() || isSupabaseAdminConfigured();
      const store = await readStore();
      res.json({
        databaseConnected: dbConfigured,
        announcements: store.announcements,
        phases: store.phases,
        news: store.news,
        registrations: store.registrations,
        contacts: store.contacts,
        settings: {
          googleAppsScriptUrl: store.settings.googleAppsScriptUrl,
          siteDisplay: normalizeSiteDisplayConfig(store.settings.siteDisplay),
        },
      });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || 'Impossible de charger les données.' });
    }
  });

  // Organizer CMS: Create Announcement
  app.post('/api/admin/announcements', requireAdmin, async (req, res) => {
    try {
      const { title, excerpt, content, category, status, scheduledAt, imageKey } =
        req.body as {
          title?: string;
          excerpt?: string;
          content?: string;
          category?: string;
          status?: PublicationStatus;
          scheduledAt?: string;
          imageKey?: MediaAssetKey;
        };

      if (!title?.trim() || !excerpt?.trim() || !content?.trim()) {
        res.status(400).json({ error: 'Titre, extrait et contenu sont obligatoires.' });
        return;
      }

      const created = await createAnnouncementRecord({
        title,
        excerpt,
        content,
        category,
        status,
        scheduledAt,
        imageKey,
      });

      res.status(201).json({ announcement: created });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || "Impossible d'enregistrer l'annonce." });
    }
  });

  // Organizer CMS: Update Announcement Status or Content
  app.patch('/api/admin/announcements/:id', requireAdmin, async (req, res) => {
    try {
      const updated = await updateAnnouncementRecord(String(req.params.id), {
        title: req.body.title,
        excerpt: req.body.excerpt,
        content: req.body.content,
        category: req.body.category,
        status: req.body.status,
        scheduledAt: req.body.scheduledAt,
      });
      if (!updated) {
        res.status(404).json({ error: 'Annonce introuvable.' });
        return;
      }
      res.json({ announcement: updated });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || 'Mise à jour impossible.' });
    }
  });

  // Organizer CMS: Update Phase Reveal, Information & Submissions Settings
  app.patch('/api/admin/phases/:id', requireAdmin, async (req, res) => {
    try {
      const statusLabel = req.body.statusLabel;
      const derivedSubmissionsOpen =
        req.body.submissionsOpen !== undefined
          ? req.body.submissionsOpen
          : statusLabel === 'Clôturée' || statusLabel === 'Verrouillée'
            ? false
            : undefined;
      const updated = await updatePhaseRecord(String(req.params.id), {
        title: req.body.title,
        shortDescription: req.body.shortDescription,
        statusLabel,
        isRevealed: req.body.isRevealed,
        submissionsOpen: derivedSubmissionsOpen,
        submissionDeadline: req.body.submissionDeadline,
        testDetails: req.body.testDetails,
      });
      if (!updated) {
        res.status(404).json({ error: 'Phase introuvable.' });
        return;
      }
      res.json({ phase: updated });
    } catch (error) {
      const err = error as Error & { statusCode?: number };
      res
        .status(err.statusCode || 500)
        .json({ error: err.message || 'Mise à jour impossible.' });
    }
  });

  // Organizer CMS: Candidate Submissions List, Signed Download URL & Review
  app.get('/api/admin/submissions', requireAdmin, async (req, res) => {
    try {
      const phaseId =
        typeof req.query.phaseId === 'string' ? req.query.phaseId : undefined;
      const status =
        typeof req.query.status === 'string' ? req.query.status : undefined;
      const result = await listAdminSubmissions({ phaseId, status });
      res.json(result);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de charger les dépôts.' });
    }
  });

  app.get('/api/admin/submissions/:id/download', requireAdmin, async (req, res) => {
    try {
      const access = await getAdminSubmissionAccess(String(req.params.id));
      res.json(access);
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Impossible de préparer la lecture du dépôt.' });
    }
  });

  app.patch('/api/admin/submissions/:id', requireAdmin, async (req, res) => {
    try {
      const { status, organizerNote, textSlot, videoSlot } = (req.body || {}) as {
        status?: SubmissionStatus;
        organizerNote?: string;
        textSlot?: number;
        videoSlot?: number;
      };
      const normalizedTextSlot =
        textSlot === 1 || textSlot === 2 ? textSlot : undefined;
      const normalizedVideoSlot =
        videoSlot === 1 || videoSlot === 2 ? videoSlot : undefined;
      const updated = await updateAdminSubmissionReview(String(req.params.id), {
        status,
        organizerNote,
        textSlot: normalizedTextSlot,
        videoSlot: normalizedVideoSlot,
      });
      res.json({ submission: updated });
    } catch (error) {
      if (isSubmissionHttpError(error)) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Mise à jour du dépôt impossible.' });
    }
  });

  app.delete(
    '/api/admin/submissions/:id/video/:slot',
    requireAdmin,
    async (req, res) => {
      try {
        const slotNum = Number(req.params.slot);
        if (slotNum !== 1 && slotNum !== 2) {
          res.status(400).json({ error: 'Emplacement vidéo invalide (1 ou 2 requis).' });
          return;
        }
        const result = await purgeAdminSubmissionVideo(
          String(req.params.id),
          slotNum as 1 | 2,
        );
        res.json({ ok: true, ...result });
      } catch (error) {
        if (isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de supprimer ce fichier vidéo pour le moment.',
        });
      }
    },
  );

  // Organizer CMS: Standalone Public Showcase Video Upload & Publication (preserves original candidate submissions)
  app.get(
    '/api/admin/public-videos/showcase',
    requireAdmin,
    async (_req, res) => {
      try {
        const summary = await listAdminPublicShowcaseSummaries();
        res.json(summary);
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de charger les vidéos publiques des candidats.',
        });
      }
    },
  );

  app.get(
    '/api/admin/public-videos/showcase/:registrationId',
    requireAdmin,
    async (req, res) => {
      try {
        const showcase = await getAdminPublicShowcaseForCandidate(
          String(req.params.registrationId),
        );
        res.json({ showcase });
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de charger la fiche vidéo publique de ce candidat.',
        });
      }
    },
  );

  app.post(
    '/api/admin/public-videos/upload-init',
    requireAdmin,
    async (req, res) => {
      try {
        const body = (req.body || {}) as {
          registrationId?: string;
          videoSlot?: number;
          fileName?: string;
          mimeType?: string;
          sizeBytes?: number;
        };
        const result = await initAdminPublicVideoUpload({
          registrationId:
            typeof body.registrationId === 'string' ? body.registrationId : '',
          videoSlot: body.videoSlot === 2 ? 2 : 1,
          fileName: typeof body.fileName === 'string' ? body.fileName : '',
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
          sizeBytes: Number(body.sizeBytes || 0),
        });
        res.json(result);
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: "Impossible de préparer l'import vidéo pour ce candidat.",
        });
      }
    },
  );

  app.post(
    '/api/admin/public-videos/upload-complete',
    requireAdmin,
    async (req, res) => {
      try {
        const body = (req.body || {}) as {
          registrationId?: string;
          videoSlot?: number;
          storagePath?: string;
          fileName?: string;
          mimeType?: string;
          sizeBytes?: number;
        };
        const showcase = await completeAdminPublicVideoUpload({
          registrationId:
            typeof body.registrationId === 'string' ? body.registrationId : '',
          videoSlot: body.videoSlot === 2 ? 2 : 1,
          storagePath: typeof body.storagePath === 'string' ? body.storagePath : '',
          fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
          mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
          sizeBytes: typeof body.sizeBytes === 'number' ? body.sizeBytes : undefined,
        });
        res.json({ ok: true, showcase });
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: "Impossible d'enregistrer la vidéo importée.",
        });
      }
    },
  );

  app.patch(
    '/api/admin/public-videos/showcase/:registrationId',
    requireAdmin,
    async (req, res) => {
      try {
        const published = Boolean((req.body as { published?: unknown })?.published);
        const showcase = await setCandidatePublicPublication({
          registrationId: String(req.params.registrationId),
          published,
        });
        res.json({ ok: true, showcase });
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de modifier la mise en ligne pour ce candidat.',
        });
      }
    },
  );

  app.delete(
    '/api/admin/public-videos/showcase/:registrationId/video/:slot',
    requireAdmin,
    async (req, res) => {
      try {
        const slotNum = Number(req.params.slot);
        if (slotNum !== 1 && slotNum !== 2) {
          res.status(400).json({ error: 'Emplacement vidéo invalide (1 ou 2 requis).' });
          return;
        }
        const showcase = await deleteAdminPublicVideoSlot(
          String(req.params.registrationId),
          slotNum as 1 | 2,
        );
        res.json({ ok: true, showcase });
      } catch (error) {
        if (isPublicVideoHttpError(error) || isSubmissionHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de retirer cette vidéo publique.',
        });
      }
    },
  );

  // Organizer CMS: Publish or Unpublish Candidate Videos from Dépôts & Moderate Comments
  app.patch(
    '/api/admin/public-videos/:submissionId',
    requireAdmin,
    async (req, res) => {
      try {
        const published = Boolean((req.body as { published?: unknown })?.published);
        const entry = await setAdminSubmissionPublication({
          submissionId: String(req.params.submissionId),
          published,
        });
        res.json({ ok: true, entry });
      } catch (error) {
        if (isPublicVideoHttpError(error)) {
          res.status(error.statusCode).json({ error: error.message });
          return;
        }
        res.status(500).json({
          error: 'Impossible de modifier la mise en ligne de ces vidéos.',
        });
      }
    },
  );

  app.get(
    '/api/admin/public-videos/:registrationId/engagement',
    requireAdmin,
    async (req, res) => {
      try {
        const details = await getAdminVideoEngagementDetails(
          String(req.params.registrationId),
        );
        res.json(details);
      } catch {
        res.status(500).json({
          error: 'Impossible de charger les encouragements de ce candidat.',
        });
      }
    },
  );

  app.delete(
    '/api/admin/public-videos/:registrationId/comments/:commentId',
    requireAdmin,
    async (req, res) => {
      try {
        const result = await deletePublicCommentAdmin(
          String(req.params.registrationId),
          String(req.params.commentId),
        );
        res.json({ ok: true, ...result });
      } catch {
        res.status(500).json({
          error: 'Impossible de supprimer ce commentaire.',
        });
      }
    },
  );

  // Organizer CMS: Create News Article
  app.post('/api/admin/news', requireAdmin, async (req, res) => {
    try {
      const { title, category, excerpt, content, imageKey, status } = req.body as {
        title?: string;
        category?: NewsArticle['category'];
        excerpt?: string;
        content?: string;
        imageKey?: MediaAssetKey;
        status?: PublicationStatus;
      };
      if (!title?.trim() || !excerpt?.trim() || !content?.trim()) {
        res.status(400).json({ error: 'Titre, extrait et texte sont requis.' });
        return;
      }
      const created = await createNewsRecord({
        title,
        category,
        excerpt,
        content,
        imageKey,
        status,
      });
      res.status(201).json({ article: created });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || "Impossible d'enregistrer l'article." });
    }
  });

  // Organizer CMS: Update News Article
  app.patch('/api/admin/news/:id', requireAdmin, async (req, res) => {
    try {
      const updated = await updateNewsRecord(String(req.params.id), {
        title: req.body.title,
        excerpt: req.body.excerpt,
        content: req.body.content,
        category: req.body.category,
        status: req.body.status,
        imageKey: req.body.imageKey,
      });
      if (!updated) {
        res.status(404).json({ error: 'Article introuvable.' });
        return;
      }
      res.json({ article: updated });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || 'Mise à jour impossible.' });
    }
  });

  // Organizer CMS: Update Google Apps Script webhook URL
  app.patch('/api/admin/settings', requireAdmin, async (req, res) => {
    try {
      const { googleAppsScriptUrl } = req.body as { googleAppsScriptUrl?: string };
      const updated = await updateSettingsRecord(googleAppsScriptUrl || '');
      res.json({ settings: updated });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({ error: err.message || "Impossible d'enregistrer les paramètres." });
    }
  });

  // Organizer CMS: Switch Public Site Architecture (Multi-page vs Phase-focused Single Page)
  app.patch('/api/admin/site-config', requireAdmin, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        mode?: string;
        activePhaseId?: string;
        customNotice?: string;
        externalForms?: Record<string, unknown>;
        alsoRevealPhase?: boolean;
        alsoOpenSubmissions?: boolean;
      };

      const existingStore = await readStore();
      const existingConfig = normalizeSiteDisplayConfig(
        existingStore.settings?.siteDisplay,
      );

      const nextConfig = normalizeSiteDisplayConfig({
        mode: body.mode ?? existingConfig.mode,
        activePhaseId: body.activePhaseId ?? existingConfig.activePhaseId,
        customNotice:
          body.customNotice !== undefined
            ? body.customNotice
            : existingConfig.customNotice,
        externalForms:
          body.externalForms !== undefined
            ? body.externalForms
            : existingConfig.externalForms,
      });

      const savedConfig = await updateSiteDisplayRecord(nextConfig);
      let updatedPhase = null;

      if (
        savedConfig.mode === 'phase_single_page' &&
        (body.alsoRevealPhase || body.alsoOpenSubmissions)
      ) {
        const isPresentiel = savedConfig.activePhaseId === 'phase-3';
        updatedPhase = await updatePhaseRecord(savedConfig.activePhaseId, {
          ...(body.alsoRevealPhase
            ? { isRevealed: true, statusLabel: 'Ouverte' }
            : {}),
          ...(body.alsoOpenSubmissions && !isPresentiel
            ? { submissionsOpen: true }
            : {}),
        });
      }

      const freshStore = await readStore();
      res.json({
        siteDisplay: savedConfig,
        updatedPhase,
        phases: freshStore.phases,
      });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({
        error: err.message || "Impossible de mettre à jour le mode d'affichage du site.",
      });
    }
  });

  // Organizer CMS: Configure Google Form Submission Link per Phase (replaces Supabase file upload)
  app.patch('/api/admin/external-forms', requireAdmin, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        phaseId?: string;
        enabled?: boolean;
        googleFormUrl?: string;
        instructions?: string;
      };

      const phaseId = (body.phaseId || '').trim();
      if (!['phase-1', 'phase-2'].includes(phaseId)) {
        res.status(400).json({
          error:
            'Seules les phases en ligne (Phase 01 et Phase 02) acceptent un lien Google Form.',
        });
        return;
      }

      const cleanUrl = (body.googleFormUrl || '').trim().slice(0, 1000);
      const enabled = Boolean(body.enabled);
      const cleanInstructions = (body.instructions || '').trim().slice(0, 500);

      if (cleanUrl && !/^https?:\/\/.+/i.test(cleanUrl)) {
        res.status(400).json({
          error: 'Le lien Google Form doit commencer par https:// ou http://.',
        });
        return;
      }

      if (enabled && !cleanUrl) {
        res.status(400).json({
          error: "Veuillez renseigner l'URL du formulaire Google Form avant de l'activer.",
        });
        return;
      }

      const existingStore = await readStore();
      const existingConfig = normalizeSiteDisplayConfig(
        existingStore.settings?.siteDisplay,
      );

      const nextConfig = normalizeSiteDisplayConfig({
        ...existingConfig,
        externalForms: {
          ...(existingConfig.externalForms || {}),
          [phaseId]: {
            enabled,
            googleFormUrl: cleanUrl,
            ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
          },
        },
      });

      const saved = await updateSiteDisplayRecord(nextConfig);
      if (enabled) {
        const currentPhase = existingStore.phases.find((p) => p.id === phaseId);
        if (
          currentPhase &&
          currentPhase.format !== 'En présentiel' &&
          currentPhase.statusLabel !== 'Clôturée' &&
          !currentPhase.submissionsOpen
        ) {
          await updatePhaseRecord(phaseId, {
            submissionsOpen: true,
            ...(currentPhase.statusLabel === 'Verrouillée' ||
            currentPhase.statusLabel === 'À venir'
              ? { statusLabel: 'Ouverte', isRevealed: true }
              : {}),
          });
        }
      }
      const freshStore = await readStore();
      res.json({ siteDisplay: saved, phases: freshStore.phases });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({
        error: err.message || "Impossible d'enregistrer le lien Google Form.",
      });
    }
  });

  // Organizer CMS: Manage Depot Information Cards & Useful Tool Links
  app.patch('/api/admin/depot-resources', requireAdmin, async (req, res) => {
    try {
      const body = (req.body || {}) as {
        resources?: Array<Partial<DepotResourceItem>>;
      };

      if (!Array.isArray(body.resources)) {
        res.status(400).json({ error: 'Liste de ressources invalide.' });
        return;
      }
      if (body.resources.length > 30) {
        res.status(400).json({
          error: 'Maximum 30 cartes d’information autorisées dans l’espace dépôt.',
        });
        return;
      }

      const allowedKinds: DepotResourceKind[] = [
        'info',
        'tool',
        'warning',
        'video_help',
      ];
      const nowIso = new Date().toISOString();
      const validated: DepotResourceItem[] = [];

      for (const raw of body.resources) {
        if (!raw || typeof raw !== 'object') continue;
        const title = (raw.title || '').trim().slice(0, 140);
        const textBody = (raw.body || '').trim().slice(0, 1500);
        if (!title || !textBody) {
          res.status(400).json({
            error:
              'Chaque note d’information doit comporter un titre et un message explicatif.',
          });
          return;
        }
        const actionUrl = (raw.actionUrl || '').trim().slice(0, 1000);
        if (actionUrl && !isSafeHttpUrl(actionUrl)) {
          res.status(400).json({
            error:
              'Chaque lien de bouton doit être une URL valide commençant par https:// ou http://.',
          });
          return;
        }
        const actionLabel = (raw.actionLabel || '').trim().slice(0, 80);
        const kind: DepotResourceKind = allowedKinds.includes(
          raw.kind as DepotResourceKind,
        )
          ? (raw.kind as DepotResourceKind)
          : 'info';

        validated.push({
          id:
            typeof raw.id === 'string' && raw.id.trim()
              ? raw.id.trim().slice(0, 80)
              : crypto.randomUUID(),
          title,
          body: textBody,
          kind,
          ...(actionUrl
            ? { actionUrl, actionLabel: actionLabel || 'Ouvrir le lien' }
            : {}),
          pinned: Boolean(raw.pinned),
          active: raw.active !== false,
          createdAt:
            typeof raw.createdAt === 'string' && raw.createdAt.trim()
              ? raw.createdAt
              : nowIso,
          updatedAt: nowIso,
        });
      }

      const existingStore = await readStore();
      const existingConfig = normalizeSiteDisplayConfig(
        existingStore.settings?.siteDisplay,
      );
      const nextConfig = normalizeSiteDisplayConfig({
        ...existingConfig,
        depotResources: validated,
      });
      const saved = await updateSiteDisplayRecord(nextConfig);
      res.json({
        siteDisplay: saved,
        depotResources: saved.depotResources || [],
      });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({
        error:
          err.message ||
          "Impossible d'enregistrer les informations de l'espace dépôt.",
      });
    }
  });

  // Organizer CMS: Update Contact / Candidate Difficulty Status
  app.patch('/api/admin/contacts/:id', requireAdmin, async (req, res) => {
    try {
      const status = req.body?.status;
      if (status !== 'non_lu' && status !== 'traite') {
        res.status(400).json({ error: 'Statut de message invalide.' });
        return;
      }
      const updated = await updateContactStatusRecord(
        String(req.params.id),
        status,
      );
      if (!updated) {
        res.status(404).json({ error: 'Message introuvable.' });
        return;
      }
      res.json({ contact: updated });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({
        error: err.message || 'Impossible de mettre à jour le statut du message.',
      });
    }
  });

  // Organizer CMS: Update Candidate Phase Progression, Admission Decision, Score & Recommendations
  app.patch(
    '/api/admin/registrations/:id/progression',
    requireAdmin,
    async (req, res) => {
      try {
        const registrationId = String(req.params.id || '').trim();
        if (!registrationId) {
          res.status(400).json({ error: 'Identifiant candidat manquant.' });
          return;
        }

        const body = (req.body || {}) as {
          currentPhaseId?: unknown;
          decision?: unknown;
          score?: unknown;
          recommendation?: unknown;
        };

        let currentPhaseId: CompetitionPhaseId | undefined;
        if (body.currentPhaseId !== undefined) {
          if (
            typeof body.currentPhaseId !== 'string' ||
            !['phase-1', 'phase-2', 'phase-3'].includes(body.currentPhaseId)
          ) {
            res.status(400).json({ error: 'Phase de progression invalide.' });
            return;
          }
          currentPhaseId = body.currentPhaseId as CompetitionPhaseId;
        }

        let decision: CandidateAdmissionDecision | undefined;
        if (body.decision !== undefined) {
          if (
            typeof body.decision !== 'string' ||
            !['active', 'admitted', 'eliminated'].includes(body.decision)
          ) {
            res.status(400).json({ error: 'Décision d’admission invalide.' });
            return;
          }
          decision = body.decision as CandidateAdmissionDecision;
        }

        let score: string | undefined;
        if (body.score !== undefined) {
          if (typeof body.score !== 'string') {
            res.status(400).json({ error: 'Format de note invalide.' });
            return;
          }
          score = body.score.trim().slice(0, 40);
        }

        let recommendation: string | undefined;
        if (body.recommendation !== undefined) {
          if (typeof body.recommendation !== 'string') {
            res.status(400).json({ error: 'Format de recommandation invalide.' });
            return;
          }
          recommendation = body.recommendation.trim().slice(0, 1500);
        }

        const progression = await updateCandidateProgressionRecord(registrationId, {
          currentPhaseId,
          decision,
          score,
          recommendation,
        });

        if (!progression) {
          res.status(404).json({ error: 'Candidat inscrit introuvable.' });
          return;
        }

        if (decision === 'eliminated') {
          await unpublishCandidateByRegistrationId(registrationId).catch(() => {});
        }

        res.json({ ok: true, progression });
      } catch (error) {
        const err = error as Error;
        res.status(500).json({
          error:
            err.message ||
            'Impossible de mettre à jour la progression du candidat.',
        });
      }
    },
  );

  // Organizer CMS: Permanently delete a candidate registration and its uploaded files
  app.delete('/api/admin/registrations/:id', requireAdmin, async (req, res) => {
    try {
      const registrationId = String(req.params.id || '').trim();
      if (!registrationId) {
        res.status(400).json({ error: 'Identifiant candidat manquant.' });
        return;
      }

      await deleteAllStoredFilesForCandidate(registrationId).catch(() => {});
      const deleted = await deleteRegistrationRecord(registrationId);
      if (!deleted) {
        res.status(404).json({ error: 'Candidat inscrit introuvable.' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      const err = error as Error;
      res.status(500).json({
        error:
          err.message ||
          "Impossible de supprimer définitivement l'inscription.",
      });
    }
  });

  // Organizer CMS: Test Google Apps Script GET endpoint
  app.post('/api/admin/test-gas', requireAdmin, async (req, res) => {
    const { url } = req.body as { url?: string };
    const target = (url || '').trim();
    if (!target) {
      res.status(400).json({ error: "Veuillez saisir l'URL Google Apps Script." });
      return;
    }
    try {
      const response = await fetch(target, { method: 'GET', redirect: 'follow' });
      const text = await response.text();
      let parsed: { ok?: boolean; service?: string } | null = null;
      try {
        parsed = JSON.parse(text) as { ok?: boolean; service?: string };
      } catch {
        res.status(502).json({
          error:
            "L'URL a renvoyé une page HTML au lieu de JSON. Vérifiez que le déploiement est configuré sur « Qui a accès : Tout le monde » et se termine par /exec.",
        });
        return;
      }
      if (!response.ok || !parsed?.ok) {
        res.status(502).json({
          error: `Réponse inattendue du script Google (HTTP ${response.status}).`,
        });
        return;
      }
      res.json({ ok: true, service: parsed.service || 'Google Apps Script connecté' });
    } catch {
      res.status(502).json({
        error: "Impossible de joindre l'URL Google Apps Script.",
      });
    }
  });

  // Explicit API 404 & JSON error guard so /api/* never returns HTML
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Point de terminaison API introuvable.' });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API introuvable.' });
  });

  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (req.path.startsWith('/api/')) {
        res.status(500).json({ error: err?.message || 'Erreur interne du serveur.' });
        return;
      }
      next(err);
    },
  );
}
