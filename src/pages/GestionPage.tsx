import { useState, useEffect, useRef, type FormEvent, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  HardDrive,
  Heart,
  Layers,
  LayoutTemplate,
  Lock,
  LogOut,
  Mail,
  MessageSquare,
  Monitor,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Smartphone,
  Trash2,
  Unlock,
  Upload,
  UserX,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import { fetchApiJson } from '../lib/api';
import { formatFrenchDate, usePageSeo } from '../lib/format';
import { useSiteConfig } from '../lib/site-config';
import {
  SUPABASE_FREE_QUOTA_BYTES,
  VIDEO_ACCEPT_ATTRIBUTE,
  findGluedTextIssue,
  formatFileSize,
  getPhaseTextSlotLabels,
  getPhaseVideoSlotLabels,
  validateSubmissionFileClient,
} from '../lib/submissions-config';
import { uploadFileToSignedStorageUrl } from '../lib/supabase';
import type {
  AdminStorageStats,
  AdminSubmissionAccess,
  AdminSubmissionItem,
  Announcement,
  CandidateAdmissionDecision,
  CandidateProgressionRecord,
  CompetitionPhase,
  CompetitionPhaseId,
  ContactMessageRecord,
  DepotResourceItem,
  DepotResourceKind,
  MediaAssetKey,
  NewsArticle,
  PublicationStatus,
  PublicEncouragementComment,
  PublicReactionKind,
  PublishedCandidateVideoEntry,
  RegistrationRecord,
  SiteDisplayConfig,
  SiteDisplayMode,
  SubmissionStatus,
} from '../types/competition';

interface AdminOverview {
  databaseConnected?: boolean;
  announcements: Announcement[];
  phases: CompetitionPhase[];
  news: NewsArticle[];
  registrations: RegistrationRecord[];
  contacts: ContactMessageRecord[];
  settings: {
    googleAppsScriptUrl: string;
    siteDisplay?: SiteDisplayConfig;
  };
}

const STATUS_LABELS: Record<PublicationStatus, string> = {
  draft: 'Brouillon',
  scheduled: 'Programmé',
  published: 'Publié',
  archived: 'Archivé',
};

const SUBMISSION_STATUS_META: Record<
  SubmissionStatus,
  { label: string; badgeClass: string }
> = {
  received: {
    label: 'Reçu',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-300',
  },
  validated: {
    label: 'Validé',
    badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-300',
  },
  rejected: {
    label: 'Refusé',
    badgeClass: 'bg-red-50 text-red-900 border-red-300',
  },
};

function toDateTimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

type GestionTab =
  | 'interface'
  | 'annonces'
  | 'actualites'
  | 'parcours'
  | 'candidats'
  | 'depots'
  | 'messages'
  | 'config';

const VALID_TABS: GestionTab[] = [
  'interface',
  'annonces',
  'actualites',
  'parcours',
  'candidats',
  'depots',
  'messages',
  'config',
];

const CANDIDATES_PER_PAGE = 50;

export function GestionPage() {
  usePageSeo(
    'Espace organisateurs',
    'Gestion des annonces, des phases, de l’interface publique et des inscriptions au concours UCAEP.',
  );
  const { refreshSiteConfig } = useSiteConfig();

  const [token, setToken] = useState<string>(() => {
    try {
      // Supprime l'ancien stockage permanent : la session ne dure plus que pour l'onglet en cours
      localStorage.removeItem('ucaep_admin_token');
      return sessionStorage.getItem('ucaep_admin_token') || '';
    } catch {
      return '';
    }
  });
  const [accessCode, setAccessCode] = useState('');
  const [authError, setAuthError] = useState('');
  const [data, setData] = useState<AdminOverview | null>(null);
  const [tab, setTab] = useState<GestionTab>(() => {
    try {
      const savedTab = sessionStorage.getItem('ucaep_admin_tab') as GestionTab | null;
      if (savedTab && VALID_TABS.includes(savedTab)) {
        return savedTab;
      }
    } catch {
      // ignore
    }
    return 'annonces';
  });
  const [notice, setNotice] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const isFetchingRef = useRef(false);
  const requestSeqRef = useRef(0);

  // Dépôts des candidats state
  const [submissions, setSubmissions] = useState<AdminSubmissionItem[]>([]);
  const [storageStats, setStorageStats] = useState<AdminStorageStats>({
    totalBytes: 0,
    quotaBytes: SUPABASE_FREE_QUOTA_BYTES,
    fileCount: 0,
    usagePercent: 0,
  });
  const [submissionsStorageReady, setSubmissionsStorageReady] = useState<boolean>(true);
  const [submissionsLoading, setSubmissionsLoading] = useState(false);
  const [submissionsError, setSubmissionsError] = useState('');
  const [submissionPhaseFilter, setSubmissionPhaseFilter] = useState('all');
  const [submissionStatusFilter, setSubmissionStatusFilter] = useState('all');
  const [submissionQueueFilter, setSubmissionQueueFilter] = useState<
    'all' | 'pending_t1' | 'pending_t2' | 'pending_videos' | 'both_validated' | 'rejected'
  >('all');
  const [submissionSearch, setSubmissionSearch] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [previewRoute, setPreviewRoute] = useState<'/' | '/parcours' | '/concours'>('/');
  const [previewKey, setPreviewKey] = useState(0);
  const [inspectingItem, setInspectingItem] = useState<AdminSubmissionItem | null>(null);
  const [inspectingAccess, setInspectingAccess] = useState<AdminSubmissionAccess | null>(
    null,
  );
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');
  const [reviewNoteDraft, setReviewNoteDraft] = useState('');
  const [reviewNote1Draft, setReviewNote1Draft] = useState('');
  const [reviewNote2Draft, setReviewNote2Draft] = useState('');
  const [reviewVideo1Draft, setReviewVideo1Draft] = useState('');
  const [reviewVideo2Draft, setReviewVideo2Draft] = useState('');
  const [purgeConfirmSlot, setPurgeConfirmSlot] = useState<1 | 2 | null>(null);
  const [purgeLoadingSlot, setPurgeLoadingSlot] = useState<1 | 2 | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);
  const [copiedTextSlot, setCopiedTextSlot] = useState<1 | 2 | null>(null);
  const [publishingSubmissionId, setPublishingSubmissionId] = useState<string | null>(
    null,
  );
  const [copiedShortUrlId, setCopiedShortUrlId] = useState<string | null>(null);
  const [inspectEngagement, setInspectEngagement] = useState<{
    published: boolean;
    shortCode: string | null;
    heartsCount: number;
    reactions: Record<PublicReactionKind, number>;
    comments: PublicEncouragementComment[];
  } | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<string | null>(null);
  const [inspectUploadSlot, setInspectUploadSlot] = useState<1 | 2 | null>(null);
  const [inspectUploadProgress, setInspectUploadProgress] = useState<number | null>(null);
  const [inspectUploadError, setInspectUploadError] = useState('');

  // Modale dédiée : Importer / réimporter Vidéo 1 & Vidéo 2 par candidat puis mettre en ligne
  const [videoManagerOpen, setVideoManagerOpen] = useState(false);
  const [videoManagerRegId, setVideoManagerRegId] = useState('');
  const [videoManagerPhaseId, setVideoManagerPhaseId] = useState<'phase-1' | 'phase-2'>('phase-1');
  const [videoManagerAccess, setVideoManagerAccess] = useState<AdminSubmissionAccess | null>(null);
  const [videoManagerLoading, setVideoManagerLoading] = useState(false);
  const [videoManagerUploadSlot, setVideoManagerUploadSlot] = useState<1 | 2 | null>(null);
  const [videoManagerProgress, setVideoManagerProgress] = useState<number | null>(null);
  const [videoManagerError, setVideoManagerError] = useState('');

  const [phaseDeadlines, setPhaseDeadlines] = useState<Record<string, string>>({});
  const [phaseSavingId, setPhaseSavingId] = useState<string | null>(null);
  const [phaseActionError, setPhaseActionError] = useState('');
  const [editingPhaseId, setEditingPhaseId] = useState<string | null>(null);
  const [phaseDraft, setPhaseDraft] = useState<{
    title: string;
    shortDescription: string;
    instructionsTitle: string;
    theme: string;
    instructions: string;
    submissionNote: string;
  }>({
    title: '',
    shortDescription: '',
    instructionsTitle: '',
    theme: '',
    instructions: '',
    submissionNote: '',
  });

  function selectTab(newTab: GestionTab) {
    setTab(newTab);
    try {
      sessionStorage.setItem('ucaep_admin_tab', newTab);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    if (!token) return;
    loadOverview(token);
    loadSubmissions(token);

    // Actualisation automatique en temps réel toutes les 6 secondes
    const interval = setInterval(() => {
      loadOverview(token, true);
    }, 6000);

    return () => clearInterval(interval);
  }, [token]);

  useEffect(() => {
    if (!token || tab !== 'depots') return;
    loadSubmissions(token);
  }, [token, tab]);

  // Announcement creation form
  const [annTitle, setAnnTitle] = useState('');
  const [annCategory, setAnnCategory] = useState('Officiel');
  const [annExcerpt, setAnnExcerpt] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annStatus, setAnnStatus] = useState<PublicationStatus>('draft');
  const [annScheduledAt, setAnnScheduledAt] = useState('');
  const [annImage, setAnnImage] = useState<MediaAssetKey>('campus');

  // News creation form
  const [newsTitle, setNewsTitle] = useState('');
  const [newsCategory, setNewsCategory] = useState<NewsArticle['category']>('Vie du concours');
  const [newsExcerpt, setNewsExcerpt] = useState('');
  const [newsContent, setNewsContent] = useState('');
  const [newsStatus, setNewsStatus] = useState<PublicationStatus>('published');
  const [newsImage, setNewsImage] = useState<MediaAssetKey>('campus');

  // Candidate search, stage filter, progression modal & pagination
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateStageFilter, setCandidateStageFilter] = useState<
    'all' | 'phase-1' | 'phase-2' | 'phase-3' | 'eliminated'
  >('all');
  const [candidatePage, setCandidatePage] = useState(1);
  const [progressionSavingId, setProgressionSavingId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deletingCandidateId, setDeletingCandidateId] = useState<string | null>(null);
  const [editingCandidate, setEditingCandidate] = useState<RegistrationRecord | null>(null);
  const [progPhaseDraft, setProgPhaseDraft] = useState<CompetitionPhaseId>('phase-1');
  const [progDecisionDraft, setProgDecisionDraft] =
    useState<CandidateAdmissionDecision>('active');
  const [progScoreDraft, setProgScoreDraft] = useState('');
  const [progRecommendationDraft, setProgRecommendationDraft] = useState('');
  const [progModalError, setProgModalError] = useState('');

  // Settings form
  const [gasUrl, setGasUrl] = useState('');
  const [gasTestMsg, setGasTestMsg] = useState('');
  const [gasTestError, setGasTestError] = useState('');

  // Site architecture / interface mode switcher state
  const [draftSiteMode, setDraftSiteMode] = useState<SiteDisplayMode>('multi_page');
  const [draftActivePhaseId, setDraftActivePhaseId] = useState('phase-1');
  const [draftCustomNotice, setDraftCustomNotice] = useState('');
  const [autoRevealOnSwitch, setAutoRevealOnSwitch] = useState(true);
  const [autoOpenSubmissionsOnSwitch, setAutoOpenSubmissionsOnSwitch] = useState(true);
  const [siteConfigSaving, setSiteConfigSaving] = useState(false);
  const [siteConfigError, setSiteConfigError] = useState('');
  const siteDraftInitializedRef = useRef(false);


  // Depot resources (infos, guides & tool buttons pushed to /depot)
  const [depotResources, setDepotResources] = useState<DepotResourceItem[]>([]);
  const depotResourcesInitializedRef = useRef(false);
  const [editingResourceId, setEditingResourceId] = useState<string | null>(null);
  const [resTitle, setResTitle] = useState('');
  const [resBody, setResBody] = useState('');
  const [resKind, setResKind] = useState<DepotResourceKind>('tool');
  const [resActionLabel, setResActionLabel] = useState('');
  const [resActionUrl, setResActionUrl] = useState('');
  const [resPinned, setResPinned] = useState(true);
  const [resActive, setResActive] = useState(true);
  const [depotResourcesSaving, setDepotResourcesSaving] = useState(false);
  const [depotResourcesError, setDepotResourcesError] = useState('');

  // Candidate difficulties & contact messages state
  const [contactFilter, setContactFilter] = useState<
    'all' | 'depot' | 'non_lu' | 'traite'
  >('all');
  const [contactSavingId, setContactSavingId] = useState<string | null>(null);
  const [contactActionError, setContactActionError] = useState('');

  function buildAuthHeaders(
    extraHeaders?: Record<string, string>,
    overrideAdminToken?: string,
  ): Record<string, string> {
    const headers: Record<string, string> = { ...(extraHeaders || {}) };
    const effectiveAdmin = overrideAdminToken ?? token;
    if (effectiveAdmin) {
      headers['X-UCAEP-Admin-Token'] = effectiveAdmin;
      headers.Authorization = `Bearer ${effectiveAdmin}`;
    }
    return headers;
  }

  async function loadOverview(overrideAdminToken?: string, silent = false) {
    // Seules les actualisations automatiques sont ignorées si une requête est déjà en cours :
    // un rechargement demandé après une action (bouton) doit toujours avoir lieu.
    if (silent && isFetchingRef.current) return;
    const requestId = ++requestSeqRef.current;
    isFetchingRef.current = true;
    if (!silent) setIsRefreshing(true);
    try {
      const json = await fetchApiJson<AdminOverview>('/api/admin/overview', {
        headers: buildAuthHeaders(undefined, overrideAdminToken),
      });
      // Ignore une réponse plus ancienne qui arriverait après une réponse plus récente
      if (requestId !== requestSeqRef.current) return;
      setData(json);
      setGasUrl(json.settings?.googleAppsScriptUrl || '');
      if (!siteDraftInitializedRef.current && json.settings?.siteDisplay) {
        siteDraftInitializedRef.current = true;
        setDraftSiteMode(json.settings.siteDisplay.mode);
        setDraftActivePhaseId(json.settings.siteDisplay.activePhaseId || 'phase-1');
        setDraftCustomNotice(json.settings.siteDisplay.customNotice || '');
      }
      if (
        !depotResourcesInitializedRef.current &&
        json.settings?.siteDisplay?.depotResources
      ) {
        depotResourcesInitializedRef.current = true;
        setDepotResources(json.settings.siteDisplay.depotResources);
      }
      setPhaseDeadlines((prev) => {
        const next = { ...prev };
        for (const p of json.phases || []) {
          if (next[p.id] === undefined) {
            next[p.id] = toDateTimeLocalValue(p.submissionDeadline);
          }
        }
        return next;
      });
      setLastSyncedAt(new Date());
      setAuthError('');
    } catch (err) {
      if (requestId !== requestSeqRef.current) return;
      const msg = err instanceof Error ? err.message : 'Erreur de chargement.';
      if (!silent) setAuthError(msg);
      if (msg.includes('401') || msg.includes('Connexion organisateur requise')) {
        setToken('');
        setData(null);
        try {
          localStorage.removeItem('ucaep_admin_token');
          sessionStorage.removeItem('ucaep_admin_token');
        } catch {
          // ignore
        }
      }
    } finally {
      if (requestId === requestSeqRef.current) {
        isFetchingRef.current = false;
        if (!silent) setIsRefreshing(false);
      }
    }
  }

  async function loadSubmissions(overrideAdminToken?: string) {
    setSubmissionsLoading(true);
    setSubmissionsError('');
    try {
      const res = await fetchApiJson<{
        storageConfigured: boolean;
        storageStats?: AdminStorageStats;
        submissions: AdminSubmissionItem[];
      }>('/api/admin/submissions', {
        headers: buildAuthHeaders(undefined, overrideAdminToken),
      });
      setSubmissions(res.submissions || []);
      if (res.storageStats) {
        setStorageStats(res.storageStats);
      }
      setSubmissionsStorageReady(res.storageConfigured);
    } catch (err) {
      setSubmissionsError(
        err instanceof Error ? err.message : 'Impossible de charger les dépôts.',
      );
    } finally {
      setSubmissionsLoading(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setAuthError('');
    try {
      const json = await fetchApiJson<{ token: string }>('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: accessCode }),
      });
      try {
        sessionStorage.setItem('ucaep_admin_token', json.token);
      } catch {
        // ignore
      }
      setToken(json.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erreur de connexion.');
    }
  }

  function handleLogout() {
    setToken('');
    setData(null);
    setAccessCode('');
    try {
      localStorage.removeItem('ucaep_admin_token');
      sessionStorage.removeItem('ucaep_admin_token');
    } catch {
      // ignore
    }
  }

  async function handleCreateAnnouncement(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    try {
      await fetchApiJson('/api/admin/announcements', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          title: annTitle,
          category: annCategory,
          excerpt: annExcerpt,
          content: annContent,
          status: annStatus,
          scheduledAt: annScheduledAt || undefined,
          imageKey: annImage,
        }),
      });
      setAnnTitle('');
      setAnnExcerpt('');
      setAnnContent('');
      setNotice('Annonce enregistrée dans la base.');
      await loadOverview();
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : "Impossible d'enregistrer cette annonce.",
      );
    }
  }

  async function handleAnnouncementStatus(id: string, status: PublicationStatus) {
    try {
      await fetchApiJson(`/api/admin/announcements/${id}`, {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status }),
      });
      await loadOverview();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Mise à jour impossible.');
    }
  }

  async function handleCreateNews(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    try {
      await fetchApiJson('/api/admin/news', {
        method: 'POST',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          title: newsTitle,
          category: newsCategory,
          excerpt: newsExcerpt,
          content: newsContent,
          status: newsStatus,
          imageKey: newsImage,
        }),
      });
      setNewsTitle('');
      setNewsExcerpt('');
      setNewsContent('');
      setNotice('Actualité enregistrée dans la base.');
      await loadOverview();
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : "Impossible d'enregistrer cette actualité.",
      );
    }
  }

  async function handleNewsStatus(id: string, status: PublicationStatus) {
    try {
      await fetchApiJson(`/api/admin/news/${id}`, {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status }),
      });
      await loadOverview();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Mise à jour impossible.');
    }
  }

  async function handleTogglePhaseReveal(phase: CompetitionPhase) {
    setPhaseActionError('');
    setNotice('');
    setPhaseSavingId(phase.id);
    try {
      const shouldAutoOpen =
        !phase.isRevealed && phase.format !== 'En présentiel' && phase.id !== 'phase-3';
      const res = await fetchApiJson<{ phase: CompetitionPhase }>(
        `/api/admin/phases/${phase.id}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            isRevealed: !phase.isRevealed,
            statusLabel: !phase.isRevealed ? 'Ouverte' : 'Verrouillée',
            ...(phase.format !== 'En présentiel' && phase.id !== 'phase-3'
              ? { submissionsOpen: shouldAutoOpen }
              : {}),
          }),
        },
      );
      if (res?.phase) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                phases: prev.phases.map((p) => (p.id === phase.id ? res.phase : p)),
              }
            : prev,
        );
      }
      await Promise.all([loadOverview(), refreshSiteConfig()]);
      setNotice(
        !phase.isRevealed
          ? `Consignes de la Phase ${phase.number} rendues visibles.`
          : `Consignes de la Phase ${phase.number} masquées.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setPhaseActionError(msg);
      setNotice(msg);
    } finally {
      setPhaseSavingId(null);
    }
  }

  async function handlePhaseStatusLabel(
    phaseId: string,
    statusLabel: CompetitionPhase['statusLabel'],
  ) {
    setPhaseActionError('');
    setNotice('');
    setPhaseSavingId(phaseId);
    try {
      const targetPhase = data?.phases.find((p) => p.id === phaseId);
      const isOnline =
        targetPhase && targetPhase.format !== 'En présentiel' && phaseId !== 'phase-3';
      const derivedSubmissionsOpen =
        statusLabel === 'Clôturée' ||
        statusLabel === 'Verrouillée' ||
        statusLabel === 'À venir'
          ? false
          : statusLabel === 'Ouverte' && isOnline
            ? true
            : undefined;
      const res = await fetchApiJson<{ phase: CompetitionPhase }>(
        `/api/admin/phases/${phaseId}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            statusLabel,
            ...(derivedSubmissionsOpen !== undefined
              ? { submissionsOpen: derivedSubmissionsOpen }
              : {}),
          }),
        },
      );
      if (res?.phase) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                phases: prev.phases.map((p) => (p.id === phaseId ? res.phase : p)),
              }
            : prev,
        );
      }
      await Promise.all([loadOverview(), refreshSiteConfig()]);
      setNotice('Statut de la phase mis à jour avec succès.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setPhaseActionError(msg);
      setNotice(msg);
    } finally {
      setPhaseSavingId(null);
    }
  }

  async function handleToggleSubmissionsOpen(phase: CompetitionPhase) {
    setPhaseActionError('');
    setNotice('');
    setPhaseSavingId(phase.id);
    try {
      const res = await fetchApiJson<{ phase: CompetitionPhase }>(
        `/api/admin/phases/${phase.id}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ submissionsOpen: !phase.submissionsOpen }),
        },
      );
      if (res?.phase) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                phases: prev.phases.map((p) => (p.id === phase.id ? res.phase : p)),
              }
            : prev,
        );
      }
      await Promise.all([loadOverview(), refreshSiteConfig()]);
      setNotice(
        !phase.submissionsOpen
          ? `Dépôts en ligne ouverts pour la Phase ${phase.number}.`
          : `Dépôts fermés pour la Phase ${phase.number}.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setPhaseActionError(msg);
      setNotice(msg);
    } finally {
      setPhaseSavingId(null);
    }
  }

  async function handleSavePhaseDeadline(phaseId: string, rawValue: string | null) {
    setPhaseActionError('');
    setNotice('');
    setPhaseSavingId(phaseId);
    try {
      const isoDeadline =
        rawValue && rawValue.trim() ? new Date(rawValue).toISOString() : null;
      const res = await fetchApiJson<{ phase: CompetitionPhase }>(
        `/api/admin/phases/${phaseId}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ submissionDeadline: isoDeadline }),
        },
      );
      setPhaseDeadlines((prev) => ({
        ...prev,
        [phaseId]: rawValue || '',
      }));
      if (res?.phase) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                phases: prev.phases.map((p) => (p.id === phaseId ? res.phase : p)),
              }
            : prev,
        );
      }
      await Promise.all([loadOverview(), refreshSiteConfig()]);
      setNotice(
        isoDeadline
          ? 'Date limite de dépôt enregistrée.'
          : 'Date limite de dépôt effacée.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setPhaseActionError(msg);
      setNotice(msg);
    } finally {
      setPhaseSavingId(null);
    }
  }

  function openPhaseEditor(phase: CompetitionPhase) {
    if (editingPhaseId === phase.id) {
      setEditingPhaseId(null);
      return;
    }
    setPhaseActionError('');
    setEditingPhaseId(phase.id);
    setPhaseDraft({
      title: phase.title || '',
      shortDescription: phase.shortDescription || '',
      instructionsTitle: phase.testDetails?.instructionsTitle || '',
      theme: phase.testDetails?.theme || '',
      instructions: phase.testDetails?.instructions || '',
      submissionNote: phase.testDetails?.submissionNote || '',
    });
  }

  async function handleSavePhaseInfo(phaseId: string) {
    if (!phaseDraft.title.trim() || !phaseDraft.shortDescription.trim()) {
      setPhaseActionError('Le titre et la description de la phase sont obligatoires.');
      return;
    }
    setPhaseActionError('');
    setNotice('');
    setPhaseSavingId(phaseId);
    try {
      const res = await fetchApiJson<{ phase: CompetitionPhase }>(
        `/api/admin/phases/${phaseId}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            title: phaseDraft.title.trim(),
            shortDescription: phaseDraft.shortDescription.trim(),
            testDetails: {
              instructionsTitle: phaseDraft.instructionsTitle.trim(),
              theme: phaseDraft.theme.trim(),
              instructions: phaseDraft.instructions.trim(),
              submissionNote: phaseDraft.submissionNote.trim(),
            },
          }),
        },
      );
      if (res?.phase) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                phases: prev.phases.map((p) => (p.id === phaseId ? res.phase : p)),
              }
            : prev,
        );
      }
      await Promise.all([loadOverview(), refreshSiteConfig()]);
      setEditingPhaseId(null);
      setNotice('Informations et consignes de la phase enregistrées.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setPhaseActionError(msg);
      setNotice(msg);
    } finally {
      setPhaseSavingId(null);
    }
  }

  async function handleInspectSubmission(item: AdminSubmissionItem) {
    setInspectingItem(item);
    setInspectingAccess(null);
    setInspectEngagement(null);
    setInspectError('');
    setReviewError('');
    setReviewNoteDraft(item.organizerNote || '');
    setReviewNote1Draft('');
    setReviewNote2Draft('');
    setReviewVideo1Draft('');
    setReviewVideo2Draft('');
    setPurgeConfirmSlot(null);
    setPurgeLoadingSlot(null);
    setInspectLoading(true);
    try {
      const [access, engagement] = await Promise.all([
        fetchApiJson<AdminSubmissionAccess>(
          `/api/admin/submissions/${item.id}/download`,
          {
            headers: buildAuthHeaders(),
          },
        ),
        fetchApiJson<{
          published: boolean;
          shortCode: string | null;
          heartsCount: number;
          reactions: Record<PublicReactionKind, number>;
          comments: PublicEncouragementComment[];
        }>(`/api/admin/public-videos/${encodeURIComponent(item.registrationId)}/engagement`, {
          headers: buildAuthHeaders(),
        }).catch(() => null),
      ]);
      setInspectingAccess(access);
      if (engagement) setInspectEngagement(engagement);
      setReviewNote1Draft(access.text1Note || '');
      setReviewNote2Draft(access.text2Note || '');
      setReviewVideo1Draft(access.video1?.note || '');
      setReviewVideo2Draft(access.video2?.note || '');
    } catch (err) {
      setInspectError(
        err instanceof Error
          ? err.message
          : 'Impossible de récupérer ce dépôt pour le moment.',
      );
    } finally {
      setInspectLoading(false);
    }
  }

  async function handleTogglePublishSubmission(item: AdminSubmissionItem) {
    const nextPublished = !item.publishedToGallery;
    setPublishingSubmissionId(item.id);
    setNotice('');
    setReviewError('');
    try {
      const res = await fetchApiJson<{
        ok: boolean;
        entry: PublishedCandidateVideoEntry;
      }>(`/api/admin/public-videos/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ published: nextPublished }),
      });

      setSubmissions((prev) =>
        prev.map((s) =>
          s.id === item.id
            ? {
                ...s,
                publishedToGallery: res.entry.published,
                shortCode: res.entry.shortCode,
              }
            : s.registrationId === item.registrationId
              ? { ...s, publishedToGallery: false }
              : s,
        ),
      );
      setInspectingItem((prev) =>
        prev && prev.id === item.id
          ? {
              ...prev,
              publishedToGallery: res.entry.published,
              shortCode: res.entry.shortCode,
            }
          : prev,
      );
      setInspectEngagement((prev) =>
        prev
          ? { ...prev, published: res.entry.published, shortCode: res.entry.shortCode }
          : {
              published: res.entry.published,
              shortCode: res.entry.shortCode,
              heartsCount: item.heartsCount || 0,
              reactions: { bravo: 0, eloquent: 0, inspirant: 0, coup_de_coeur: 0 },
              comments: [],
            },
      );
      setNotice(
        res.entry.published
          ? `Les vidéos de ${item.candidateName} sont désormais en ligne (/v/${res.entry.shortCode}).`
          : `Les vidéos de ${item.candidateName} ont été retirées de la galerie publique.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Impossible de modifier la publication des vidéos.';
      setReviewError(msg);
      setNotice(msg);
    } finally {
      setPublishingSubmissionId(null);
    }
  }

  function handleCopyShortLink(itemId: string, shortCode: string) {
    const url = `${window.location.origin}/v/${shortCode}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
      setCopiedShortUrlId(itemId);
      setTimeout(() => setCopiedShortUrlId(null), 2200);
    }
  }

  async function handleDeletePublicComment(registrationId: string, commentId: string) {
    setDeletingCommentId(commentId);
    try {
      const res = await fetchApiJson<{
        ok: boolean;
        comments: PublicEncouragementComment[];
      }>(
        `/api/admin/public-videos/${encodeURIComponent(registrationId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: 'DELETE',
          headers: buildAuthHeaders(),
        },
      );
      setInspectEngagement((prev) =>
        prev ? { ...prev, comments: res.comments } : prev,
      );
      setSubmissions((prev) =>
        prev.map((s) =>
          s.registrationId === registrationId
            ? { ...s, commentsCount: res.comments.length }
            : s,
        ),
      );
      setNotice('Commentaire d’encouragement supprimé.');
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Impossible de supprimer ce commentaire.',
      );
    } finally {
      setDeletingCommentId(null);
    }
  }

  async function performAdminVideoUpload(params: {
    registrationId: string;
    phaseId: string;
    slot: 1 | 2;
    file: File;
    onProgress: (pct: number) => void;
  }): Promise<{ submissionId: string; access: AdminSubmissionAccess }> {
    const check = validateSubmissionFileClient(params.file, { videoOnly: true });
    if (check.ok === false) {
      throw new Error(check.error);
    }

    params.onProgress(2);
    const init = await fetchApiJson<{
      uploadMode: 'supabase_signed' | 'local_server';
      storagePath: string;
      token: string;
      signedUrl: string;
      normalizedMimeType: string;
    }>('/api/admin/submissions/video-init', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        registrationId: params.registrationId,
        phaseId: params.phaseId,
        videoSlot: params.slot,
        fileName: params.file.name,
        mimeType: check.mimeType,
        sizeBytes: params.file.size,
      }),
    });

    await uploadFileToSignedStorageUrl({
      path: init.storagePath,
      token: init.token,
      signedUrl: init.signedUrl,
      uploadMode: init.uploadMode,
      file: params.file,
      contentType: init.normalizedMimeType || check.mimeType,
      onProgress: params.onProgress,
    });

    const completed = await fetchApiJson<{
      ok: boolean;
      submissionId: string;
      access: AdminSubmissionAccess;
    }>('/api/admin/submissions/video-complete', {
      method: 'POST',
      headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        registrationId: params.registrationId,
        phaseId: params.phaseId,
        videoSlot: params.slot,
        storagePath: init.storagePath,
        fileName: params.file.name,
        mimeType: init.normalizedMimeType || check.mimeType,
        sizeBytes: params.file.size,
      }),
    });

    params.onProgress(100);
    await loadSubmissions();
    return {
      submissionId: completed.submissionId,
      access: completed.access,
    };
  }

  async function handleInspectSlotUpload(slot: 1 | 2, file: File | null) {
    if (!file || !inspectingItem) return;
    setInspectUploadSlot(slot);
    setInspectUploadProgress(0);
    setInspectUploadError('');
    try {
      const result = await performAdminVideoUpload({
        registrationId: inspectingItem.registrationId,
        phaseId: inspectingItem.phaseId,
        slot,
        file,
        onProgress: (pct) => setInspectUploadProgress(pct),
      });
      setInspectingAccess(result.access);
      setNotice(`Vidéo ${slot} importée pour ${inspectingItem.candidateName}.`);
    } catch (err) {
      setInspectUploadError(
        err instanceof Error
          ? err.message
          : `Impossible d'importer la Vidéo ${slot}.`,
      );
    } finally {
      setInspectUploadSlot(null);
      setInspectUploadProgress(null);
    }
  }

  async function loadVideoManagerCandidateAccess(
    registrationId: string,
    phaseId: 'phase-1' | 'phase-2',
    submissionList: AdminSubmissionItem[] = submissions,
  ) {
    setVideoManagerAccess(null);
    setVideoManagerError('');
    if (!registrationId) return;
    const matched = submissionList.find(
      (s) => s.registrationId === registrationId && s.phaseId === phaseId,
    );
    if (!matched) {
      return;
    }
    setVideoManagerLoading(true);
    try {
      const access = await fetchApiJson<AdminSubmissionAccess>(
        `/api/admin/submissions/${matched.id}/download`,
        { headers: buildAuthHeaders() },
      );
      setVideoManagerAccess(access);
    } catch (err) {
      setVideoManagerError(
        err instanceof Error
          ? err.message
          : 'Impossible de charger les vidéos de ce candidat.',
      );
    } finally {
      setVideoManagerLoading(false);
    }
  }

  function openCandidateVideoManager(
    registrationId?: string,
    phaseId: 'phase-1' | 'phase-2' = 'phase-1',
  ) {
    const eligible = (data?.registrations || []).filter(
      (r) => r.progression?.decision !== 'eliminated',
    );
    const targetRegId = registrationId || eligible[0]?.id || '';
    setVideoManagerRegId(targetRegId);
    setVideoManagerPhaseId(phaseId);
    setVideoManagerError('');
    setVideoManagerUploadSlot(null);
    setVideoManagerProgress(null);
    setVideoManagerOpen(true);
    void loadVideoManagerCandidateAccess(targetRegId, phaseId);
  }

  async function handleManagerSlotUpload(slot: 1 | 2, file: File | null) {
    if (!file || !videoManagerRegId) return;
    setVideoManagerUploadSlot(slot);
    setVideoManagerProgress(0);
    setVideoManagerError('');
    try {
      const result = await performAdminVideoUpload({
        registrationId: videoManagerRegId,
        phaseId: videoManagerPhaseId,
        slot,
        file,
        onProgress: (pct) => setVideoManagerProgress(pct),
      });
      setVideoManagerAccess(result.access);
      const reg = data?.registrations.find((r) => r.id === videoManagerRegId);
      setNotice(
        `Vidéo ${slot} importée pour ${reg ? `${reg.firstName} ${reg.lastName}` : 'le candidat'}.`,
      );
    } catch (err) {
      setVideoManagerError(
        err instanceof Error
          ? err.message
          : `Impossible d'importer la Vidéo ${slot}.`,
      );
    } finally {
      setVideoManagerUploadSlot(null);
      setVideoManagerProgress(null);
    }
  }

  async function handleUpdateSubmissionReview(
    submissionId: string,
    patch: {
      status?: SubmissionStatus;
      organizerNote?: string;
      textSlot?: 1 | 2;
      videoSlot?: 1 | 2;
    },
  ) {
    setReviewSaving(true);
    setReviewError('');
    try {
      const res = await fetchApiJson<{
        submission: {
          id: string;
          status: SubmissionStatus;
          organizerNote: string;
          updatedAt: string;
          text1Status?: SubmissionStatus;
          text2Status?: SubmissionStatus;
          text1Note?: string;
          text2Note?: string;
          video1Status?: SubmissionStatus;
          video2Status?: SubmissionStatus;
          video1Note?: string;
          video2Note?: string;
        };
      }>(`/api/admin/submissions/${submissionId}`, {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(patch),
      });
      setSubmissions((prev) =>
        prev.map((s) =>
          s.id === submissionId
            ? {
                ...s,
                status: res.submission.status,
                organizerNote: res.submission.organizerNote,
                updatedAt: res.submission.updatedAt,
                ...(res.submission.text1Status !== undefined
                  ? { text1Status: res.submission.text1Status }
                  : {}),
                ...(res.submission.text2Status !== undefined
                  ? { text2Status: res.submission.text2Status }
                  : {}),
                ...(res.submission.video1Status !== undefined
                  ? { video1Status: res.submission.video1Status }
                  : {}),
                ...(res.submission.video2Status !== undefined
                  ? { video2Status: res.submission.video2Status }
                  : {}),
              }
            : s,
        ),
      );
      setInspectingItem((prev) =>
        prev && prev.id === submissionId
          ? {
              ...prev,
              status: res.submission.status,
              organizerNote: res.submission.organizerNote,
              updatedAt: res.submission.updatedAt,
              ...(res.submission.text1Status !== undefined
                ? { text1Status: res.submission.text1Status }
                : {}),
              ...(res.submission.text2Status !== undefined
                ? { text2Status: res.submission.text2Status }
                : {}),
              ...(res.submission.video1Status !== undefined
                ? { video1Status: res.submission.video1Status }
                : {}),
              ...(res.submission.video2Status !== undefined
                ? { video2Status: res.submission.video2Status }
                : {}),
            }
          : prev,
      );
      setInspectingAccess((prev) =>
        prev && prev.id === submissionId
          ? {
              ...prev,
              ...(res.submission.text1Status !== undefined
                ? { text1Status: res.submission.text1Status }
                : {}),
              ...(res.submission.text2Status !== undefined
                ? { text2Status: res.submission.text2Status }
                : {}),
              ...(res.submission.text1Note !== undefined
                ? { text1Note: res.submission.text1Note }
                : {}),
              ...(res.submission.text2Note !== undefined
                ? { text2Note: res.submission.text2Note }
                : {}),
              ...(prev.video1 && res.submission.video1Status !== undefined
                ? {
                    video1: {
                      ...prev.video1,
                      status: res.submission.video1Status,
                      ...(res.submission.video1Note !== undefined
                        ? { note: res.submission.video1Note }
                        : {}),
                    },
                  }
                : {}),
              ...(prev.video2 && res.submission.video2Status !== undefined
                ? {
                    video2: {
                      ...prev.video2,
                      status: res.submission.video2Status,
                      ...(res.submission.video2Note !== undefined
                        ? { note: res.submission.video2Note }
                        : {}),
                    },
                  }
                : {}),
            }
          : prev,
      );
      setNotice(
        patch.videoSlot
          ? `Évaluation de la Vidéo ${patch.videoSlot} enregistrée.`
          : patch.textSlot
            ? `Évaluation du Texte ${patch.textSlot} enregistrée.`
            : 'Évaluation du dépôt enregistrée.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mise à jour impossible.';
      setReviewError(msg);
      setNotice(msg);
    } finally {
      setReviewSaving(false);
    }
  }

  async function handlePurgeSubmissionVideo(
    submissionId: string,
    videoSlot: 1 | 2,
  ) {
    setPurgeLoadingSlot(videoSlot);
    setReviewError('');
    try {
      const res = await fetchApiJson<{
        ok: boolean;
        freedBytes: number;
        status: SubmissionStatus;
        organizerNote: string;
      }>(`/api/admin/submissions/${submissionId}/video/${videoSlot}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
      setPurgeConfirmSlot(null);

      setInspectingAccess((prev) =>
        prev && prev.id === submissionId
          ? {
              ...prev,
              ...(videoSlot === 1 ? { video1: null } : { video2: null }),
            }
          : prev,
      );
      if (videoSlot === 1) setReviewVideo1Draft('');
      else setReviewVideo2Draft('');

      setInspectingItem((prev) =>
        prev && prev.id === submissionId
          ? {
              ...prev,
              status: res.status,
              organizerNote: res.organizerNote,
              ...(videoSlot === 1
                ? { video1Name: null, video1SizeBytes: null, video1Status: undefined }
                : { video2Name: null, video2SizeBytes: null, video2Status: undefined }),
            }
          : prev,
      );

      await loadSubmissions();
      setNotice(
        `Vidéo ${videoSlot} supprimée du stockage (${formatFileSize(res.freedBytes)} libérés). Les textes restent intacts.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Impossible de supprimer cette vidéo pour le moment.';
      setReviewError(msg);
      setNotice(msg);
    } finally {
      setPurgeLoadingSlot(null);
    }
  }

  function resetResourceForm() {
    setEditingResourceId(null);
    setResTitle('');
    setResBody('');
    setResKind('tool');
    setResActionLabel('');
    setResActionUrl('');
    setResPinned(true);
    setResActive(true);
    setDepotResourcesError('');
  }

  function loadVideoCompressorPreset() {
    setEditingResourceId(null);
    setResKind('tool');
    setResTitle('Réduire la taille de votre vidéo (max 100 Mo / conseillé ≤ 50 Mo)');
    setResBody(
      "Le dépôt vidéo direct accepte jusqu'à 100 Mo par vidéo (50 Mo conseillés pour un envoi rapide et fluide sur le Plan Gratuit Supabase). Compressez votre vidéo sur Android avec Proton Video Compressor avant l'envoi tout en gardant un son clair.",
    );
    setResActionLabel('Télécharger Proton Video Compressor (Play Store)');
    setResActionUrl(
      'https://play.google.com/store/apps/details?id=com.arthur.hritik.proton.video.compressor',
    );
    setResPinned(true);
    setResActive(true);
    setDepotResourcesError('');
  }

  function startEditResource(item: DepotResourceItem) {
    setEditingResourceId(item.id);
    setResTitle(item.title);
    setResBody(item.body);
    setResKind(item.kind);
    setResActionLabel(item.actionLabel || '');
    setResActionUrl(item.actionUrl || '');
    setResPinned(Boolean(item.pinned));
    setResActive(item.active !== false);
    setDepotResourcesError('');
  }

  async function saveDepotResourcesList(
    nextList: DepotResourceItem[],
    successMsg: string,
  ) {
    setDepotResourcesSaving(true);
    setDepotResourcesError('');
    setNotice('');
    try {
      const res = await fetchApiJson<{
        siteDisplay: SiteDisplayConfig;
        depotResources: DepotResourceItem[];
      }>('/api/admin/depot-resources', {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ resources: nextList }),
      });

      setDepotResources(res.depotResources);
      depotResourcesInitializedRef.current = true;
      setData((prev) =>
        prev
          ? {
              ...prev,
              settings: {
                ...prev.settings,
                siteDisplay: res.siteDisplay,
              },
            }
          : prev,
      );
      await refreshSiteConfig();
      setNotice(successMsg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Impossible d'enregistrer les notes et outils du dépôt.";
      setDepotResourcesError(msg);
    } finally {
      setDepotResourcesSaving(false);
    }
  }

  async function handleSubmitDepotResource(e: FormEvent) {
    e.preventDefault();
    const cleanTitle = resTitle.trim();
    const cleanBody = resBody.trim();
    const cleanUrl = resActionUrl.trim();
    const cleanLabel = resActionLabel.trim();

    if (!cleanTitle || !cleanBody) {
      setDepotResourcesError('Renseignez le titre et le message explicatif.');
      return;
    }

    if (cleanUrl) {
      try {
        const parsed = new URL(cleanUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('bad protocol');
        }
      } catch {
        setDepotResourcesError(
          'Le lien du bouton doit commencer par https:// ou http://.',
        );
        return;
      }
    }

    const nowIso = new Date().toISOString();
    if (editingResourceId) {
      const nextList = depotResources.map((item) =>
        item.id === editingResourceId
          ? {
              ...item,
              title: cleanTitle,
              body: cleanBody,
              kind: resKind,
              actionUrl: cleanUrl || undefined,
              actionLabel: cleanUrl ? cleanLabel || 'Ouvrir le lien' : undefined,
              pinned: resPinned,
              active: resActive,
              updatedAt: nowIso,
            }
          : item,
      );
      await saveDepotResourcesList(
        nextList,
        'Carte d’information mise à jour dans l’espace dépôt.',
      );
      resetResourceForm();
    } else {
      const newItem: DepotResourceItem = {
        id:
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `res-${Date.now()}`,
        title: cleanTitle,
        body: cleanBody,
        kind: resKind,
        ...(cleanUrl
          ? { actionUrl: cleanUrl, actionLabel: cleanLabel || 'Ouvrir le lien' }
          : {}),
        pinned: resPinned,
        active: resActive,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await saveDepotResourcesList(
        [newItem, ...depotResources],
        'Information et bouton publiés dans l’espace dépôt des candidats.',
      );
      resetResourceForm();
    }
  }

  async function handleToggleResourceActive(id: string) {
    const nextList = depotResources.map((item) =>
      item.id === id ? { ...item, active: !item.active } : item,
    );
    await saveDepotResourcesList(
      nextList,
      'Visibilité de la carte mise à jour sur /depot.',
    );
  }

  async function handleToggleResourcePinned(id: string) {
    const nextList = depotResources.map((item) =>
      item.id === id ? { ...item, pinned: !item.pinned } : item,
    );
    await saveDepotResourcesList(nextList, 'Épinglage mis à jour.');
  }

  async function handleDeleteResource(id: string) {
    const nextList = depotResources.filter((item) => item.id !== id);
    if (editingResourceId === id) {
      resetResourceForm();
    }
    await saveDepotResourcesList(
      nextList,
      'Carte supprimée de l’espace dépôt.',
    );
  }

  async function handleToggleContactStatus(item: ContactMessageRecord) {
    const nextStatus = item.status === 'traite' ? 'non_lu' : 'traite';
    setContactSavingId(item.id);
    setContactActionError('');
    setNotice('');
    try {
      const res = await fetchApiJson<{ contact: ContactMessageRecord }>(
        `/api/admin/contacts/${encodeURIComponent(item.id)}`,
        {
          method: 'PATCH',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      setData((prev) =>
        prev
          ? {
              ...prev,
              contacts: prev.contacts.map((c) =>
                c.id === item.id ? res.contact : c,
              ),
            }
          : prev,
      );
      setNotice(
        nextStatus === 'traite'
          ? `Signalement de ${item.name} marqué comme traité.`
          : `Signalement de ${item.name} rouvert en non lu.`,
      );
    } catch (err) {
      setContactActionError(
        err instanceof Error
          ? err.message
          : 'Impossible de mettre à jour le statut de ce message.',
      );
    } finally {
      setContactSavingId(null);
    }
  }

  function exportSubmissionsCsv() {
    if (!filteredSubmissions.length) return;
    const headers = [
      'Référence',
      'Candidat',
      'Filière',
      'Niveau',
      'Phase',
      'Statut Texte 1',
      'Statut Texte 2',
      'Vidéo 1',
      'Statut Vidéo 1',
      'Vidéo 2',
      'Statut Vidéo 2',
      'Poids total vidéos (octets)',
      'Statut global',
      'Note interne',
      'Date dépôt',
    ];
    const rows = filteredSubmissions.map((s) => [
      s.referenceCode,
      s.candidateName,
      s.candidateDepartment,
      s.candidateStudyLevel,
      `Phase ${s.phaseNumber} — ${s.phaseTitle}`,
      s.text1Status ? SUBMISSION_STATUS_META[s.text1Status].label : 'Non soumis',
      s.text2Status ? SUBMISSION_STATUS_META[s.text2Status].label : 'Non soumis',
      s.video1Name || '',
      s.video1Status ? SUBMISSION_STATUS_META[s.video1Status].label : 'Non soumise',
      s.video2Name || '',
      s.video2Status ? SUBMISSION_STATUS_META[s.video2Status].label : 'Non soumise',
      s.totalFileBytes ?? s.sizeBytes ?? 0,
      SUBMISSION_STATUS_META[s.status].label,
      s.organizerNote || '',
      s.updatedAt,
    ]);
    const csvContent = [headers, ...rows]
      .map((row) =>
        row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(';'),
      )
      .join('\r\n');

    const bom = '\uFEFF';
    const blob = new Blob([bom + csvContent], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `depots-ucaep-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    setGasTestMsg('');
    setGasTestError('');
    try {
      await fetchApiJson('/api/admin/settings', {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ googleAppsScriptUrl: gasUrl }),
      });
      setNotice('Lien Google Sheets enregistré dans la base.');
      await loadOverview();
    } catch (err) {
      setGasTestError(err instanceof Error ? err.message : "Impossible d'enregistrer.");
    }
  }

  async function handleTestGas() {
    setGasTestMsg('');
    setGasTestError('');
    try {
      const res = await fetchApiJson<{ ok: boolean; service: string }>(
        '/api/admin/test-gas',
        {
          method: 'POST',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ url: gasUrl }),
        },
      );
      setGasTestMsg(`Connexion réussie (${res.service}).`);
    } catch (err) {
      setGasTestError(
        err instanceof Error
          ? err.message
          : 'Impossible de joindre le script Google Sheets.',
      );
    }
  }

  async function handleApplySiteConfig(
    overrideMode?: SiteDisplayMode,
    overridePhaseId?: string,
  ) {
    const targetMode = overrideMode || draftSiteMode;
    const targetPhaseId = overridePhaseId || draftActivePhaseId;
    setSiteConfigSaving(true);
    setSiteConfigError('');
    setNotice('');

    try {
      const res = await fetchApiJson<{
        siteDisplay: SiteDisplayConfig;
        phases?: CompetitionPhase[];
      }>('/api/admin/site-config', {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          mode: targetMode,
          activePhaseId: targetPhaseId,
          customNotice: draftCustomNotice,
          alsoRevealPhase:
            targetMode === 'phase_single_page' ? autoRevealOnSwitch : false,
          alsoOpenSubmissions:
            targetMode === 'phase_single_page' && targetPhaseId !== 'phase-3'
              ? autoOpenSubmissionsOnSwitch
              : false,
        }),
      });

      setDraftSiteMode(res.siteDisplay.mode);
      setDraftActivePhaseId(res.siteDisplay.activePhaseId);
      setDraftCustomNotice(res.siteDisplay.customNotice || '');
      siteDraftInitializedRef.current = true;

      setData((prev) =>
        prev
          ? {
              ...prev,
              phases: res.phases || prev.phases,
              settings: {
                ...prev.settings,
                siteDisplay: res.siteDisplay,
              },
            }
          : prev,
      );

      await Promise.all([loadOverview(), refreshSiteConfig()]);

      if (res.siteDisplay.mode === 'multi_page') {
        setNotice(
          'Interface publique basculée en mode Site complet (Multi-pages · Inscriptions).',
        );
      } else {
        const chosenPhase = (res.phases || data?.phases || []).find(
          (p) => p.id === res.siteDisplay.activePhaseId,
        );
        setNotice(
          `Site public transformé en Page Unique centrée sur la Phase ${chosenPhase?.number || ''} (${chosenPhase?.title || res.siteDisplay.activePhaseId}).`,
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Impossible d'appliquer cette interface sur le site.";
      setSiteConfigError(msg);
      setNotice(msg);
    } finally {
      setSiteConfigSaving(false);
    }
  }

  function getCandidatePhaseLabel(phaseId: CompetitionPhaseId): string {
    if (phaseId === 'phase-3') return "Phase 03 · L'Éloquence (Finale)";
    if (phaseId === 'phase-2') return 'Phase 02 · La Connaissance';
    return 'Phase 01 · La Plume';
  }

  function getNextPhaseId(phaseId: CompetitionPhaseId): CompetitionPhaseId | null {
    if (phaseId === 'phase-1') return 'phase-2';
    if (phaseId === 'phase-2') return 'phase-3';
    return null;
  }

  function openProgressionModal(candidate: RegistrationRecord) {
    const prog = candidate.progression;
    setEditingCandidate(candidate);
    setProgPhaseDraft(prog?.currentPhaseId || 'phase-1');
    setProgDecisionDraft(prog?.decision || 'active');
    setProgScoreDraft(prog?.score || '');
    setProgRecommendationDraft(prog?.recommendation || '');
    setProgModalError('');
  }

  async function saveCandidateProgression(
    registrationId: string,
    payload: {
      currentPhaseId?: CompetitionPhaseId;
      decision?: CandidateAdmissionDecision;
      score?: string;
      recommendation?: string;
    },
    successNotice: string,
  ): Promise<boolean> {
    setProgressionSavingId(registrationId);
    setProgModalError('');
    setNotice('');
    try {
      const res = await fetchApiJson<{
        ok: boolean;
        progression: CandidateProgressionRecord;
      }>(`/api/admin/registrations/${registrationId}/progression`, {
        method: 'PATCH',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });

      setData((prev) =>
        prev
          ? {
              ...prev,
              registrations: prev.registrations.map((r) =>
                r.id === registrationId ? { ...r, progression: res.progression } : r,
              ),
            }
          : prev,
      );
      setNotice(successNotice);
      return true;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Impossible de mettre à jour la progression du candidat.';
      setProgModalError(msg);
      setNotice(msg);
      return false;
    } finally {
      setProgressionSavingId(null);
    }
  }

  async function handleQuickPromote(candidate: RegistrationRecord) {
    const currentPhase = candidate.progression?.currentPhaseId || 'phase-1';
    const nextPhase = getNextPhaseId(currentPhase);
    if (!nextPhase) return;
    await saveCandidateProgression(
      candidate.id,
      { currentPhaseId: nextPhase, decision: 'admitted' },
      `${candidate.firstName} ${candidate.lastName} (${candidate.referenceCode}) passe en ${getCandidatePhaseLabel(nextPhase)}.`,
    );
  }

  async function handleQuickEliminate(candidate: RegistrationRecord) {
    await saveCandidateProgression(
      candidate.id,
      { decision: 'eliminated' },
      `${candidate.firstName} ${candidate.lastName} (${candidate.referenceCode}) est marqué(e) non admis(e) · accès dépôt clôturé.`,
    );
  }

  async function handleQuickReinstate(candidate: RegistrationRecord) {
    await saveCandidateProgression(
      candidate.id,
      { decision: 'active' },
      `${candidate.firstName} ${candidate.lastName} (${candidate.referenceCode}) a été réintégré(e) dans le parcours.`,
    );
  }

  async function handleModalSaveProgression(
    overrideDecision?: CandidateAdmissionDecision,
    advanceIfPossible = false,
  ) {
    if (!editingCandidate) return;
    const basePhase = progPhaseDraft;
    const targetPhase =
      advanceIfPossible && getNextPhaseId(basePhase)
        ? (getNextPhaseId(basePhase) as CompetitionPhaseId)
        : basePhase;
    const targetDecision = overrideDecision || progDecisionDraft;
    const label =
      targetDecision === 'eliminated'
        ? `${editingCandidate.firstName} ${editingCandidate.lastName} est marqué(e) non admis(e) avec note/recommandations enregistrées.`
        : targetDecision === 'admitted'
          ? `${editingCandidate.firstName} ${editingCandidate.lastName} est admis(e) en ${getCandidatePhaseLabel(targetPhase)}.`
          : `Note et consignes enregistrées pour ${editingCandidate.firstName} ${editingCandidate.lastName}.`;

    const ok = await saveCandidateProgression(
      editingCandidate.id,
      {
        currentPhaseId: targetPhase,
        decision: targetDecision,
        score: progScoreDraft,
        recommendation: progRecommendationDraft,
      },
      label,
    );
    if (ok) {
      setEditingCandidate(null);
    }
  }

  async function handleDeleteCandidatePermanently(candidate: RegistrationRecord) {
    setDeletingCandidateId(candidate.id);
    setNotice('');
    try {
      await fetchApiJson(`/api/admin/registrations/${candidate.id}`, {
        method: 'DELETE',
        headers: buildAuthHeaders(),
      });
      setData((prev) =>
        prev
          ? {
              ...prev,
              registrations: prev.registrations.filter((r) => r.id !== candidate.id),
            }
          : prev,
      );
      setDeleteConfirmId(null);
      if (editingCandidate?.id === candidate.id) {
        setEditingCandidate(null);
      }
      setNotice(
        `Le dossier ${candidate.referenceCode} (${candidate.firstName} ${candidate.lastName}) a été supprimé définitivement.`,
      );
      loadSubmissions();
    } catch (err) {
      setNotice(
        err instanceof Error
          ? err.message
          : "Impossible de supprimer définitivement l'inscription.",
      );
    } finally {
      setDeletingCandidateId(null);
    }
  }

  function exportCsv() {
    if (!data?.registrations.length) return;
    const headers = [
      'Référence',
      'Date inscription',
      'Prénom',
      'Nom',
      'E-mail',
      'Téléphone',
      'Date de naissance',
      'Genre',
      'Établissement',
      'Filière',
      'Niveau',
      'Matricule',
      'Phase actuelle',
      'Statut admission',
      'Note',
      'Recommandations jury',
      'Motivation',
      'Expérience',
      'Synchro Google Sheets',
    ];
    const rows = data.registrations.map((r) => {
      const phaseId = r.progression?.currentPhaseId || 'phase-1';
      const decision = r.progression?.decision || 'active';
      const decisionText =
        decision === 'eliminated'
          ? 'Non admis(e)'
          : decision === 'admitted'
            ? 'Admis(e)'
            : 'En lice';
      return [
        r.referenceCode,
        r.createdAt,
        r.firstName,
        r.lastName,
        r.email,
        r.phone,
        r.birthDate,
        r.gender,
        r.institution,
        r.department,
        r.studyLevel,
        r.studentId,
        getCandidatePhaseLabel(phaseId),
        decisionText,
        r.progression?.score || '',
        r.progression?.recommendation || '',
        r.motivation,
        r.readingExperience || '',
        r.syncedToGoogleSheets ? 'Oui' : 'Non',
      ];
    });
    const csvContent = [headers, ...rows]
      .map((row) =>
        row
          .map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`)
          .join(';'),
      )
      .join('\r\n');

    const bom = '\uFEFF';
    const blob = new Blob([bom + csvContent], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `inscriptions-ucaep-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const filteredCandidates = useMemo(() => {
    if (!data?.registrations) return [];
    return data.registrations.filter((r) => {
      const phaseId = r.progression?.currentPhaseId || 'phase-1';
      const decision = r.progression?.decision || 'active';

      if (candidateStageFilter === 'eliminated') {
        if (decision !== 'eliminated') return false;
      } else if (candidateStageFilter !== 'all') {
        if (decision === 'eliminated' || phaseId !== candidateStageFilter) return false;
      }

      if (!candidateSearch.trim()) return true;
      const q = candidateSearch.trim().toLowerCase();
      return (
        r.referenceCode.toLowerCase().includes(q) ||
        r.firstName.toLowerCase().includes(q) ||
        r.lastName.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.studentId.toLowerCase().includes(q) ||
        r.department.toLowerCase().includes(q) ||
        r.institution.toLowerCase().includes(q) ||
        (r.progression?.score || '').toLowerCase().includes(q)
      );
    });
  }, [data?.registrations, candidateSearch, candidateStageFilter]);

  const totalCandidatePages =
    Math.ceil(filteredCandidates.length / CANDIDATES_PER_PAGE) || 1;
  const paginatedCandidates = useMemo(() => {
    const start = (candidatePage - 1) * CANDIDATES_PER_PAGE;
    return filteredCandidates.slice(start, start + CANDIDATES_PER_PAGE);
  }, [filteredCandidates, candidatePage]);

  const stats = useMemo(() => {
    if (!data?.registrations) {
      return {
        total: 0,
        phase1Active: 0,
        phase2Admitted: 0,
        phase3Finalists: 0,
        eliminated: 0,
        byDept: {},
        byLevel: {},
      };
    }
    const byDept: Record<string, number> = {};
    const byLevel: Record<string, number> = {};
    let phase1Active = 0;
    let phase2Admitted = 0;
    let phase3Finalists = 0;
    let eliminated = 0;

    for (const r of data.registrations) {
      byDept[r.department] = (byDept[r.department] || 0) + 1;
      byLevel[r.studyLevel] = (byLevel[r.studyLevel] || 0) + 1;

      const phaseId = r.progression?.currentPhaseId || 'phase-1';
      const decision = r.progression?.decision || 'active';
      if (decision === 'eliminated') {
        eliminated += 1;
      } else if (phaseId === 'phase-3') {
        phase3Finalists += 1;
      } else if (phaseId === 'phase-2') {
        phase2Admitted += 1;
      } else {
        phase1Active += 1;
      }
    }
    return {
      total: data.registrations.length,
      phase1Active,
      phase2Admitted,
      phase3Finalists,
      eliminated,
      byDept,
      byLevel,
    };
  }, [data?.registrations]);

  const submissionStats = useMemo(() => {
    let received = 0;
    let validated = 0;
    let rejected = 0;
    let pendingT1 = 0;
    let pendingT2 = 0;
    let pendingVideos = 0;
    let bothValidated = 0;
    let anyRejected = 0;

    for (const s of submissions) {
      if (s.status === 'validated') validated += 1;
      else if (s.status === 'rejected') rejected += 1;
      else received += 1;

      if (s.text1Status === 'received') pendingT1 += 1;
      if (s.text2Status === 'received') pendingT2 += 1;
      if (s.video1Status === 'received' || s.video2Status === 'received') {
        pendingVideos += 1;
      }
      if (s.status === 'validated') {
        bothValidated += 1;
      }
      if (
        s.status === 'rejected' ||
        s.text1Status === 'rejected' ||
        s.text2Status === 'rejected' ||
        s.video1Status === 'rejected' ||
        s.video2Status === 'rejected'
      ) {
        anyRejected += 1;
      }
    }
    return {
      total: submissions.length,
      received,
      validated,
      rejected,
      pendingT1,
      pendingT2,
      pendingVideos,
      bothValidated,
      anyRejected,
    };
  }, [submissions]);

  const contactStats = useMemo(() => {
    const list = data?.contacts || [];
    let unread = 0;
    let depotUnread = 0;
    let depotTotal = 0;
    let traite = 0;
    for (const c of list) {
      const isDepot = c.subject.startsWith('[Difficulté Dépôt');
      if (isDepot) depotTotal += 1;
      if (c.status === 'traite') {
        traite += 1;
      } else {
        unread += 1;
        if (isDepot) depotUnread += 1;
      }
    }
    return {
      total: list.length,
      unread,
      depotTotal,
      depotUnread,
      traite,
    };
  }, [data?.contacts]);

  const filteredContacts = useMemo(() => {
    const list = [...(data?.contacts || [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    return list.filter((c) => {
      if (contactFilter === 'depot') {
        return c.subject.startsWith('[Difficulté Dépôt');
      }
      if (contactFilter === 'non_lu') {
        return c.status !== 'traite';
      }
      if (contactFilter === 'traite') {
        return c.status === 'traite';
      }
      return true;
    });
  }, [data?.contacts, contactFilter]);

  const filteredSubmissions = useMemo(() => {
    return submissions.filter((s) => {
      if (submissionPhaseFilter !== 'all' && s.phaseId !== submissionPhaseFilter) {
        return false;
      }
      if (submissionStatusFilter !== 'all' && s.status !== submissionStatusFilter) {
        return false;
      }
      if (submissionQueueFilter !== 'all') {
        if (submissionQueueFilter === 'pending_t1') {
          if (s.text1Status !== 'received') return false;
        } else if (submissionQueueFilter === 'pending_t2') {
          if (s.text2Status !== 'received') return false;
        } else if (submissionQueueFilter === 'pending_videos') {
          if (s.video1Status !== 'received' && s.video2Status !== 'received') {
            return false;
          }
        } else if (submissionQueueFilter === 'both_validated') {
          if (s.status !== 'validated') return false;
        } else if (submissionQueueFilter === 'rejected') {
          if (
            s.status !== 'rejected' &&
            s.text1Status !== 'rejected' &&
            s.text2Status !== 'rejected' &&
            s.video1Status !== 'rejected' &&
            s.video2Status !== 'rejected'
          ) {
            return false;
          }
        }
      }
      if (submissionSearch.trim()) {
        const q = submissionSearch.trim().toLowerCase();
        return (
          s.referenceCode.toLowerCase().includes(q) ||
          s.candidateName.toLowerCase().includes(q) ||
          s.candidateDepartment.toLowerCase().includes(q) ||
          (s.fileName || '').toLowerCase().includes(q) ||
          (s.video1Name || '').toLowerCase().includes(q) ||
          (s.video2Name || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [
    submissions,
    submissionPhaseFilter,
    submissionStatusFilter,
    submissionQueueFilter,
    submissionSearch,
  ]);

  if (!token) {
    return (
      <div className="py-20 bg-ucaep-paper">
        <div className="max-w-md mx-auto px-4">
          <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm space-y-6">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-widest text-ucaep-green">
                Équipe UCAEP
              </p>
              <h1 className="font-serif text-3xl font-semibold text-ucaep-brown">
                Espace organisateurs
              </h1>
              <p className="text-sm text-ucaep-ink/75">
                Modifier les annonces, ouvrir ou fermer les phases du concours et suivre les inscriptions reçues.
              </p>
            </div>

            {authError && (
              <p className="p-3 text-sm bg-red-50 text-red-900 border border-red-800/20 rounded-sm">
                {authError}
              </p>
            )}

            <form onSubmit={handleLogin} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="org-code"
                  className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                >
                  Code d&apos;accès
                </label>
                <input
                  id="org-code"
                  type="password"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  placeholder="Entrez le code de l'équipe"
                  required
                  className="w-full px-3.5 py-2.5 text-sm border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="w-full py-3 text-sm font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors"
              >
                Se connecter
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="py-24 bg-ucaep-paper">
        <div className="max-w-lg mx-auto px-4 text-center space-y-6">
          <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm space-y-5">
            <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
              Chargement des données du concours
            </h2>
            {authError ? (
              <div className="space-y-4 text-left">
                <div className="p-4 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-900 wrap-break-word whitespace-pre-line leading-relaxed font-mono">
                  {authError}
                </div>
                <button
                  type="button"
                  onClick={() => loadOverview(token)}
                  disabled={isRefreshing}
                  className="w-full py-2.5 text-sm font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors disabled:opacity-50"
                >
                  {isRefreshing ? 'Connexion en cours...' : 'Réessayer la connexion'}
                </button>
                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="text-xs text-ucaep-ink/60 hover:text-ucaep-brown underline"
                  >
                    Se déconnecter / Changer de code
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-6 gap-3">
                <RefreshCw className="w-8 h-8 text-ucaep-brown animate-spin" />
                <p className="text-sm text-ucaep-ink/75">
                  Synchronisation avec la base de données PostgreSQL...
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="py-14 bg-ucaep-paper">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-ucaep-brown/15 pb-6">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-widest text-ucaep-green">
              Équipe UCAEP · Organisation
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-serif text-3xl sm:text-4xl font-semibold text-ucaep-brown">
                Gestion du concours
              </h1>
              {data?.databaseConnected ? (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span>Base PostgreSQL connectée (Supabase)</span>
                </div>
              ) : (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-full bg-amber-50 text-amber-800 border border-amber-300">
                  <span className="w-2 h-2 rounded-full bg-amber-500" />
                  <span>Mode dégradé local (DATABASE_URL non configuré)</span>
                </div>
              )}
              {lastSyncedAt && (
                <span className="text-[11px] text-ucaep-ink/60 hidden md:inline">
                  Synchro : {lastSyncedAt.toLocaleTimeString('fr-FR')}
                </span>
              )}
              <button
                type="button"
                onClick={() => loadOverview()}
                disabled={isRefreshing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm border border-ucaep-brown/20 bg-white text-ucaep-brown hover:bg-ucaep-paper transition-colors disabled:opacity-50"
                title="Actualiser les données immédiatement"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>Actualiser</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm border border-ucaep-brown/20 text-ucaep-brown hover:bg-ucaep-brown/5 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Déconnexion</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-ucaep-ivory/45 rounded-sm border border-ucaep-brown/12">
            {(
              [
                ['interface', 'Interface du site'],
                ['annonces', 'Annonces'],
                ['actualites', `Actualités (${data.news.length})`],
                ['parcours', 'Phases'],
                ['candidats', `Inscrits (${data.registrations.length})`],
                ['depots', `Dépôts${submissions.length ? ` (${submissions.length})` : ''}`],
                [
                  'messages',
                  contactStats.unread > 0
                    ? `Messages & Difficultés (${contactStats.unread})`
                    : `Messages (${contactStats.total})`,
                ],
                ['config', 'Paramètres'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => selectTab(id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  tab === id
                    ? 'bg-ucaep-brown text-ucaep-paper'
                    : 'text-ucaep-brown hover:bg-white/60'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Bandeau d'état rapide de l'interface publique */}
        {(() => {
          const liveConfig = data.settings?.siteDisplay || {
            mode: 'multi_page' as SiteDisplayMode,
            activePhaseId: 'phase-1',
          };
          const livePhase = data.phases.find((p) => p.id === liveConfig.activePhaseId);
          return (
            <div className="px-5 py-3.5 bg-white border border-ucaep-brown/15 rounded-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <span className="font-semibold uppercase tracking-wider text-ucaep-brown/70">
                  Interface publique en ligne :
                </span>
                {liveConfig.mode === 'phase_single_page' ? (
                  <span className="font-semibold text-ucaep-green">
                    Page Unique — Phase {livePhase?.number} : {livePhase?.title}
                  </span>
                ) : (
                  <span className="font-semibold text-ucaep-brown">
                    Site Complet (Multi-pages · Inscriptions)
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {tab !== 'interface' && (
                  <button
                    type="button"
                    onClick={() => selectTab('interface')}
                    className="text-xs font-semibold text-ucaep-brown underline hover:text-ucaep-gold"
                  >
                    Réorganiser l&apos;interface du site
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setPreviewKey((k) => k + 1);
                    setPreviewOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-ucaep-paper text-ucaep-brown hover:border-ucaep-gold transition-colors"
                >
                  <Eye className="w-3.5 h-3.5 text-ucaep-green" />
                  <span>Aperçu visiteur</span>
                </button>
                <Link
                  to="/"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm bg-ucaep-ivory/70 text-ucaep-brown hover:bg-ucaep-gold/30 transition-colors"
                >
                  <span>Voir le site public</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          );
        })()}

        {/* Bandeau KPI Cockpit Pro */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 sm:p-5 bg-white border border-ucaep-brown/15 rounded-sm space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ucaep-brown/70">
              01 · Inscrits ENSET
            </p>
            <p className="font-serif text-3xl font-bold text-ucaep-brown tabular-nums">
              {stats.total}
            </p>
            <p className="text-xs text-ucaep-ink/70 tabular-nums">
              {Object.keys(stats.byDept).length} filière(s) représentée(s)
            </p>
          </div>

          <div className="p-4 sm:p-5 bg-white border border-ucaep-brown/15 rounded-sm space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ucaep-brown/70">
              02 · Dépôts reçus
            </p>
            <p className="font-serif text-3xl font-bold text-ucaep-brown tabular-nums">
              {submissionStats.total}
            </p>
            <p className="text-xs text-ucaep-ink/70 tabular-nums">
              T1 en attente : {submissionStats.pendingT1} · T2 : {submissionStats.pendingT2}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setSubmissionQueueFilter('pending_t1');
              selectTab('depots');
            }}
            className="text-left p-4 sm:p-5 bg-white border border-ucaep-brown/15 hover:border-ucaep-gold rounded-sm space-y-1 transition-colors"
          >
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-800">
              03 · File d&apos;attente jury
            </p>
            <p className="font-serif text-3xl font-bold text-amber-800 tabular-nums">
              {submissionStats.received}
            </p>
            <p className="text-xs font-medium text-ucaep-brown underline">
              Ouvrir la file de validation →
            </p>
          </button>

          <div className="p-4 sm:p-5 bg-white border border-ucaep-brown/15 rounded-sm space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ucaep-green">
              04 · Validés complets
            </p>
            <p className="font-serif text-3xl font-bold text-ucaep-green tabular-nums">
              {submissionStats.bothValidated}
            </p>
            <p className="text-xs text-ucaep-ink/70 tabular-nums">
              {submissionStats.anyRejected} dossier(s) à reprendre
            </p>
          </div>
        </div>

        {contactStats.unread > 0 && tab !== 'messages' && (
          <div className="px-5 py-3 bg-[#FBF6EB] border border-ucaep-gold/50 rounded-sm flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="text-ucaep-brown font-medium tabular-nums">
              <strong>{contactStats.unread}</strong> message(s) non lu(s) dont{' '}
              <strong>{contactStats.depotUnread}</strong> difficulté(s) signalée(s) depuis l&apos;espace de dépôt.
            </span>
            <button
              type="button"
              onClick={() => {
                setContactFilter(contactStats.depotUnread > 0 ? 'depot' : 'non_lu');
                selectTab('messages');
              }}
              className="font-semibold text-ucaep-brown underline hover:text-ucaep-gold whitespace-nowrap shrink-0"
            >
              Consulter les signalements →
            </button>
          </div>
        )}

        {data && data.databaseConnected === false && (
          <div className="p-4 bg-amber-50 border-l-4 border-amber-500 text-amber-900 rounded-sm text-sm space-y-1.5 shadow-xs">
            <p className="font-semibold flex items-center gap-2 text-amber-900">
              <span>⚠️ Base de données PostgreSQL non connectée sur cet environnement</span>
            </p>
            <p className="text-xs text-amber-800 leading-relaxed">
              La variable <code className="bg-amber-100 px-1 py-0.5 rounded font-mono font-bold">DATABASE_URL</code> n&apos;est pas détectée (si vous êtes sur Vercel : configurez-la dans <em>Project Settings &gt; Environment Variables</em>).
              Sans cette connexion, les données sont stockées temporairement et seront remises à zéro à chaque redémarrage ou reconnexion.
            </p>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="sticky top-3 z-40 p-3.5 text-sm bg-white text-ucaep-green border border-ucaep-green/40 rounded-sm shadow-md"
          >
            {notice}
          </div>
        )}

        {/* ONGLET INTERFACE DU SITE */}
        {tab === 'interface' && (
          <div className="space-y-8">
            <div className="p-6 sm:p-8 bg-white border border-ucaep-brown/15 rounded-sm space-y-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-ucaep-brown/12 pb-5">
                <div className="space-y-1.5 max-w-2xl">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                    Pilotage de l&apos;architecture publique
                  </p>
                  <h2 className="font-serif text-2xl sm:text-3xl font-semibold text-ucaep-brown">
                    Basculer entre site complet et page unique par phase
                  </h2>
                  <p className="text-sm text-ucaep-ink/75 leading-relaxed">
                    Après la clôture des inscriptions, sélectionnez la phase en cours
                    pour transformer immédiatement l&apos;ensemble du site public en une
                    page unique dédiée exclusivement à cette phase (consignes, barème,
                    dépôt en ligne et annonces). L&apos;accès à{' '}
                    <span className="font-mono text-xs">/gestion</span> reste toujours
                    disponible.
                  </p>
                </div>
                <Link
                  to="/"
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-sm border border-ucaep-brown/25 text-ucaep-brown hover:bg-ucaep-paper shrink-0"
                >
                  <span>Ouvrir le site public</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </Link>
              </div>

              {siteConfigError && (
                <div
                  role="alert"
                  className="p-4 bg-red-50 border border-red-300 rounded-sm text-sm text-red-900 flex items-start gap-3"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{siteConfigError}</span>
                </div>
              )}

              {/* 4 cartes cliquables : Site complet OR Page unique Phase 1 / 2 / 3 */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <button
                  type="button"
                  onClick={() => setDraftSiteMode('multi_page')}
                  className={`text-left p-5 rounded-sm border transition-all space-y-3 ${
                    draftSiteMode === 'multi_page'
                      ? 'bg-[#F7E6C8]/45 border-ucaep-gold ring-2 ring-ucaep-gold/30'
                      : 'bg-ucaep-paper/50 border-ucaep-brown/15 hover:border-ucaep-brown/40'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-ucaep-brown">
                      <Layers className="w-3.5 h-3.5" />
                      <span>Multi-pages</span>
                    </span>
                    {data.settings?.siteDisplay?.mode !== 'phase_single_page' && (
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-ucaep-green">
                        · Actif
                      </span>
                    )}
                  </div>
                  <h3 className="font-serif text-xl font-semibold text-ucaep-brown">
                    Site complet (Inscriptions)
                  </h3>
                  <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                    Affiche toutes les pages du site (Accueil, Concours, Parcours,
                    Annonces, Actualités, FAQ, Inscription et Dépôt).
                  </p>
                </button>

                {data.phases.map((phase) => {
                  const isSelected =
                    draftSiteMode === 'phase_single_page' &&
                    draftActivePhaseId === phase.id;
                  const isCurrentlyLive =
                    data.settings?.siteDisplay?.mode === 'phase_single_page' &&
                    data.settings?.siteDisplay?.activePhaseId === phase.id;

                  return (
                    <button
                      key={phase.id}
                      type="button"
                      onClick={() => {
                        setDraftSiteMode('phase_single_page');
                        setDraftActivePhaseId(phase.id);
                      }}
                      className={`text-left p-5 rounded-sm border transition-all space-y-3 ${
                        isSelected
                          ? 'bg-[#F7E6C8]/45 border-ucaep-gold ring-2 ring-ucaep-gold/30'
                          : 'bg-ucaep-paper/50 border-ucaep-brown/15 hover:border-ucaep-brown/40'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs tabular-nums">
                        <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-ucaep-brown">
                          <LayoutTemplate className="w-3.5 h-3.5" />
                          <span>Page unique · {phase.number}</span>
                        </span>
                        {isCurrentlyLive && (
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-ucaep-green">
                            · Actif
                          </span>
                        )}
                      </div>
                      <h3 className="font-serif text-xl font-semibold text-ucaep-brown">
                        Phase {phase.number} : {phase.title}
                      </h3>
                      <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                        {phase.format === 'En présentiel'
                          ? 'Site en 1 page dédié à la Grande Finale en présentiel (programme, jury, annonces).'
                          : `Site en 1 page centré sur ${phase.title} (consignes, barème, dépôt en ligne et annonces).`}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Options complémentaires pour le mode Page Unique */}
              {draftSiteMode === 'phase_single_page' && (
                <div className="p-5 bg-ucaep-paper border border-ucaep-brown/15 rounded-sm space-y-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-ucaep-brown">
                    Options d&apos;activation pour cette phase
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-ucaep-ink/85">
                    <label className="flex items-start gap-2.5 p-3 bg-white border border-ucaep-brown/12 rounded-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoRevealOnSwitch}
                        onChange={(e) => setAutoRevealOnSwitch(e.target.checked)}
                        className="mt-0.5 accent-ucaep-brown"
                      />
                      <span>
                        <strong className="block text-ucaep-brown">
                          Rendre automatiquement les consignes visibles
                        </strong>
                        Affiche les sujets, thèmes et directives détaillées de la phase
                        sur la page unique dès la bascule.
                      </span>
                    </label>

                    {draftActivePhaseId !== 'phase-3' && (
                      <label className="flex items-start gap-2.5 p-3 bg-white border border-ucaep-brown/12 rounded-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoOpenSubmissionsOnSwitch}
                          onChange={(e) =>
                            setAutoOpenSubmissionsOnSwitch(e.target.checked)
                          }
                          className="mt-0.5 accent-ucaep-brown"
                        />
                        <span>
                          <strong className="block text-ucaep-brown">
                            Ouvrir également la fenêtre de dépôt en ligne
                          </strong>
                          Permet aux candidats d&apos;envoyer leur travail directement
                          depuis la section Dépôt de la page unique.
                        </span>
                      </label>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="site-custom-notice"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Message d&apos;information rapide affiché en haut de la page unique
                      (optionnel)
                    </label>
                    <input
                      id="site-custom-notice"
                      type="text"
                      maxLength={400}
                      value={draftCustomNotice}
                      onChange={(e) => setDraftCustomNotice(e.target.value)}
                      placeholder="Ex. : Les inscriptions sont clôturées. Place à la Phase 01 jusqu'au vendredi à 23h59."
                      className="w-full px-3.5 py-2 text-sm bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                <button
                  type="button"
                  disabled={siteConfigSaving}
                  onClick={() => handleApplySiteConfig()}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d] transition-colors disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {siteConfigSaving
                      ? 'Application en cours...'
                      : draftSiteMode === 'multi_page'
                        ? 'Activer le site complet (Multi-pages)'
                        : `Activer la page unique (${
                            data.phases.find((p) => p.id === draftActivePhaseId)?.title ||
                            draftActivePhaseId
                          })`}
                  </span>
                </button>
                <p className="text-xs text-ucaep-ink/65">
                  Vous pouvez modifier les consignes et dates limites de chaque phase dans{' '}
                  <strong>Phases</strong>, et consulter les textes, vidéos et le quota de stockage dans{' '}
                  <button
                    type="button"
                    onClick={() => selectTab('depots')}
                    className="font-semibold text-ucaep-brown underline hover:text-ucaep-gold"
                  >
                    Dépôts
                  </button>
                  .
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ONGLET ANNONCES */}
        {tab === 'annonces' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
            <div className="lg:col-span-5 p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-5 h-fit">
              <h2 className="font-serif text-2xl font-semibold text-ucaep-brown flex items-center gap-2">
                <Plus className="w-5 h-5" />
                <span>Nouvelle annonce</span>
              </h2>
              <form onSubmit={handleCreateAnnouncement} className="space-y-4">
                <input
                  type="text"
                  placeholder="Titre de l'annonce"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder="Catégorie"
                    value={annCategory}
                    onChange={(e) => setAnnCategory(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                  />
                  <select
                    value={annImage}
                    onChange={(e) => setAnnImage(e.target.value as MediaAssetKey)}
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white"
                  >
                    <option value="campus">Photo Campus</option>
                    <option value="hero">Photo Lecture</option>
                    <option value="plume">Photo La Plume</option>
                    <option value="connaissance">Photo Connaissance</option>
                    <option value="eloquence">Photo Éloquence</option>
                  </select>
                </div>
                <input
                  type="text"
                  placeholder="Résumé en une phrase"
                  value={annExcerpt}
                  onChange={(e) => setAnnExcerpt(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <textarea
                  rows={4}
                  placeholder="Texte complet de l'annonce"
                  value={annContent}
                  onChange={(e) => setAnnContent(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={annStatus}
                    onChange={(e) => setAnnStatus(e.target.value as PublicationStatus)}
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white"
                  >
                    <option value="draft">Brouillon</option>
                    <option value="scheduled">Programmé</option>
                    <option value="published">Publié</option>
                    <option value="archived">Archivé</option>
                  </select>
                  {annStatus === 'scheduled' && (
                    <input
                      type="datetime-local"
                      value={annScheduledAt}
                      onChange={(e) => setAnnScheduledAt(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                    />
                  )}
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 text-sm font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d]"
                >
                  Enregistrer l&apos;annonce
                </button>
              </form>
            </div>

            <div className="lg:col-span-7 space-y-4">
              {data.announcements.length === 0 ? (
                <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm text-sm text-ucaep-ink/70">
                  Il n&apos;y a encore aucune publication ici.
                </div>
              ) : (
                data.announcements.map((item) => (
                  <div
                    key={item.id}
                    className="p-5 bg-white border border-ucaep-brown/15 rounded-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="text-xs text-ucaep-brown/75 tabular-nums">
                        <span>{STATUS_LABELS[item.status]}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{item.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{formatFrenchDate(item.publishedAt)}</span>
                      </div>
                      <h3 className="font-serif text-xl font-semibold text-ucaep-ink">
                        {item.title}
                      </h3>
                      <p className="text-xs text-ucaep-ink/70">{item.excerpt}</p>
                    </div>
                    <select
                      aria-label={`Changer le statut de ${item.title}`}
                      value={item.status}
                      onChange={(e) =>
                        handleAnnouncementStatus(
                          item.id,
                          e.target.value as PublicationStatus,
                        )
                      }
                      className="px-3 py-2 text-xs font-medium border border-ucaep-brown/25 rounded-sm bg-ucaep-paper shrink-0"
                    >
                      <option value="draft">Brouillon</option>
                      <option value="scheduled">Programmé</option>
                      <option value="published">Publié</option>
                      <option value="archived">Archivé</option>
                    </select>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ONGLET ACTUALITÉS */}
        {tab === 'actualites' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
            <div className="lg:col-span-5 p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-5 h-fit">
              <h2 className="font-serif text-2xl font-semibold text-ucaep-brown flex items-center gap-2">
                <Plus className="w-5 h-5" />
                <span>Nouvel article</span>
              </h2>
              <form onSubmit={handleCreateNews} className="space-y-4">
                <input
                  type="text"
                  placeholder="Titre de l'article"
                  value={newsTitle}
                  onChange={(e) => setNewsTitle(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={newsCategory}
                    onChange={(e) =>
                      setNewsCategory(e.target.value as NewsArticle['category'])
                    }
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white"
                  >
                    <option value="Vie du concours">Vie du concours</option>
                    <option value="Conseils de lecture">Conseils de lecture</option>
                    <option value="Portrait">Portrait</option>
                    <option value="Grand angle">Grand angle</option>
                  </select>
                  <select
                    value={newsImage}
                    onChange={(e) => setNewsImage(e.target.value as MediaAssetKey)}
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white"
                  >
                    <option value="campus">Photo Campus</option>
                    <option value="hero">Photo Lecture</option>
                    <option value="plume">Photo La Plume</option>
                    <option value="connaissance">Photo Connaissance</option>
                    <option value="eloquence">Photo Éloquence</option>
                  </select>
                </div>
                <input
                  type="text"
                  placeholder="Accroche ou extrait court"
                  value={newsExcerpt}
                  onChange={(e) => setNewsExcerpt(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <textarea
                  rows={6}
                  placeholder="Corps de l'article (séparez les paragraphes par une ligne vide)"
                  value={newsContent}
                  onChange={(e) => setNewsContent(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm"
                />
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-ucaep-brown">
                    Statut de publication
                  </label>
                  <select
                    value={newsStatus}
                    onChange={(e) =>
                      setNewsStatus(e.target.value as PublicationStatus)
                    }
                    className="w-full px-3 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white"
                  >
                    <option value="published">Publié (visible immédiatement)</option>
                    <option value="draft">Brouillon (invisible du public)</option>
                    <option value="archived">Archivé</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 text-sm font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d]"
                >
                  Enregistrer l&apos;actualité
                </button>
              </form>
            </div>

            <div className="lg:col-span-7 space-y-4">
              {data.news.length === 0 ? (
                <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm text-sm text-ucaep-ink/70">
                  Aucun article d&apos;actualité pour le moment.
                </div>
              ) : (
                data.news.map((item) => (
                  <div
                    key={item.id}
                    className="p-5 bg-white border border-ucaep-brown/15 rounded-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="text-xs text-ucaep-brown/75 tabular-nums">
                        <span>{STATUS_LABELS[item.status]}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{item.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{formatFrenchDate(item.publishedAt)}</span>
                      </div>
                      <h3 className="font-serif text-xl font-semibold text-ucaep-ink">
                        {item.title}
                      </h3>
                      <p className="text-xs text-ucaep-ink/70">{item.excerpt}</p>
                    </div>
                    <select
                      aria-label={`Changer le statut de ${item.title}`}
                      value={item.status}
                      onChange={(e) =>
                        handleNewsStatus(item.id, e.target.value as PublicationStatus)
                      }
                      className="px-3 py-2 text-xs font-medium border border-ucaep-brown/25 rounded-sm bg-ucaep-paper shrink-0"
                    >
                      <option value="draft">Brouillon</option>
                      <option value="published">Publié</option>
                      <option value="archived">Archivé</option>
                    </select>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ONGLET PARCOURS */}
        {tab === 'parcours' && (
          <div className="space-y-6">
            {phaseActionError && (
              <div
                role="alert"
                className="p-4 bg-red-50 border border-red-300 rounded-sm text-sm text-red-900 flex items-start gap-3"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{phaseActionError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
              {data.phases.map((phase) => {
                const isBusy = phaseSavingId === phase.id;
                const isEditing = editingPhaseId === phase.id;

                return (
                  <div
                    key={phase.id}
                    className="p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-4"
                  >
                    <div className="flex items-center justify-between text-xs text-ucaep-brown/75 tabular-nums">
                      <span>Phase {phase.number}</span>
                      <span>{phase.format}</span>
                    </div>
                    <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
                      {phase.title}
                    </h2>
                    <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                      {phase.shortDescription}
                    </p>

                    <div className="pt-2 space-y-3 border-t border-ucaep-brown/10">
                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-ucaep-brown">
                          Statut affiché aux étudiants
                        </label>
                        <select
                          disabled={isBusy}
                          value={phase.statusLabel}
                          onChange={(e) =>
                            handlePhaseStatusLabel(
                              phase.id,
                              e.target.value as CompetitionPhase['statusLabel'],
                            )
                          }
                          className="w-full px-3 py-2 text-xs border border-ucaep-brown/25 rounded-sm bg-ucaep-paper disabled:opacity-50"
                        >
                          <option value="À venir">À venir</option>
                          <option value="Ouverte">Ouverte</option>
                          <option value="En cours">En cours</option>
                          <option value="Verrouillée">Verrouillée</option>
                          <option value="Clôturée">Clôturée</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleTogglePhaseReveal(phase)}
                        className={`w-full py-2.5 px-4 text-xs font-semibold rounded-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 ${
                          phase.isRevealed
                            ? 'bg-ucaep-green text-ucaep-paper'
                            : 'bg-ucaep-ivory text-ucaep-brown hover:bg-ucaep-gold/30'
                        }`}
                      >
                        {phase.isRevealed ? (
                          <>
                            <Unlock className="w-3.5 h-3.5" />
                            <span>
                              {isBusy ? 'Mise à jour...' : 'Consignes visibles par tous'}
                            </span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-3.5 h-3.5" />
                            <span>
                              {isBusy ? 'Activation...' : 'Rendre les consignes visibles'}
                            </span>
                          </>
                        )}
                      </button>

                      {phase.format !== 'En présentiel' && phase.id !== 'phase-3' ? (
                        <div className="pt-3 border-t border-ucaep-brown/10 space-y-3">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-ucaep-ink/70 font-medium">
                              Dépôts en ligne :
                            </span>
                            <span
                              className={`font-semibold ${
                                phase.submissionsOpen
                                  ? 'text-ucaep-green'
                                  : 'text-ucaep-brown/75'
                              }`}
                            >
                              {phase.submissionsOpen ? 'Ouverts' : 'Fermés'}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleSubmissionsOpen(phase)}
                            className={`w-full py-2.5 px-4 text-xs font-semibold rounded-sm inline-flex items-center justify-center gap-2 border transition-colors disabled:opacity-50 ${
                              phase.submissionsOpen
                                ? 'bg-ucaep-gold text-ucaep-ink border-ucaep-gold'
                                : 'bg-white text-ucaep-brown border-ucaep-brown/25 hover:bg-ucaep-paper'
                            }`}
                          >
                            <span>
                              {isBusy
                                ? 'Enregistrement...'
                                : phase.submissionsOpen
                                  ? 'Dépôts ouverts (cliquer pour fermer)'
                                  : 'Ouvrir les dépôts en ligne'}
                            </span>
                          </button>

                          <div className="space-y-1.5">
                            <label
                              htmlFor={`deadline-${phase.id}`}
                              className="block text-[11px] font-medium text-ucaep-brown"
                            >
                              Date limite de dépôt
                            </label>
                            <input
                              id={`deadline-${phase.id}`}
                              type="datetime-local"
                              disabled={isBusy}
                              value={
                                phaseDeadlines[phase.id] ??
                                toDateTimeLocalValue(phase.submissionDeadline)
                              }
                              onChange={(e) =>
                                setPhaseDeadlines((prev) => ({
                                  ...prev,
                                  [phase.id]: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-1.5 text-xs border border-ucaep-brown/25 rounded-sm bg-ucaep-paper"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  handleSavePhaseDeadline(
                                    phase.id,
                                    phaseDeadlines[phase.id] ?? '',
                                  )
                                }
                                className="flex-1 py-1.5 px-2.5 text-[11px] font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] disabled:opacity-50"
                              >
                                Enregistrer la date
                              </button>
                              {(phase.submissionDeadline || phaseDeadlines[phase.id]) && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSavePhaseDeadline(phase.id, null)}
                                  className="py-1.5 px-2.5 text-[11px] font-medium rounded-sm border border-ucaep-brown/20 text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50"
                                >
                                  Effacer
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="pt-3 border-t border-ucaep-brown/10 text-[11px] text-ucaep-ink/65">
                          Épreuve en présentiel sur le campus : aucun dépôt de fichier en ligne.
                        </div>
                      )}

                      {/* Bouton et formulaire d'édition des informations & consignes */}
                      <div className="pt-3 border-t border-ucaep-brown/10 space-y-3">
                        <button
                          type="button"
                          onClick={() => openPhaseEditor(phase)}
                          className="w-full py-2 px-3 text-xs font-semibold rounded-sm border border-ucaep-brown/25 text-ucaep-brown hover:bg-ucaep-paper inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>
                            {isEditing
                              ? 'Fermer l’éditeur'
                              : 'Modifier les informations et consignes'}
                          </span>
                        </button>

                        {isEditing && (
                          <div className="p-3.5 bg-ucaep-paper/75 border border-ucaep-brown/15 rounded-sm space-y-3">
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Titre de la phase *
                              </label>
                              <input
                                type="text"
                                value={phaseDraft.title}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({ ...d, title: e.target.value }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Description résumée *
                              </label>
                              <textarea
                                rows={3}
                                value={phaseDraft.shortDescription}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({
                                    ...d,
                                    shortDescription: e.target.value,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Intitulé complet des consignes
                              </label>
                              <input
                                type="text"
                                value={phaseDraft.instructionsTitle}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({
                                    ...d,
                                    instructionsTitle: e.target.value,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Thème / Épreuves
                              </label>
                              <input
                                type="text"
                                value={phaseDraft.theme}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({ ...d, theme: e.target.value }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Consignes détaillées aux candidats
                              </label>
                              <textarea
                                rows={4}
                                value={phaseDraft.instructions}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({
                                    ...d,
                                    instructions: e.target.value,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-ucaep-brown">
                                Note pratique de dépôt / notation
                              </label>
                              <input
                                type="text"
                                value={phaseDraft.submissionNote}
                                onChange={(e) =>
                                  setPhaseDraft((d) => ({
                                    ...d,
                                    submissionNote: e.target.value,
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                              />
                            </div>
                            <div className="flex items-center gap-2 pt-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleSavePhaseInfo(phase.id)}
                                className="flex-1 py-2 px-3 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d] disabled:opacity-50"
                              >
                                {isBusy ? 'Enregistrement...' : 'Enregistrer les infos'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setEditingPhaseId(null)}
                                className="py-2 px-3 text-xs font-medium rounded-sm border border-ucaep-brown/20 text-ucaep-brown bg-white hover:bg-ucaep-paper"
                              >
                                Annuler
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ONGLET CANDIDATS */}
        {tab === 'candidats' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-5 bg-white border border-ucaep-brown/15 rounded-sm space-y-1">
                <p className="text-xs uppercase tracking-wider text-ucaep-brown/75 font-medium">
                  Total des inscrits
                </p>
                <p className="text-3xl font-serif font-bold text-ucaep-brown tabular-nums">
                  {stats.total}
                </p>
              </div>

              <div className="p-5 bg-white border border-ucaep-brown/15 rounded-sm space-y-1">
                <p className="text-xs uppercase tracking-wider text-ucaep-brown/75 font-medium">
                  En lice · Phase 01
                </p>
                <p className="text-3xl font-serif font-bold text-ucaep-brown tabular-nums">
                  {stats.phase1Active}
                </p>
              </div>

              <div className="p-5 bg-white border border-ucaep-green/35 rounded-sm space-y-1">
                <p className="text-xs uppercase tracking-wider text-ucaep-green font-semibold">
                  Admis P02 &amp; Finale
                </p>
                <p className="text-3xl font-serif font-bold text-ucaep-green tabular-nums">
                  {stats.phase2Admitted + stats.phase3Finalists}
                </p>
                <p className="text-[11px] text-ucaep-ink/65 tabular-nums">
                  Phase 02 : {stats.phase2Admitted} · Finale : {stats.phase3Finalists}
                </p>
              </div>

              <div className="p-5 bg-white border border-red-300/80 rounded-sm space-y-1">
                <p className="text-xs uppercase tracking-wider text-red-900/80 font-semibold">
                  Non admis / Retirés
                </p>
                <p className="text-3xl font-serif font-bold text-red-900 tabular-nums">
                  {stats.eliminated}
                </p>
              </div>
            </div>

            <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5" role="tablist">
                  {(
                    [
                      { id: 'all', label: `Tous (${stats.total})` },
                      { id: 'phase-1', label: `Phase 01 (${stats.phase1Active})` },
                      { id: 'phase-2', label: `Admis Phase 02 (${stats.phase2Admitted})` },
                      { id: 'phase-3', label: `Finale P03 (${stats.phase3Finalists})` },
                      { id: 'eliminated', label: `Non admis (${stats.eliminated})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setCandidateStageFilter(item.id);
                        setCandidatePage(1);
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-sm border transition-colors tabular-nums ${
                        candidateStageFilter === item.id
                          ? 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown'
                          : 'bg-ucaep-paper text-ucaep-brown border-ucaep-brown/20 hover:border-ucaep-brown/45'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-ucaep-ink/70">
                  {Object.entries(stats.byDept)
                    .slice(0, 6)
                    .map(([dept, count], idx) => (
                      <span key={dept} className="tabular-nums">
                        {idx > 0 ? ' · ' : ''}
                        {dept} : <strong className="text-ucaep-brown">{count}</strong>
                      </span>
                    ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-ucaep-brown/10">
                <div className="relative flex-1 max-w-md">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ucaep-brown/50" />
                  <input
                    type="text"
                    placeholder="Rechercher par nom, e-mail, matricule, note, code..."
                    value={candidateSearch}
                    onChange={(e) => {
                      setCandidateSearch(e.target.value);
                      setCandidatePage(1);
                    }}
                    className="w-full pl-9 pr-3.5 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white focus:outline-none focus:border-ucaep-gold"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => loadOverview()}
                    disabled={isRefreshing}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper transition-colors disabled:opacity-50"
                    title="Rafraîchir la liste des inscrits"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                    <span>Actualiser</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportCsv}
                    disabled={!data.registrations.length}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Exporter en CSV (Excel)</span>
                  </button>
                </div>
              </div>
            </div>

            {filteredCandidates.length === 0 ? (
              <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm text-sm text-ucaep-ink/70">
                {candidateSearch || candidateStageFilter !== 'all'
                  ? 'Aucun inscrit ne correspond à ce filtre.'
                  : "Personne ne s'est encore inscrit pour le moment."}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="overflow-x-auto bg-white border border-ucaep-brown/15 rounded-sm">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-ucaep-brown/15 text-xs uppercase tracking-wider text-ucaep-brown bg-ucaep-paper">
                      <tr>
                        <th className="py-3 px-4">Candidat &amp; Code</th>
                        <th className="py-3 px-4">Filière &amp; Contact</th>
                        <th className="py-3 px-4">Parcours &amp; Décision</th>
                        <th className="py-3 px-4">Note &amp; Consignes</th>
                        <th className="py-3 px-4 text-right">Actions jury</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-ucaep-brown/10 tabular-nums">
                      {paginatedCandidates.map((r) => {
                        const phaseId = r.progression?.currentPhaseId || 'phase-1';
                        const decision = r.progression?.decision || 'active';
                        const isEliminated = decision === 'eliminated';
                        const nextPhase = getNextPhaseId(phaseId);
                        const isSavingThis = progressionSavingId === r.id;
                        const isDeletingThis = deletingCandidateId === r.id;
                        const confirmingDelete = deleteConfirmId === r.id;

                        return (
                          <tr
                            key={r.id}
                            className={`transition-colors align-top ${
                              isEliminated
                                ? 'bg-red-50/25 hover:bg-red-50/40'
                                : 'hover:bg-ucaep-paper/60'
                            }`}
                          >
                            <td className="py-3.5 px-4 space-y-0.5">
                              <div className="font-semibold text-ucaep-brown">
                                {r.firstName} {r.lastName}
                              </div>
                              <div className="text-xs font-mono font-semibold text-ucaep-gold">
                                {r.referenceCode}
                              </div>
                              <div className="text-[11px] text-ucaep-ink/55">
                                Inscrit le {formatFrenchDate(r.createdAt)}
                              </div>
                            </td>

                            <td className="py-3.5 px-4 text-xs text-ucaep-ink/80 space-y-0.5">
                              <div className="font-medium text-ucaep-brown">
                                {r.department} · {r.studyLevel}
                              </div>
                              <div className="font-mono text-[11px] text-ucaep-ink/70">
                                Mat. {r.studentId}
                              </div>
                              <div className="text-[11px] text-ucaep-ink/70 break-all">
                                {r.email} · {r.phone}
                              </div>
                            </td>

                            <td className="py-3.5 px-4 space-y-1.5">
                              <div className="inline-block px-2.5 py-1 text-[11px] font-semibold border rounded-sm bg-ucaep-paper border-ucaep-brown/20 text-ucaep-brown">
                                {getCandidatePhaseLabel(phaseId)}
                              </div>
                              <div>
                                {isEliminated ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-sm bg-red-50 text-red-900 border-red-300">
                                    <XCircle className="w-3 h-3" />
                                    <span>Non admis(e) · Accès clôturé</span>
                                  </span>
                                ) : decision === 'admitted' ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded-sm bg-emerald-50 text-emerald-900 border-emerald-300">
                                    <Award className="w-3 h-3" />
                                    <span>Admis(e) au cap supérieur</span>
                                  </span>
                                ) : (
                                  <span className="text-[11px] font-medium text-ucaep-ink/65">
                                    En cours d&apos;évaluation
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3.5 px-4 max-w-xs space-y-1">
                              {r.progression?.score ? (
                                <div className="text-xs font-mono font-bold text-ucaep-brown">
                                  Note : {r.progression.score}
                                </div>
                              ) : (
                                <div className="text-xs text-ucaep-ink/45">
                                  Aucune note attribuée
                                </div>
                              )}
                              {r.progression?.recommendation ? (
                                <p className="text-xs text-ucaep-ink/80 line-clamp-2 leading-snug">
                                  {r.progression.recommendation}
                                </p>
                              ) : (
                                <p className="text-[11px] text-ucaep-ink/45">
                                  Aucune recommandation
                                </p>
                              )}
                            </td>

                            <td className="py-3.5 px-4 text-right">
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                {!isEliminated && nextPhase && (
                                  <button
                                    type="button"
                                    disabled={isSavingThis || isDeletingThis}
                                    onClick={() => handleQuickPromote(r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm bg-ucaep-green text-ucaep-paper hover:bg-[#233d27] transition-colors disabled:opacity-50 whitespace-nowrap"
                                    title={`Faire passer à : ${getCandidatePhaseLabel(nextPhase)}`}
                                  >
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                    <span>
                                      {nextPhase === 'phase-2'
                                        ? 'Passer Phase 02'
                                        : 'Passer Finale'}
                                    </span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isSavingThis || isDeletingThis}
                                  onClick={() => openProgressionModal(r)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors disabled:opacity-50 whitespace-nowrap"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>Note &amp; Décision</span>
                                </button>

                                {!isEliminated && (
                                  <button
                                    type="button"
                                    disabled={isSavingThis || isDeletingThis}
                                    onClick={() =>
                                      openCandidateVideoManager(
                                        r.id,
                                        phaseId === 'phase-2' ? 'phase-2' : 'phase-1',
                                      )
                                    }
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm border border-ucaep-gold/60 bg-[#F7E6C8]/35 text-ucaep-brown hover:bg-[#F7E6C8]/65 transition-colors disabled:opacity-50 whitespace-nowrap"
                                    title="Importer Vidéo 1 & Vidéo 2 et mettre en ligne"
                                  >
                                    <Upload className="w-3.5 h-3.5" />
                                    <span>Vidéos</span>
                                  </button>
                                )}

                                {isEliminated ? (
                                  <button
                                    type="button"
                                    disabled={isSavingThis || isDeletingThis}
                                    onClick={() => handleQuickReinstate(r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm border border-ucaep-green/40 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 transition-colors disabled:opacity-50 whitespace-nowrap"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" />
                                    <span>Réintégrer</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isSavingThis || isDeletingThis}
                                    onClick={() => handleQuickEliminate(r)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm border border-red-300 bg-red-50 text-red-900 hover:bg-red-100 transition-colors disabled:opacity-50 whitespace-nowrap"
                                    title="Retirer du concours (non admis · bloque l'espace de dépôt)"
                                  >
                                    <UserX className="w-3.5 h-3.5" />
                                    <span>Retirer</span>
                                  </button>
                                )}

                                {confirmingDelete ? (
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isDeletingThis}
                                      onClick={() => handleDeleteCandidatePermanently(r)}
                                      className="px-2 py-1.5 text-[11px] font-semibold rounded-sm bg-red-800 text-white hover:bg-red-900 disabled:opacity-50 whitespace-nowrap"
                                    >
                                      {isDeletingThis ? 'Suppression...' : 'Confirmer suppr.'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isDeletingThis}
                                      onClick={() => setDeleteConfirmId(null)}
                                      className="px-2 py-1.5 text-[11px] font-medium rounded-sm border border-ucaep-brown/20 bg-white text-ucaep-brown"
                                    >
                                      Annuler
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isSavingThis || isDeletingThis}
                                    onClick={() => setDeleteConfirmId(r.id)}
                                    className="p-1.5 text-ucaep-brown/60 hover:text-red-800 border border-ucaep-brown/20 rounded-sm bg-white transition-colors"
                                    title="Supprimer définitivement cette inscription"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {totalCandidatePages > 1 && (
                  <div className="flex items-center justify-between text-xs text-ucaep-brown">
                    <span>
                      Page {candidatePage} sur {totalCandidatePages} (
                      {filteredCandidates.length} inscrits affichés)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setCandidatePage((p) => Math.max(1, p - 1))}
                        disabled={candidatePage === 1}
                        className="px-3 py-1.5 border border-ucaep-brown/25 rounded-sm disabled:opacity-30 bg-white"
                      >
                        Précédent
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCandidatePage((p) =>
                            Math.min(totalCandidatePages, p + 1),
                          )
                        }
                        disabled={candidatePage === totalCandidatePages}
                        className="px-3 py-1.5 border border-ucaep-brown/25 rounded-sm disabled:opacity-30 bg-white"
                      >
                        Suivant
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ONGLET DÉPÔTS */}
        {tab === 'depots' && (
          <div className="space-y-6">
            {/* QUOTA DE STOCKAGE SUPABASE (1 Go PLAN GRATUIT) & OUVERTURE DES PHASES */}
            <div className="p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-ucaep-brown/12 pb-4">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                    Réception directe sur le site · Supabase Storage
                  </p>
                  <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
                    Stockage des vidéos (max 100 Mo / vidéo · quota 1 Go)
                  </h2>
                  <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                    Chaque candidat dépose ses <strong>2 textes</strong> et ses <strong>2 vidéos</strong> (Vidéo 1 &amp; Vidéo 2, MP4/MOV/WebM, max 100 Mo chacune) directement dans l&apos;espace <span className="font-mono">/depot</span>. Vous pouvez visionner et évaluer chaque vidéo ci-dessous puis libérer de l&apos;espace après validation.
                  </p>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border rounded-sm shrink-0 ${
                    submissionsStorageReady
                      ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                      : 'bg-amber-50 text-amber-900 border-amber-300'
                  }`}
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>
                    {submissionsStorageReady ? 'Bucket vidéo actif' : 'Mode stockage local'}
                  </span>
                </span>
              </div>

              {/* JAUGE QUOTA 1 Go */}
              <div className="p-4 bg-ucaep-paper/65 border border-ucaep-brown/15 rounded-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                  <div className="font-semibold text-ucaep-brown">
                    Espace utilisé :{' '}
                    <span className="text-sm font-bold">
                      {formatFileSize(storageStats.totalBytes)}
                    </span>{' '}
                    / 1 Go ({storageStats.fileCount} vidéo{storageStats.fileCount > 1 ? 's' : ''} hébergée{storageStats.fileCount > 1 ? 's' : ''})
                  </div>
                  <span
                    className={`px-2 py-0.5 font-semibold border rounded-sm ${
                      storageStats.usagePercent >= 90
                        ? 'bg-red-50 text-red-900 border-red-300'
                        : storageStats.usagePercent >= 75
                          ? 'bg-amber-50 text-amber-900 border-amber-300'
                          : 'bg-white text-ucaep-brown border-ucaep-brown/20'
                    }`}
                  >
                    {storageStats.usagePercent.toFixed(1).replace('.', ',')} % utilisé
                  </span>
                </div>

                <div className="w-full h-2.5 bg-ucaep-brown/12 rounded-sm overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      storageStats.usagePercent >= 90
                        ? 'bg-red-700'
                        : storageStats.usagePercent >= 75
                          ? 'bg-amber-600'
                          : 'bg-ucaep-green'
                    }`}
                    style={{
                      width: `${Math.min(100, Math.max(storageStats.totalBytes > 0 ? 2 : 0, storageStats.usagePercent))}%`,
                    }}
                  />
                </div>

                <p className="text-[11px] text-ucaep-ink/75 leading-relaxed">
                  <strong>Note Plan Gratuit Supabase :</strong> la limite applicative est fixée à <strong>100 Mo par vidéo</strong> (et 1 Go au total). Sur le Plan Gratuit Supabase, la passerelle serveur de stockage bloque parfois au-delà de <strong>50 Mo par fichier</strong> : en cas d&apos;erreur de taille, le site invite automatiquement le candidat à compresser sa vidéo (Proton Video Compressor).
                </p>

                {storageStats.usagePercent >= 75 && (
                  <div
                    role="alert"
                    className={`p-3 border rounded-sm text-xs flex items-start gap-2 ${
                      storageStats.usagePercent >= 90
                        ? 'bg-red-50 border-red-300 text-red-900'
                        : 'bg-amber-50 border-amber-300 text-amber-950'
                    }`}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      {storageStats.usagePercent >= 90
                        ? 'Quota critique (≥ 90 % de 1 Go) : supprimez les vidéos déjà évaluées ou refusées via « Voir / Évaluer → Libérer l’espace » pour éviter tout blocage.'
                        : 'Attention : plus de 75 % du quota gratuit (1 Go) est occupé. Pensez à purger les vidéos déjà traitées après notation.'}
                    </span>
                  </div>
                )}
              </div>

              {/* ÉTAT RAPIDE D'OUVERTURE DES PHASES EN LIGNE */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {(['phase-1', 'phase-2'] as const).map((phaseId) => {
                  const phaseInfo = data.phases.find((p) => p.id === phaseId);
                  if (!phaseInfo) return null;
                  const isBusy = phaseSavingId === phaseId;

                  return (
                    <div
                      key={phaseId}
                      className="p-4 border border-ucaep-brown/15 bg-ucaep-paper/45 rounded-sm flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-semibold uppercase tracking-widest text-ucaep-brown/70">
                          Phase {phaseInfo.number} · {phaseInfo.title}
                        </p>
                        <p className="text-xs font-semibold text-ucaep-brown">
                          Dépôts textes &amp; vidéos :{' '}
                          <span
                            className={
                              phaseInfo.submissionsOpen ? 'text-ucaep-green' : 'text-red-800'
                            }
                          >
                            {phaseInfo.submissionsOpen ? 'Ouverts' : 'Fermés'}
                          </span>
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggleSubmissionsOpen(phaseInfo)}
                        className={`px-3.5 py-1.5 text-xs font-semibold rounded-sm border transition-colors disabled:opacity-50 ${
                          phaseInfo.submissionsOpen
                            ? 'bg-ucaep-gold text-ucaep-ink border-ucaep-gold hover:bg-[#c38c2d]'
                            : 'bg-white text-ucaep-brown border-ucaep-brown/25 hover:bg-ucaep-paper'
                        }`}
                      >
                        {isBusy
                          ? 'Mise à jour...'
                          : phaseInfo.submissionsOpen
                            ? 'Fermer les dépôts'
                            : 'Ouvrir les dépôts'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* INFORMATIONS, OUTILS & LIENS UTILES DIFFUSÉS SUR /DEPOT */}
            <div className="p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-6">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-ucaep-brown/12 pb-4">
                <div className="space-y-1 max-w-2xl">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                    Assistance &amp; ressources sur /depot
                  </p>
                  <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
                    Publier des notes et boutons d&apos;outils (ex. compression vidéo 100 Mo)
                  </h2>
                  <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                    Ajoutez ici des informations complémentaires, des consignes de dernière minute ou des boutons de téléchargement vers des applications utiles. Chaque carte active s&apos;affiche immédiatement dans l&apos;espace candidat <span className="font-mono">/depot</span>.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadVideoCompressorPreset}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-sm border border-ucaep-green/40 bg-emerald-50/70 text-ucaep-green hover:bg-emerald-100/70 transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Charger modèle Proton Video Compressor (100 Mo)</span>
                </button>
              </div>

              {depotResourcesError && (
                <div
                  role="alert"
                  className="p-3.5 bg-red-50 border border-red-300 rounded-sm text-xs text-red-900 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{depotResourcesError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <form
                  onSubmit={handleSubmitDepotResource}
                  className="lg:col-span-5 p-5 bg-ucaep-paper/60 border border-ucaep-brown/15 rounded-sm space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-serif text-lg font-semibold text-ucaep-brown">
                      {editingResourceId
                        ? 'Modifier la note publiée'
                        : 'Nouvelle note ou outil candidat'}
                    </h3>
                    {editingResourceId && (
                      <button
                        type="button"
                        onClick={resetResourceForm}
                        className="text-xs font-medium text-ucaep-brown underline"
                      >
                        Annuler l&apos;édition
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="res-kind"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Type d&apos;encadré
                    </label>
                    <select
                      id="res-kind"
                      value={resKind}
                      onChange={(e) =>
                        setResKind(e.target.value as DepotResourceKind)
                      }
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                    >
                      <option value="tool">Outil / Application à télécharger</option>
                      <option value="video_help">Aide vidéo (limite 100 Mo)</option>
                      <option value="info">Information complémentaire</option>
                      <option value="warning">Point d&apos;attention important</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="res-title"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Titre affiché aux candidats *
                    </label>
                    <input
                      id="res-title"
                      type="text"
                      maxLength={140}
                      required
                      value={resTitle}
                      onChange={(e) => setResTitle(e.target.value)}
                      placeholder="Ex. : Réduire votre vidéo sous 100 Mo"
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="res-body"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Message / explication *
                    </label>
                    <textarea
                      id="res-body"
                      rows={3}
                      maxLength={1500}
                      required
                      value={resBody}
                      onChange={(e) => setResBody(e.target.value)}
                      placeholder="Expliquez la consigne ou comment utiliser l'application..."
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none leading-relaxed"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="res-btn-url"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Lien du bouton (optionnel, https://...)
                    </label>
                    <input
                      id="res-btn-url"
                      type="url"
                      maxLength={1000}
                      value={resActionUrl}
                      onChange={(e) => setResActionUrl(e.target.value)}
                      placeholder="https://play.google.com/store/apps/details?id=..."
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="res-btn-label"
                      className="block text-xs font-semibold text-ucaep-brown"
                    >
                      Texte du bouton (si un lien est saisi)
                    </label>
                    <input
                      id="res-btn-label"
                      type="text"
                      maxLength={80}
                      value={resActionLabel}
                      onChange={(e) => setResActionLabel(e.target.value)}
                      placeholder="Ex. : Télécharger l'application"
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-ucaep-brown">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={resPinned}
                        onChange={(e) => setResPinned(e.target.checked)}
                        className="accent-ucaep-brown"
                      />
                      <span>Épingler en tête</span>
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={resActive}
                        onChange={(e) => setResActive(e.target.checked)}
                        className="accent-ucaep-brown"
                      />
                      <span>Visible sur /depot</span>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={depotResourcesSaving}
                    className="w-full px-4 py-2.5 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d] transition-colors disabled:opacity-50"
                  >
                    {depotResourcesSaving
                      ? 'Enregistrement...'
                      : editingResourceId
                        ? 'Mettre à jour sur /depot'
                        : 'Publier sur /depot'}
                  </button>
                </form>

                <div className="lg:col-span-7 space-y-3">
                  <div className="flex items-center justify-between text-xs text-ucaep-ink/70">
                    <span className="font-semibold uppercase tracking-wider text-ucaep-brown">
                      Cartes configurées ({depotResources.length})
                    </span>
                    <Link
                      to="/depot"
                      className="inline-flex items-center gap-1 font-semibold text-ucaep-brown underline hover:text-ucaep-gold"
                    >
                      <span>Voir l&apos;espace dépôt public</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  </div>

                  {depotResources.length === 0 ? (
                    <div className="p-6 bg-ucaep-paper/40 border border-dashed border-ucaep-brown/25 rounded-sm text-xs text-ucaep-ink/70">
                      Aucune note complémentaire configurée. Utilisez le formulaire à gauche ou le modèle Proton Video Compressor pour en ajouter une.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {depotResources.map((item) => (
                        <div
                          key={item.id}
                          className={`p-4 border rounded-sm space-y-2.5 ${
                            item.active
                              ? 'bg-white border-ucaep-brown/18'
                              : 'bg-ucaep-paper/45 border-ucaep-brown/10 opacity-75'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2 py-0.5 font-semibold border border-ucaep-brown/20 bg-ucaep-paper text-ucaep-brown rounded-sm">
                                {item.kind === 'tool'
                                  ? 'Outil'
                                  : item.kind === 'video_help'
                                    ? 'Aide vidéo'
                                    : item.kind === 'warning'
                                      ? 'Attention'
                                      : 'Information'}
                              </span>
                              <span
                                className={`px-2 py-0.5 font-semibold border rounded-sm ${
                                  item.active
                                    ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                                    : 'bg-white text-ucaep-ink/60 border-ucaep-brown/20'
                                }`}
                              >
                                {item.active ? 'En ligne' : 'Masqué'}
                              </span>
                              {item.pinned && (
                                <span className="inline-flex items-center gap-1 text-ucaep-gold font-semibold">
                                  <Pin className="w-3 h-3" />
                                  <span>Épinglé</span>
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={depotResourcesSaving}
                                onClick={() => startEditResource(item)}
                                className="px-2 py-1 border border-ucaep-brown/20 rounded-sm text-ucaep-brown hover:bg-ucaep-paper"
                              >
                                Modifier
                              </button>
                              <button
                                type="button"
                                disabled={depotResourcesSaving}
                                onClick={() => handleToggleResourcePinned(item.id)}
                                className="px-2 py-1 border border-ucaep-brown/20 rounded-sm text-ucaep-brown hover:bg-ucaep-paper"
                              >
                                {item.pinned ? 'Détacher' : 'Épingler'}
                              </button>
                              <button
                                type="button"
                                disabled={depotResourcesSaving}
                                onClick={() => handleToggleResourceActive(item.id)}
                                className="px-2 py-1 border border-ucaep-brown/20 rounded-sm text-ucaep-brown hover:bg-ucaep-paper"
                              >
                                {item.active ? 'Masquer' : 'Activer'}
                              </button>
                              <button
                                type="button"
                                disabled={depotResourcesSaving}
                                onClick={() => handleDeleteResource(item.id)}
                                aria-label={`Supprimer ${item.title}`}
                                className="p-1 border border-red-200 rounded-sm text-red-800 hover:bg-red-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <h4 className="font-serif text-base font-semibold text-ucaep-brown">
                            {item.title}
                          </h4>
                          <p className="text-xs text-ucaep-ink/80 leading-relaxed whitespace-pre-line">
                            {item.body}
                          </p>

                          {item.actionUrl && (
                            <p className="text-[11px] text-ucaep-green font-medium break-all">
                              Bouton « {item.actionLabel || 'Ouvrir le lien'} » →{' '}
                              <a
                                href={item.actionUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline"
                              >
                                {item.actionUrl}
                              </a>
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {!submissionsStorageReady && (
              <div className="p-4 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-900 leading-relaxed">
                Les variables serveur <code className="font-mono font-bold">SUPABASE_URL</code> et{' '}
                <code className="font-mono font-bold">SUPABASE_SECRET_KEY</code> ne sont pas encore
                configurées. La génération de liens de téléchargement pour les fichiers sera disponible
                dès leur ajout.
              </div>
            )}

            {submissionsError && (
              <div className="p-4 bg-red-50 border border-red-300 rounded-sm text-sm text-red-900">
                {submissionsError}
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm">
                <p className="text-[11px] uppercase tracking-wider text-ucaep-brown/75 font-medium">
                  Total dépôts
                </p>
                <p className="text-3xl font-serif font-bold text-ucaep-brown tabular-nums mt-1">
                  {submissionStats.total}
                </p>
              </div>
              <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm">
                <p className="text-[11px] uppercase tracking-wider text-amber-800 font-medium">
                  Reçus (à relire)
                </p>
                <p className="text-3xl font-serif font-bold text-amber-800 tabular-nums mt-1">
                  {submissionStats.received}
                </p>
              </div>
              <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm">
                <p className="text-[11px] uppercase tracking-wider text-ucaep-green font-medium">
                  Validés
                </p>
                <p className="text-3xl font-serif font-bold text-ucaep-green tabular-nums mt-1">
                  {submissionStats.validated}
                </p>
              </div>
              <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm">
                <p className="text-[11px] uppercase tracking-wider text-red-800 font-medium">
                  Refusés
                </p>
                <p className="text-3xl font-serif font-bold text-red-800 tabular-nums mt-1">
                  {submissionStats.rejected}
                </p>
              </div>
            </div>

            {/* Filtres rapides de file d'attente */}
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'all', label: `Tout (${submissionStats.total})` },
                  { id: 'pending_t1', label: `À valider Texte 1 (${submissionStats.pendingT1})` },
                  { id: 'pending_t2', label: `À valider Texte 2 (${submissionStats.pendingT2})` },
                  { id: 'pending_videos', label: `Vidéos à valider (${submissionStats.pendingVideos})` },
                  { id: 'both_validated', label: `Dossiers validés (${submissionStats.bothValidated})` },
                  { id: 'rejected', label: `À reprendre (${submissionStats.anyRejected})` },
                ] as const
              ).map((q) => {
                const active = submissionQueueFilter === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setSubmissionQueueFilter(q.id)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-sm border transition-colors tabular-nums ${
                      active
                        ? 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown'
                        : 'bg-white text-ucaep-brown border-ucaep-brown/20 hover:border-ucaep-gold'
                    }`}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 flex-1">
                <div className="relative flex-1 min-w-[210px] max-w-sm">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ucaep-brown/50" />
                  <input
                    type="text"
                    placeholder="Nom, référence, fichier..."
                    value={submissionSearch}
                    onChange={(e) => setSubmissionSearch(e.target.value)}
                    className="w-full pl-9 pr-3.5 py-2 text-sm border border-ucaep-brown/25 rounded-sm bg-white focus:outline-none focus:border-ucaep-gold"
                  />
                </div>
                <select
                  aria-label="Filtrer par phase"
                  value={submissionPhaseFilter}
                  onChange={(e) => setSubmissionPhaseFilter(e.target.value)}
                  className="px-3 py-2 text-xs font-medium border border-ucaep-brown/25 rounded-sm bg-white"
                >
                  <option value="all">Toutes les phases</option>
                  {data.phases
                    .filter((p) => p.format !== 'En présentiel' && p.id !== 'phase-3')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        Phase {p.number} — {p.title}
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Filtrer par statut"
                  value={submissionStatusFilter}
                  onChange={(e) => setSubmissionStatusFilter(e.target.value)}
                  className="px-3 py-2 text-xs font-medium border border-ucaep-brown/25 rounded-sm bg-white"
                >
                  <option value="all">Tous les statuts</option>
                  <option value="received">Reçu</option>
                  <option value="validated">Validé</option>
                  <option value="rejected">Refusé</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openCandidateVideoManager()}
                  disabled={!data?.registrations?.length}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d] disabled:opacity-40 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Importer des vidéos</span>
                </button>
                <button
                  type="button"
                  onClick={() => loadSubmissions()}
                  disabled={submissionsLoading}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${submissionsLoading ? 'animate-spin' : ''}`} />
                  <span>Actualiser</span>
                </button>
                <button
                  type="button"
                  onClick={exportSubmissionsCsv}
                  disabled={!filteredSubmissions.length}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] disabled:opacity-40"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Exporter CSV</span>
                </button>
              </div>
            </div>

            {submissionsLoading && submissions.length === 0 ? (
              <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm text-sm text-ucaep-ink/70">
                Chargement des dépôts en cours...
              </div>
            ) : filteredSubmissions.length === 0 ? (
              <div className="p-8 bg-white border border-ucaep-brown/15 rounded-sm text-sm text-ucaep-ink/70">
                Aucun dépôt reçu pour ces critères pour le moment.
              </div>
            ) : (
              <div className="overflow-x-auto bg-white border border-ucaep-brown/15 rounded-sm">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-ucaep-brown/15 text-xs uppercase tracking-wider text-ucaep-brown bg-ucaep-paper">
                    <tr>
                      <th className="py-3 px-4">Candidat</th>
                      <th className="py-3 px-4">Phase</th>
                      <th className="py-3 px-4">Production</th>
                      <th className="py-3 px-4">Statut &amp; Public</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ucaep-brown/10 tabular-nums">
                    {filteredSubmissions.map((item) => {
                      const badge = SUBMISSION_STATUS_META[item.status];
                      const hasAnyVideo = Boolean(item.video1Name || item.video2Name);
                      const isPublishing = publishingSubmissionId === item.id;

                      return (
                        <tr key={item.id} className="hover:bg-ucaep-paper/60 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="font-semibold text-ucaep-brown">
                              {item.candidateName}
                            </div>
                            <div className="text-xs text-ucaep-ink/65">
                              <span className="font-mono">{item.referenceCode}</span> ·{' '}
                              {item.candidateDepartment}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-xs text-ucaep-brown">
                            Phase {item.phaseNumber} — {item.phaseTitle}
                          </td>
                          <td className="py-3.5 px-4 max-w-xs">
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded-sm ${
                                    item.text1Status
                                      ? SUBMISSION_STATUS_META[item.text1Status].badgeClass
                                      : 'bg-ucaep-paper text-ucaep-ink/60 border-ucaep-brown/20'
                                  }`}
                                >
                                  T1 :{' '}
                                  {item.text1Status
                                    ? SUBMISSION_STATUS_META[item.text1Status].label
                                    : 'Vide'}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded-sm ${
                                    item.text2Status
                                      ? SUBMISSION_STATUS_META[item.text2Status].badgeClass
                                      : 'bg-ucaep-paper text-ucaep-ink/60 border-ucaep-brown/20'
                                  }`}
                                >
                                  T2 :{' '}
                                  {item.text2Status
                                    ? SUBMISSION_STATUS_META[item.text2Status].label
                                    : 'Vide'}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded-sm ${
                                    item.video1Status
                                      ? SUBMISSION_STATUS_META[item.video1Status].badgeClass
                                      : 'bg-ucaep-paper text-ucaep-ink/60 border-ucaep-brown/20'
                                  }`}
                                >
                                  V1 :{' '}
                                  {item.video1Status
                                    ? SUBMISSION_STATUS_META[item.video1Status].label
                                    : 'Vide'}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 text-[10px] font-semibold border rounded-sm ${
                                    item.video2Status
                                      ? SUBMISSION_STATUS_META[item.video2Status].badgeClass
                                      : 'bg-ucaep-paper text-ucaep-ink/60 border-ucaep-brown/20'
                                  }`}
                                >
                                  V2 :{' '}
                                  {item.video2Status
                                    ? SUBMISSION_STATUS_META[item.video2Status].label
                                    : 'Vide'}
                                </span>
                              </div>
                              {(item.totalFileBytes || item.sizeBytes) ? (
                                <div className="inline-flex items-center gap-1 text-[11px] text-ucaep-brown font-medium tabular-nums">
                                  <Video className="w-3 h-3" />
                                  <span>
                                    {formatFileSize(item.totalFileBytes ?? item.sizeBytes)}
                                  </span>
                                </div>
                              ) : null}
                              {item.textPreview ? (
                                <p className="text-[11px] text-ucaep-ink/65 line-clamp-1 break-words">
                                  {item.textPreview}
                                </p>
                              ) : item.fileName ? (
                                <p className="text-[11px] text-ucaep-ink/65 truncate">
                                  {item.fileName}
                                </p>
                              ) : null}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 space-y-1.5">
                            <span
                              className={`inline-block px-2.5 py-0.5 text-[11px] font-semibold border rounded-sm ${badge.badgeClass}`}
                            >
                              {badge.label}
                            </span>
                            {item.publishedToGallery && item.shortCode && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ucaep-green font-semibold tabular-nums">
                                <span className="inline-flex items-center gap-1">
                                  <Globe className="w-3 h-3" />
                                  <span>/v/{item.shortCode}</span>
                                </span>
                                <span className="text-ucaep-brown/75 font-medium inline-flex items-center gap-1">
                                  <Heart className="w-3 h-3 text-red-700" />
                                  <span>{item.heartsCount || 0}</span>
                                  <span>· {item.reactionsTotal || 0} réact.</span>
                                </span>
                              </div>
                            )}
                            {item.organizerNote && (
                              <p className="text-[11px] text-ucaep-ink/60 line-clamp-1">
                                Note : {item.organizerNote}
                              </p>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-ucaep-ink/65">
                            {formatFrenchDate(item.updatedAt)}
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {hasAnyVideo && (
                                <button
                                  type="button"
                                  disabled={isPublishing}
                                  onClick={() => handleTogglePublishSubmission(item)}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-sm border transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                                    item.publishedToGallery
                                      ? 'bg-emerald-50 text-emerald-900 border-emerald-400 hover:bg-emerald-100'
                                      : 'bg-white text-ucaep-brown border-ucaep-brown/25 hover:border-ucaep-gold'
                                  }`}
                                >
                                  <Globe className="w-3.5 h-3.5" />
                                  <span>
                                    {isPublishing
                                      ? '...'
                                      : item.publishedToGallery
                                        ? 'En ligne'
                                        : 'Mettre en ligne'}
                                  </span>
                                </button>
                              )}
                              {item.publishedToGallery && item.shortCode && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyShortLink(item.id, item.shortCode!)
                                  }
                                  title="Copier le lien court public"
                                  className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold rounded-sm border border-ucaep-brown/20 bg-white text-ucaep-brown hover:bg-ucaep-paper whitespace-nowrap shrink-0"
                                >
                                  <Share2 className="w-3 h-3" />
                                  <span>
                                    {copiedShortUrlId === item.id ? 'Copié' : 'Lien'}
                                  </span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleInspectSubmission(item)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] whitespace-nowrap shrink-0"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Voir / Évaluer</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* FENÊTRE D'INSPECTION & ÉVALUATION D'UN DÉPÔT */}
            {inspectingItem && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`Dépôt de ${inspectingItem.candidateName}`}
                className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
              >
                <div className="w-full max-w-3xl bg-white border border-ucaep-brown/20 rounded-sm shadow-2xl overflow-hidden my-8">
                  <div className="px-6 py-4 bg-ucaep-paper border-b border-ucaep-brown/15 flex items-start justify-between gap-4">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-ucaep-green">
                        Phase {inspectingItem.phaseNumber} — {inspectingItem.phaseTitle}
                      </p>
                      <h3 className="font-serif text-2xl font-semibold text-ucaep-brown">
                        {inspectingItem.candidateName} ({inspectingItem.referenceCode})
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setInspectingItem(null);
                        setInspectingAccess(null);
                      }}
                      aria-label="Fermer"
                      className="p-1.5 text-ucaep-brown/70 hover:text-ucaep-brown rounded-sm"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto">
                    {inspectLoading ? (
                      <div className="py-10 text-center text-sm text-ucaep-ink/70">
                        Préparation de la lecture sécurisée...
                      </div>
                    ) : inspectError ? (
                      <div className="p-4 bg-red-50 border border-red-300 rounded-sm text-sm text-red-900">
                        {inspectError}
                      </div>
                    ) : inspectingAccess ? (
                      <div className="space-y-6">
                        {reviewError && (
                          <div
                            role="alert"
                            className="p-3.5 bg-red-50 border border-red-300 rounded-sm text-xs text-red-900 flex items-start gap-2"
                          >
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>{reviewError}</span>
                          </div>
                        )}

                        {(() => {
                          const slotLabels = getPhaseTextSlotLabels(inspectingItem.phaseId);
                          const videoSlotLabels = getPhaseVideoSlotLabels(inspectingItem.phaseId);
                          const t1HasContent = Boolean(inspectingAccess.text1Content?.trim());
                          const t2HasContent = Boolean(inspectingAccess.text2Content?.trim());
                          const t1Status = inspectingAccess.text1Status;
                          const t2Status = inspectingAccess.text2Status;
                          const t1Validated = t1Status === 'validated';
                          const hasLegacyOnlyFile =
                            inspectingAccess.kind === 'file' &&
                            !t1HasContent &&
                            !t2HasContent &&
                            !inspectingAccess.video1 &&
                            !inspectingAccess.video2 &&
                            Boolean(inspectingAccess.signedUrl);

                          const videoSlots = [
                            {
                              slot: 1 as const,
                              title: videoSlotLabels.slot1Title,
                              data: inspectingAccess.video1 || null,
                              draft: reviewVideo1Draft,
                              setDraft: setReviewVideo1Draft,
                            },
                            {
                              slot: 2 as const,
                              title: videoSlotLabels.slot2Title,
                              data: inspectingAccess.video2 || null,
                              draft: reviewVideo2Draft,
                              setDraft: setReviewVideo2Draft,
                            },
                          ];

                          if (hasLegacyOnlyFile) {
                            return (
                              <div className="space-y-5">
                                {inspectingAccess.mimeType?.startsWith('video/') && inspectingAccess.signedUrl && (
                                  <video
                                    controls
                                    src={inspectingAccess.signedUrl}
                                    className="w-full max-h-[50vh] bg-black rounded-sm"
                                  />
                                )}
                                <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-ucaep-linen/60 border border-ucaep-brown/15 rounded-sm">
                                  <div className="text-xs text-ucaep-ink/75">
                                    <span className="font-semibold text-ucaep-brown">
                                      {inspectingAccess.fileName}
                                    </span>{' '}
                                    · {formatFileSize(inspectingAccess.sizeBytes)} · Lien temporaire 10 min
                                  </div>
                                  {inspectingAccess.signedUrl && (
                                    <a
                                      href={inspectingAccess.signedUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      download={inspectingAccess.fileName || undefined}
                                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d]"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      <span>Ouvrir / Télécharger</span>
                                    </a>
                                  )}
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div className="space-y-8">
                              {/* SECTION 1 : TEXTES ÉCRITS */}
                              <div className="space-y-4">
                                <div className="flex items-center gap-2 border-b border-ucaep-brown/15 pb-2">
                                  <FileText className="w-4 h-4 text-ucaep-brown" />
                                  <h4 className="font-serif text-xl font-semibold text-ucaep-brown">
                                    1. Productions écrites (Texte 1 &amp; Texte 2)
                                  </h4>
                                </div>

                                {/* TEXTE 1 */}
                                <div className="p-5 bg-ucaep-paper/60 border border-ucaep-brown/20 rounded-sm space-y-4">
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ucaep-brown/12 pb-3">
                                    <div>
                                      <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                                        Écrit 1 sur 2
                                      </span>
                                      <h5 className="font-serif text-lg font-semibold text-ucaep-brown">
                                        {slotLabels.slot1Title}
                                      </h5>
                                    </div>
                                    <span
                                      className={`px-2.5 py-1 text-[11px] font-semibold border rounded-sm ${
                                        t1Status
                                          ? SUBMISSION_STATUS_META[t1Status].badgeClass
                                          : 'bg-white text-ucaep-ink/60 border-ucaep-brown/20'
                                      }`}
                                    >
                                      {t1Status
                                        ? SUBMISSION_STATUS_META[t1Status].label
                                        : 'Non soumis'}
                                    </span>
                                  </div>

                                  {t1HasContent ? (
                                    <>
                                      {findGluedTextIssue(inspectingAccess.text1Content)
                                        .hasGluedText && (
                                        <div className="p-3 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-950 leading-relaxed">
                                          <strong>Mise en forme détectée :</strong> des mots sont collés sans espaces dans le texte soumis par le candidat (copier-coller depuis un PDF ou un scan). Vous pouvez lui demander une reprise via « À reprendre ».
                                        </div>
                                      )}
                                      <div className="flex items-center justify-between gap-2 text-[11px] text-ucaep-ink/65 tabular-nums">
                                        <span>
                                          {(inspectingAccess.text1Content || '').length.toLocaleString('fr-FR')} caractères
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (navigator.clipboard && inspectingAccess.text1Content) {
                                              navigator.clipboard
                                                .writeText(inspectingAccess.text1Content)
                                                .catch(() => {});
                                              setCopiedTextSlot(1);
                                              setTimeout(() => setCopiedTextSlot(null), 2000);
                                            }
                                          }}
                                          className="inline-flex items-center gap-1 px-2 py-1 border border-ucaep-brown/20 bg-white rounded-sm text-ucaep-brown hover:bg-ucaep-paper"
                                        >
                                          <Copy className="w-3 h-3" />
                                          <span>
                                            {copiedTextSlot === 1 ? 'Copié' : 'Copier le texte'}
                                          </span>
                                        </button>
                                      </div>
                                      <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm max-h-64 overflow-y-auto">
                                        <p className="text-sm text-ucaep-ink whitespace-pre-wrap break-words leading-relaxed">
                                          {inspectingAccess.text1Content}
                                        </p>
                                      </div>

                                      <div className="space-y-1.5">
                                        <label
                                          htmlFor="review-note-1"
                                          className="block text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown"
                                        >
                                          Observation sur le Texte 1 (optionnel)
                                        </label>
                                        <textarea
                                          id="review-note-1"
                                          rows={2}
                                          value={reviewNote1Draft}
                                          onChange={(e) => setReviewNote1Draft(e.target.value)}
                                          placeholder="Appréciation ou motif de reprise pour le Texte 1..."
                                          className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                                        />
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2">
                                        <button
                                          type="button"
                                          disabled={reviewSaving}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 1,
                                              status: 'validated',
                                              organizerNote: reviewNote1Draft,
                                            })
                                          }
                                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-green text-ucaep-paper hover:bg-[#233d27] disabled:opacity-50"
                                        >
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                          <span>
                                            {t1Validated ? 'Texte 1 validé' : 'Valider le Texte 1'}
                                          </span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewSaving}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 1,
                                              status: 'rejected',
                                              organizerNote: reviewNote1Draft,
                                            })
                                          }
                                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-red-800 text-white hover:bg-red-900 disabled:opacity-50"
                                        >
                                          <XCircle className="w-3.5 h-3.5" />
                                          <span>À reprendre (Texte 1)</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewSaving}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 1,
                                              organizerNote: reviewNote1Draft,
                                            })
                                          }
                                          className="px-3.5 py-2 text-xs font-medium rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50"
                                        >
                                          Enregistrer la note
                                        </button>
                                      </div>
                                    </>
                                  ) : (
                                    <p className="text-xs text-ucaep-ink/65 italic">
                                      Le candidat n&apos;a pas encore soumis le Texte 1.
                                    </p>
                                  )}
                                </div>

                                {/* TEXTE 2 */}
                                <div
                                  className={`p-5 border rounded-sm space-y-4 ${
                                    t1Validated
                                      ? 'bg-ucaep-paper/60 border-ucaep-brown/20'
                                      : 'bg-ucaep-linen/35 border-ucaep-brown/12'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ucaep-brown/12 pb-3">
                                    <div>
                                      <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                                        Écrit 2 sur 2 · Après Texte 1
                                      </span>
                                      <h5 className="font-serif text-lg font-semibold text-ucaep-brown">
                                        {slotLabels.slot2Title}
                                      </h5>
                                    </div>
                                    <span
                                      className={`px-2.5 py-1 text-[11px] font-semibold border rounded-sm ${
                                        t2Status
                                          ? SUBMISSION_STATUS_META[t2Status].badgeClass
                                          : 'bg-white text-ucaep-ink/60 border-ucaep-brown/20'
                                      }`}
                                    >
                                      {t2Status
                                        ? SUBMISSION_STATUS_META[t2Status].label
                                        : 'Non soumis'}
                                    </span>
                                  </div>

                                  {!t1Validated && (
                                    <div className="p-3 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-950 flex items-center gap-2">
                                      <Lock className="w-3.5 h-3.5 shrink-0" />
                                      <span>
                                        Validation séquentielle : validez d&apos;abord le{' '}
                                        <strong>Texte 1</strong> pour pouvoir valider le Texte 2.
                                      </span>
                                    </div>
                                  )}

                                  {t2HasContent ? (
                                    <>
                                      {findGluedTextIssue(inspectingAccess.text2Content)
                                        .hasGluedText && (
                                        <div className="p-3 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-950 leading-relaxed">
                                          <strong>Mise en forme détectée :</strong> des mots sont collés sans espaces dans le texte soumis par le candidat (copier-coller depuis un PDF ou un scan). Vous pouvez lui demander une reprise via « À reprendre ».
                                        </div>
                                      )}
                                      <div className="flex items-center justify-between gap-2 text-[11px] text-ucaep-ink/65 tabular-nums">
                                        <span>
                                          {(inspectingAccess.text2Content || '').length.toLocaleString('fr-FR')} caractères
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (navigator.clipboard && inspectingAccess.text2Content) {
                                              navigator.clipboard
                                                .writeText(inspectingAccess.text2Content)
                                                .catch(() => {});
                                              setCopiedTextSlot(2);
                                              setTimeout(() => setCopiedTextSlot(null), 2000);
                                            }
                                          }}
                                          className="inline-flex items-center gap-1 px-2 py-1 border border-ucaep-brown/20 bg-white rounded-sm text-ucaep-brown hover:bg-ucaep-paper"
                                        >
                                          <Copy className="w-3 h-3" />
                                          <span>
                                            {copiedTextSlot === 2 ? 'Copié' : 'Copier le texte'}
                                          </span>
                                        </button>
                                      </div>
                                      <div className="p-4 bg-white border border-ucaep-brown/15 rounded-sm max-h-64 overflow-y-auto">
                                        <p className="text-sm text-ucaep-ink whitespace-pre-wrap break-words leading-relaxed">
                                          {inspectingAccess.text2Content}
                                        </p>
                                      </div>

                                      <div className="space-y-1.5">
                                        <label
                                          htmlFor="review-note-2"
                                          className="block text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown"
                                        >
                                          Observation sur le Texte 2 (optionnel)
                                        </label>
                                        <textarea
                                          id="review-note-2"
                                          rows={2}
                                          value={reviewNote2Draft}
                                          onChange={(e) => setReviewNote2Draft(e.target.value)}
                                          placeholder="Appréciation ou motif de reprise pour le Texte 2..."
                                          className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                                        />
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2">
                                        <button
                                          type="button"
                                          disabled={reviewSaving || !t1Validated}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 2,
                                              status: 'validated',
                                              organizerNote: reviewNote2Draft,
                                            })
                                          }
                                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-green text-ucaep-paper hover:bg-[#233d27] disabled:opacity-45 disabled:cursor-not-allowed"
                                        >
                                          {t1Validated ? (
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                          ) : (
                                            <Lock className="w-3.5 h-3.5" />
                                          )}
                                          <span>
                                            {t2Status === 'validated'
                                              ? 'Texte 2 validé'
                                              : 'Valider le Texte 2'}
                                          </span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewSaving}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 2,
                                              status: 'rejected',
                                              organizerNote: reviewNote2Draft,
                                            })
                                          }
                                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-red-800 text-white hover:bg-red-900 disabled:opacity-50"
                                        >
                                          <XCircle className="w-3.5 h-3.5" />
                                          <span>À reprendre (Texte 2)</span>
                                        </button>
                                        <button
                                          type="button"
                                          disabled={reviewSaving}
                                          onClick={() =>
                                            handleUpdateSubmissionReview(inspectingItem.id, {
                                              textSlot: 2,
                                              organizerNote: reviewNote2Draft,
                                            })
                                          }
                                          className="px-3.5 py-2 text-xs font-medium rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50"
                                        >
                                          Enregistrer la note
                                        </button>
                                      </div>
                                    </>
                                  ) : (
                                    <p className="text-xs text-ucaep-ink/65 italic">
                                      Le candidat n&apos;a pas encore soumis le Texte 2.
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* SECTION 2 : VIDÉOS FACE CAMÉRA */}
                              <div className="space-y-4">
                                <div className="flex items-center gap-2 border-b border-ucaep-brown/15 pb-2">
                                  <Video className="w-4 h-4 text-ucaep-brown" />
                                  <h4 className="font-serif text-xl font-semibold text-ucaep-brown">
                                    2. Vidéos d&apos;interprétation (Vidéo 1 &amp; Vidéo 2)
                                  </h4>
                                </div>

                                {videoSlots.map(({ slot, title, data: vData, draft, setDraft }) => {
                                  const vStatus = vData?.status;
                                  const isConfirmingPurge = purgeConfirmSlot === slot;
                                  const isPurging = purgeLoadingSlot === slot;

                                  return (
                                    <div
                                      key={slot}
                                      className="p-5 bg-ucaep-paper/60 border border-ucaep-brown/20 rounded-sm space-y-4"
                                    >
                                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ucaep-brown/12 pb-3">
                                        <div>
                                          <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                                            Vidéo {slot} sur 2
                                          </span>
                                          <h5 className="font-serif text-lg font-semibold text-ucaep-brown">
                                            {title}
                                          </h5>
                                        </div>
                                        <span
                                          className={`px-2.5 py-1 text-[11px] font-semibold border rounded-sm ${
                                            vStatus
                                              ? SUBMISSION_STATUS_META[vStatus].badgeClass
                                              : 'bg-white text-ucaep-ink/60 border-ucaep-brown/20'
                                          }`}
                                        >
                                          {vStatus
                                            ? SUBMISSION_STATUS_META[vStatus].label
                                            : 'Non déposée'}
                                        </span>
                                      </div>

                                      {vData ? (
                                        <>
                                          {vData.signedUrl ? (
                                            <video
                                              controls
                                              preload="metadata"
                                              src={vData.signedUrl}
                                              className="w-full max-h-[38vh] bg-black rounded-sm"
                                            />
                                          ) : (
                                            <div className="p-3 bg-amber-50 border border-amber-300 rounded-sm text-xs text-amber-950">
                                              Fichier enregistré ({vData.fileName}), mais le lien de lecture temporaire n&apos;a pas pu être généré.
                                            </div>
                                          )}

                                          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 bg-white border border-ucaep-brown/15 rounded-sm text-xs tabular-nums">
                                            <div className="space-y-0.5 text-ucaep-ink/80">
                                              <p className="font-semibold text-ucaep-brown break-all">
                                                {vData.fileName}
                                              </p>
                                              <p className="text-[11px] text-ucaep-ink/65">
                                                {formatFileSize(vData.sizeBytes)} · Lien signé 10 min
                                              </p>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-2">
                                              {vData.signedUrl && (
                                                <a
                                                  href={vData.signedUrl}
                                                  target="_blank"
                                                  rel="noreferrer"
                                                  download={vData.fileName || undefined}
                                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d]"
                                                >
                                                  <Download className="w-3.5 h-3.5" />
                                                  <span>Télécharger</span>
                                                </a>
                                              )}
                                            </div>
                                          </div>

                                          <div className="space-y-1.5">
                                            <label
                                              htmlFor={`review-video-${slot}`}
                                              className="block text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown"
                                            >
                                              Observation sur la Vidéo {slot} (optionnel)
                                            </label>
                                            <textarea
                                              id={`review-video-${slot}`}
                                              rows={2}
                                              value={draft}
                                              onChange={(e) => setDraft(e.target.value)}
                                              placeholder={`Appréciation ou motif de reprise pour la Vidéo ${slot}...`}
                                              className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-sm"
                                            />
                                          </div>

                                          <div className="flex flex-wrap items-center justify-between gap-3">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <button
                                                type="button"
                                                disabled={reviewSaving || isPurging}
                                                onClick={() =>
                                                  handleUpdateSubmissionReview(inspectingItem.id, {
                                                    videoSlot: slot,
                                                    status: 'validated',
                                                    organizerNote: draft,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-ucaep-green text-ucaep-paper hover:bg-[#233d27] disabled:opacity-50"
                                              >
                                                <CheckCircle2 className="w-3.5 h-3.5" />
                                                <span>
                                                  {vStatus === 'validated'
                                                    ? `Vidéo ${slot} validée`
                                                    : `Valider la Vidéo ${slot}`}
                                                </span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={reviewSaving || isPurging}
                                                onClick={() =>
                                                  handleUpdateSubmissionReview(inspectingItem.id, {
                                                    videoSlot: slot,
                                                    status: 'rejected',
                                                    organizerNote: draft,
                                                  })
                                                }
                                                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm bg-red-800 text-white hover:bg-red-900 disabled:opacity-50"
                                              >
                                                <XCircle className="w-3.5 h-3.5" />
                                                <span>À reprendre (Vidéo {slot})</span>
                                              </button>
                                              <button
                                                type="button"
                                                disabled={reviewSaving || isPurging}
                                                onClick={() =>
                                                  handleUpdateSubmissionReview(inspectingItem.id, {
                                                    videoSlot: slot,
                                                    organizerNote: draft,
                                                  })
                                                }
                                                className="px-3.5 py-2 text-xs font-medium rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50"
                                              >
                                                Enregistrer la note
                                              </button>
                                            </div>

                                            {/* PURGE / LIBÉRATION D'ESPACE SÉCURISÉE EN 2 CLICS */}
                                            {isConfirmingPurge ? (
                                              <div className="flex flex-wrap items-center gap-1.5 bg-red-50 border border-red-300 px-2.5 py-1.5 rounded-sm">
                                                <span className="text-[11px] font-semibold text-red-900">
                                                  Libérer {formatFileSize(vData.sizeBytes)} ?
                                                </span>
                                                <button
                                                  type="button"
                                                  disabled={isPurging}
                                                  onClick={() =>
                                                    handlePurgeSubmissionVideo(inspectingItem.id, slot)
                                                  }
                                                  className="px-2.5 py-1 text-[11px] font-semibold bg-red-800 text-white rounded-sm hover:bg-red-900 disabled:opacity-50"
                                                >
                                                  {isPurging ? 'Suppression...' : 'Confirmer'}
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={isPurging}
                                                  onClick={() => setPurgeConfirmSlot(null)}
                                                  className="px-2 py-1 text-[11px] font-medium border border-ucaep-brown/25 bg-white text-ucaep-brown rounded-sm"
                                                >
                                                  Annuler
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={reviewSaving || isPurging}
                                                onClick={() => setPurgeConfirmSlot(slot)}
                                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-sm border border-red-300 bg-white text-red-800 hover:bg-red-50 disabled:opacity-50"
                                              >
                                                <Trash2 className="w-3.5 h-3.5" />
                                                <span>Libérer l&apos;espace</span>
                                              </button>
                                            )}
                                          </div>
                                        </>
                                      ) : (
                                        <p className="text-xs text-ucaep-ink/65 italic">
                                          Aucune Vidéo {slot} enregistrée pour le moment.
                                        </p>
                                      )}

                                      {/* IMPORT / REMPLACEMENT DIRECT PAR L'ADMINISTRATEUR */}
                                      <div className="pt-3 border-t border-ucaep-brown/12 flex flex-wrap items-center justify-between gap-2">
                                        <label
                                          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-sm border transition-colors cursor-pointer ${
                                            inspectUploadSlot === slot
                                              ? 'bg-ucaep-paper border-ucaep-brown/20 text-ucaep-brown/60 cursor-wait'
                                              : 'bg-white border-ucaep-gold/70 text-ucaep-brown hover:bg-[#F7E6C8]/35'
                                          }`}
                                        >
                                          <Upload className="w-3.5 h-3.5" />
                                          <span>
                                            {inspectUploadSlot === slot
                                              ? `Envoi Vidéo ${slot} (${inspectUploadProgress ?? 0} %)...`
                                              : vData
                                                ? `Remplacer la Vidéo ${slot}`
                                                : `Importer la Vidéo ${slot}`}
                                          </span>
                                          <input
                                            type="file"
                                            accept={VIDEO_ACCEPT_ATTRIBUTE}
                                            disabled={inspectUploadSlot !== null}
                                            onChange={(e) => {
                                              const file = e.target.files?.[0] || null;
                                              void handleInspectSlotUpload(slot, file);
                                              e.target.value = '';
                                            }}
                                            className="sr-only"
                                          />
                                        </label>

                                        {inspectUploadSlot === slot &&
                                          inspectUploadProgress !== null && (
                                            <div className="flex-1 min-w-[140px] max-w-xs h-2 bg-ucaep-brown/15 rounded-sm overflow-hidden">
                                              <div
                                                className="h-full bg-ucaep-gold transition-all duration-150"
                                                style={{
                                                  width: `${Math.min(100, Math.max(4, inspectUploadProgress))}%`,
                                                }}
                                              />
                                            </div>
                                          )}
                                      </div>

                                      {inspectUploadError && inspectUploadSlot === null && (
                                        <p className="text-xs text-red-800">{inspectUploadError}</p>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>

                              {/* SECTION 3 : PUBLICATION SUR LE SITE & ENCOURAGEMENTS PUBLICS */}
                              {(inspectingAccess.video1 || inspectingAccess.video2) && (
                                <div className="p-5 bg-ucaep-paper/70 border border-ucaep-brown/20 rounded-sm space-y-4">
                                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ucaep-brown/12 pb-3">
                                    <div>
                                      <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                                        Diffusion publique &amp; soutien
                                      </p>
                                      <h4 className="font-serif text-xl font-semibold text-ucaep-brown">
                                        3. Publication des 2 vidéos sur le site
                                      </h4>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        disabled={publishingSubmissionId === inspectingItem.id}
                                        onClick={() => handleTogglePublishSubmission(inspectingItem)}
                                        className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-sm border transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                                          inspectingItem.publishedToGallery
                                            ? 'bg-emerald-50 text-emerald-900 border-emerald-400 hover:bg-emerald-100'
                                            : 'bg-ucaep-gold text-ucaep-ink border-ucaep-gold hover:bg-[#c38c2d]'
                                        }`}
                                      >
                                        <Globe className="w-3.5 h-3.5" />
                                        <span>
                                          {publishingSubmissionId === inspectingItem.id
                                            ? 'Mise à jour...'
                                            : inspectingItem.publishedToGallery
                                              ? 'Retirer de la galerie publique'
                                              : 'Mettre les vidéos en ligne'}
                                        </span>
                                      </button>

                                      {inspectingItem.publishedToGallery &&
                                        inspectingItem.shortCode && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleCopyShortLink(
                                                inspectingItem.id,
                                                inspectingItem.shortCode!,
                                              )
                                            }
                                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper whitespace-nowrap shrink-0"
                                          >
                                            <Copy className="w-3.5 h-3.5" />
                                            <span>
                                              {copiedShortUrlId === inspectingItem.id
                                                ? 'Lien copié'
                                                : `Copier /v/${inspectingItem.shortCode}`}
                                            </span>
                                          </button>
                                        )}
                                    </div>
                                  </div>

                                  {inspectEngagement && (
                                    <div className="space-y-3">
                                      <div className="flex flex-wrap items-center gap-4 text-xs text-ucaep-brown tabular-nums">
                                        <span className="inline-flex items-center gap-1.5 font-semibold">
                                          <Heart className="w-3.5 h-3.5 text-red-700" />
                                          <span>{inspectEngagement.heartsCount} cœur(s)</span>
                                        </span>
                                        <span>
                                          Bravo : {inspectEngagement.reactions.bravo} · Éloquent :{' '}
                                          {inspectEngagement.reactions.eloquent} · Inspirant :{' '}
                                          {inspectEngagement.reactions.inspirant} · Coup de cœur :{' '}
                                          {inspectEngagement.reactions.coup_de_coeur}
                                        </span>
                                      </div>

                                      {inspectEngagement.comments.length > 0 && (
                                        <div className="space-y-2 pt-2 border-t border-ucaep-brown/10">
                                          <p className="text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown/75">
                                            Messages du public ({inspectEngagement.comments.length})
                                          </p>
                                          <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                                            {inspectEngagement.comments.map((c) => (
                                              <div
                                                key={c.id}
                                                className="p-2.5 bg-white border border-ucaep-brown/15 rounded-sm flex items-start justify-between gap-3 text-xs"
                                              >
                                                <div className="space-y-0.5 min-w-0">
                                                  <p className="font-semibold text-ucaep-brown">
                                                    {c.authorName}
                                                  </p>
                                                  <p className="text-ucaep-ink/85 break-words">
                                                    {c.message}
                                                  </p>
                                                </div>
                                                <button
                                                  type="button"
                                                  disabled={deletingCommentId === c.id}
                                                  onClick={() =>
                                                    handleDeletePublicComment(
                                                      inspectingItem.registrationId,
                                                      c.id,
                                                    )
                                                  }
                                                  className="p-1 text-red-800 hover:bg-red-50 border border-red-200 rounded-sm shrink-0"
                                                  title="Supprimer ce commentaire"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ONGLET MESSAGES & DIFFICULTÉS CANDIDATS */}
        {tab === 'messages' && (
          <div className="space-y-6">
            <div className="p-6 bg-white border border-ucaep-brown/15 rounded-sm space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-ucaep-brown/12 pb-4">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                    Support candidats &amp; messagerie
                  </p>
                  <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
                    Difficultés signalées sur /depot et messages de contact
                  </h2>
                  <p className="text-xs text-ucaep-ink/75 leading-relaxed">
                    Retrouvez ici toutes les demandes envoyées depuis le bouton « Signaler une difficulté » sur l&apos;espace de dépôt ainsi que les messages de la page Contact.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => loadOverview()}
                  disabled={isRefreshing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  <span>Actualiser</span>
                </button>
              </div>

              {contactActionError && (
                <div
                  role="alert"
                  className="p-3.5 bg-red-50 border border-red-300 rounded-sm text-xs text-red-900 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{contactActionError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 tabular-nums">
                {(
                  [
                    { id: 'all', label: `Tout (${contactStats.total})` },
                    { id: 'depot', label: `Difficultés dépôt (${contactStats.depotTotal})` },
                    { id: 'non_lu', label: `Non lus (${contactStats.unread})` },
                    { id: 'traite', label: `Traités (${contactStats.traite})` },
                  ] as const
                ).map((flt) => (
                  <button
                    key={flt.id}
                    type="button"
                    onClick={() => setContactFilter(flt.id)}
                    className={`px-3.5 py-1.5 text-xs font-semibold rounded-sm border transition-colors whitespace-nowrap shrink-0 ${
                      contactFilter === flt.id
                        ? 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown'
                        : 'bg-ucaep-paper/50 text-ucaep-brown border-ucaep-brown/20 hover:border-ucaep-gold'
                    }`}
                  >
                    {flt.label}
                  </button>
                ))}
              </div>

              {filteredContacts.length === 0 ? (
                <div className="p-8 bg-ucaep-paper/45 border border-ucaep-brown/12 rounded-sm text-sm text-ucaep-ink/70 text-center">
                  Aucun message ou signalement dans cette catégorie pour le moment.
                </div>
              ) : (
                <div className="space-y-3.5">
                  {filteredContacts.map((item) => {
                    const isDepotReport = item.subject.startsWith('[Difficulté Dépôt');
                    const isTreated = item.status === 'traite';
                    const isBusy = contactSavingId === item.id;
                    const mailSubject = encodeURIComponent(`Re: ${item.subject} — Concours UCAEP`);

                    return (
                      <article
                        key={item.id}
                        className={`p-5 border rounded-sm space-y-3 ${
                          isTreated
                            ? 'bg-ucaep-paper/40 border-ucaep-brown/12'
                            : 'bg-white border-ucaep-gold/45'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 font-semibold border rounded-sm ${
                                  isDepotReport
                                    ? 'bg-amber-50 text-amber-950 border-amber-300'
                                    : 'bg-ucaep-paper text-ucaep-brown border-ucaep-brown/20'
                                }`}
                              >
                                <MessageSquare className="w-3 h-3" />
                                <span>
                                  {isDepotReport ? 'Difficulté dépôt' : 'Contact général'}
                                </span>
                              </span>
                              <span
                                className={`px-2 py-0.5 font-semibold border rounded-sm ${
                                  isTreated
                                    ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                                    : 'bg-red-50 text-red-900 border-red-300'
                                }`}
                              >
                                {isTreated ? 'Traité' : 'Non lu'}
                              </span>
                              <span className="text-ucaep-ink/60 tabular-nums">
                                {formatFrenchDate(item.createdAt)}
                              </span>
                            </div>

                            <h3 className="font-serif text-lg font-semibold text-ucaep-brown">
                              {item.subject}
                            </h3>
                            <p className="text-xs text-ucaep-ink/75">
                              De <strong>{item.name}</strong> ·{' '}
                              <span className="font-mono">{item.email}</span>
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <a
                              href={`mailto:${item.email}?subject=${mailSubject}`}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper whitespace-nowrap shrink-0"
                            >
                              <Mail className="w-3.5 h-3.5" />
                              <span>Répondre par e-mail</span>
                            </a>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleContactStatus(item)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-sm transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 ${
                                isTreated
                                  ? 'border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper'
                                  : 'bg-ucaep-green text-ucaep-paper hover:bg-[#233d27]'
                              }`}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {isBusy
                                  ? 'Mise à jour...'
                                  : isTreated
                                    ? 'Rouvrir (non lu)'
                                    : 'Marquer comme traité'}
                              </span>
                            </button>
                          </div>
                        </div>

                        <div className="p-3.5 bg-ucaep-paper/55 border border-ucaep-brown/10 rounded-sm text-xs sm:text-sm text-ucaep-ink/88 leading-relaxed whitespace-pre-line">
                          {item.message}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ONGLET CONFIG */}
        {tab === 'config' && (
          <div className="max-w-2xl p-6 sm:p-8 bg-white border border-ucaep-brown/15 rounded-sm space-y-5">
            <h2 className="font-serif text-2xl font-semibold text-ucaep-brown">
              Lien Google Apps Script / Google Sheets
            </h2>
            <p className="text-sm text-ucaep-ink/75 leading-relaxed">
              Quand cette adresse Web App est renseignée, chaque inscription envoyée sur
              le site est automatiquement transmise à votre feuille Google Sheets sans
              bloquer l&apos;enregistrement dans Supabase.
            </p>
            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="gas-url"
                  className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                >
                  Adresse Web App Google Apps Script
                </label>
                <input
                  id="gas-url"
                  type="url"
                  value={gasUrl}
                  onChange={(e) => setGasUrl(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full px-3.5 py-2.5 text-sm border border-ucaep-brown/25 rounded-sm"
                />
              </div>
              {gasTestMsg && (
                <p className="p-3 text-xs bg-ucaep-green/10 text-ucaep-green border border-ucaep-green/25 rounded-sm">
                  {gasTestMsg}
                </p>
              )}
              {gasTestError && (
                <p className="p-3 text-xs bg-red-50 text-red-900 border border-red-800/20 rounded-sm">
                  {gasTestError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  className="px-5 py-2.5 text-sm font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d]"
                >
                  Enregistrer le lien
                </button>
                <button
                  type="button"
                  onClick={handleTestGas}
                  className="px-5 py-2.5 text-sm font-medium rounded-sm border border-ucaep-brown/25 text-ucaep-brown hover:bg-ucaep-brown/5"
                >
                  Tester la connexion
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* MODALE APERÇU VISITEUR IN-APP */}
      {previewOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Aperçu visiteur du site public"
          className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-3 sm:p-6"
        >
          <div className="bg-ucaep-paper border border-ucaep-brown/25 rounded-sm shadow-2xl w-full max-w-6xl h-[90vh] flex flex-col overflow-hidden">
            {/* Barre supérieure de contrôle */}
            <div className="px-4 sm:px-6 py-3.5 bg-white border-b border-ucaep-brown/15 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-ucaep-green">
                  Aperçu visiteur en direct
                </p>
                <p className="text-xs text-ucaep-ink/75 tabular-nums">
                  {data.settings?.siteDisplay?.mode === 'phase_single_page'
                    ? `Mode Page Unique · ${data.settings.siteDisplay.activePhaseId}`
                    : 'Mode Site Complet (Multi-pages)'}{' '}
                  ·{' '}
                  {data.phases
                    .map(
                      (p) =>
                        `P${p.number}: ${p.isRevealed ? 'Révélée' : 'Masquée'}`,
                    )
                    .join(' · ')}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(['/', '/parcours', '/concours'] as const).map((route) => (
                  <button
                    key={route}
                    type="button"
                    onClick={() => {
                      setPreviewRoute(route);
                      setPreviewKey((k) => k + 1);
                    }}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-sm border ${
                      previewRoute === route
                        ? 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown'
                        : 'bg-ucaep-paper text-ucaep-brown border-ucaep-brown/20'
                    }`}
                  >
                    {route === '/' ? 'Accueil' : route === '/parcours' ? 'Parcours' : 'Concours'}
                  </button>
                ))}

                <div className="inline-flex border border-ucaep-brown/20 rounded-sm overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setPreviewDevice('desktop')}
                    className={`px-2.5 py-1.5 text-xs inline-flex items-center gap-1 ${
                      previewDevice === 'desktop'
                        ? 'bg-ucaep-green text-ucaep-paper'
                        : 'bg-white text-ucaep-brown'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Bureau</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewDevice('mobile')}
                    className={`px-2.5 py-1.5 text-xs inline-flex items-center gap-1 ${
                      previewDevice === 'mobile'
                        ? 'bg-ucaep-green text-ucaep-paper'
                        : 'bg-white text-ucaep-brown'
                    }`}
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Mobile</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setPreviewKey((k) => k + 1)}
                  className="p-1.5 rounded-sm border border-ucaep-brown/20 text-ucaep-brown hover:bg-ucaep-paper"
                  title="Recharger l'aperçu"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewOpen(false)}
                  className="p-1.5 rounded-sm border border-ucaep-brown/20 text-ucaep-brown hover:bg-red-50 hover:text-red-800"
                  title="Fermer l'aperçu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Cadre iframe centré */}
            <div className="flex-1 bg-ucaep-brown/10 p-3 sm:p-5 overflow-auto flex justify-center">
              <iframe
                key={`${previewRoute}-${previewKey}`}
                src={previewRoute}
                title="Aperçu visiteur du site public UCAEP"
                className={`bg-white border border-ucaep-brown/20 rounded-sm shadow-lg h-full transition-all duration-200 ${
                  previewDevice === 'mobile' ? 'w-[390px]' : 'w-full'
                }`}
              />
            </div>
          </div>
        </div>
      )}

      {/* MODALE ÉVALUATION, NOTE & PROGRESSION DU CANDIDAT */}
      {editingCandidate && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Évaluation et progression du candidat"
          className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
        >
          <div className="bg-ucaep-paper border border-ucaep-brown/25 rounded-sm shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="px-6 py-4 bg-white border-b border-ucaep-brown/15 flex items-start justify-between gap-4">
              <div className="space-y-0.5">
                <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                  Décision du jury &amp; suivi candidat
                </p>
                <h3 className="font-serif text-2xl font-semibold text-ucaep-brown">
                  {editingCandidate.firstName} {editingCandidate.lastName}
                </h3>
                <p className="text-xs text-ucaep-ink/70 tabular-nums">
                  <span className="font-mono font-semibold text-ucaep-brown">
                    {editingCandidate.referenceCode}
                  </span>
                  {' · '}
                  {editingCandidate.department} ({editingCandidate.studyLevel})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingCandidate(null)}
                className="p-1.5 rounded-sm border border-ucaep-brown/20 text-ucaep-brown hover:bg-ucaep-paper"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {progModalError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 border border-red-300 rounded-sm text-xs text-red-900 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{progModalError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="prog-phase"
                    className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                  >
                    Phase atteinte
                  </label>
                  <select
                    id="prog-phase"
                    value={progPhaseDraft}
                    onChange={(e) =>
                      setProgPhaseDraft(e.target.value as CompetitionPhaseId)
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold"
                  >
                    <option value="phase-1">Phase 01 · La Plume</option>
                    <option value="phase-2">Phase 02 · La Connaissance</option>
                    <option value="phase-3">Phase 03 · L&apos;Éloquence (Finale)</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="prog-decision"
                    className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                  >
                    Statut d&apos;admission
                  </label>
                  <select
                    id="prog-decision"
                    value={progDecisionDraft}
                    onChange={(e) =>
                      setProgDecisionDraft(
                        e.target.value as CandidateAdmissionDecision,
                      )
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold"
                  >
                    <option value="active">En cours d&apos;évaluation</option>
                    <option value="admitted">
                      Admis(e) · Passage confirmé (animation festive)
                    </option>
                    <option value="eliminated">
                      Non admis(e) · Retiré(e) (bloque l&apos;espace de dépôt)
                    </option>
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="prog-score"
                  className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                >
                  Note attribuée au candidat (visible dans son espace personnel)
                </label>
                <input
                  id="prog-score"
                  type="text"
                  maxLength={40}
                  value={progScoreDraft}
                  onChange={(e) => setProgScoreDraft(e.target.value)}
                  placeholder="Ex. 16,5 / 20"
                  className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="prog-reco"
                  className="block text-xs font-semibold uppercase tracking-wider text-ucaep-brown"
                >
                  Recommandations ou consignes de l&apos;administrateur
                </label>
                <textarea
                  id="prog-reco"
                  rows={4}
                  maxLength={1500}
                  value={progRecommendationDraft}
                  onChange={(e) => setProgRecommendationDraft(e.target.value)}
                  placeholder="Écrivez vos appréciations, conseils de diction ou consignes pour la suite du concours..."
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold leading-relaxed"
                />
                <p className="text-[11px] text-ucaep-ink/60 text-right tabular-nums">
                  {progRecommendationDraft.length} / 1500 caractères
                </p>
              </div>

              <div className="p-3.5 bg-white border border-ucaep-brown/12 rounded-sm text-xs text-ucaep-ink/75 leading-relaxed">
                Le candidat retrouve immédiatement sa <strong>note</strong>, vos{' '}
                <strong>recommandations</strong> et l&apos;animation correspondant à son
                résultat dès qu&apos;il ouvre son espace personnel (<code>/depot</code>).
                En cas de non-admission, il conserve l&apos;accès à toutes les pages
                publiques mais ne peut plus déposer de productions.
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-ucaep-brown/15">
                <div className="flex flex-wrap items-center gap-2">
                  {getNextPhaseId(progPhaseDraft) && (
                    <button
                      type="button"
                      disabled={progressionSavingId === editingCandidate.id}
                      onClick={() => handleModalSaveProgression('admitted', true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-sm bg-ucaep-green text-ucaep-paper hover:bg-[#233d27] transition-colors disabled:opacity-50"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5" />
                      <span>Admettre à la phase suivante</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={progressionSavingId === editingCandidate.id}
                    onClick={() => handleModalSaveProgression()}
                    className="px-4 py-2.5 text-xs font-semibold rounded-sm bg-ucaep-gold text-ucaep-ink hover:bg-[#c38c2d] transition-colors disabled:opacity-50"
                  >
                    {progressionSavingId === editingCandidate.id
                      ? 'Enregistrement...'
                      : 'Enregistrer la fiche'}
                  </button>

                  <button
                    type="button"
                    disabled={progressionSavingId === editingCandidate.id}
                    onClick={() => handleModalSaveProgression('eliminated', false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-sm border border-red-300 bg-red-50 text-red-900 hover:bg-red-100 transition-colors disabled:opacity-50"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>Marquer non admis(e)</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setEditingCandidate(null)}
                  className="px-3.5 py-2 text-xs font-medium text-ucaep-brown hover:underline"
                >
                  Fermer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODALE IMPORT & MISE EN LIGNE VIDÉO PAR CANDIDAT */}
      {videoManagerOpen && (() => {
        const eligibleCandidates = (data?.registrations || []).filter(
          (r) => r.progression?.decision !== 'eliminated',
        );
        const currentIdx = eligibleCandidates.findIndex(
          (r) => r.id === videoManagerRegId,
        );
        const selectedCandidate =
          currentIdx >= 0 ? eligibleCandidates[currentIdx] : eligibleCandidates[0] || null;
        const matchedSubmission = selectedCandidate
          ? submissions.find(
              (s) =>
                s.registrationId === selectedCandidate.id &&
                s.phaseId === videoManagerPhaseId,
            ) || null
          : null;
        const slotLabels = getPhaseVideoSlotLabels(videoManagerPhaseId);
        const hasAnyVideo = Boolean(
          videoManagerAccess?.video1 ||
            videoManagerAccess?.video2 ||
            matchedSubmission?.video1Name ||
            matchedSubmission?.video2Name,
        );

        const moveToCandidate = (nextIdx: number) => {
          const target = eligibleCandidates[nextIdx];
          if (!target) return;
          setVideoManagerRegId(target.id);
          setVideoManagerError('');
          void loadVideoManagerCandidateAccess(target.id, videoManagerPhaseId);
        };

        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Importer et mettre en ligne les vidéos d'un candidat"
            className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          >
            <div className="w-full max-w-4xl bg-white border border-ucaep-brown/20 rounded-sm shadow-2xl overflow-hidden my-6">
              <div className="px-6 py-4 bg-ucaep-paper border-b border-ucaep-brown/15 flex items-start justify-between gap-4">
                <div className="space-y-0.5">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                    Import direct administrateur · Vidéo 1 &amp; Vidéo 2
                  </p>
                  <h3 className="font-serif text-2xl font-semibold text-ucaep-brown">
                    Réimporter les vidéos &amp; mettre en ligne
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setVideoManagerOpen(false)}
                  aria-label="Fermer"
                  className="p-1.5 text-ucaep-brown/70 hover:text-ucaep-brown rounded-sm"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-6 max-h-[78vh] overflow-y-auto">
                {/* SÉLECTEUR CANDIDAT + NAVIGATION RAPIDE */}
                <div className="p-4 bg-ucaep-paper/65 border border-ucaep-brown/15 rounded-sm grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-6 space-y-1">
                    <label
                      htmlFor="vm-candidate"
                      className="block text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown"
                    >
                      Candidat ({currentIdx >= 0 ? currentIdx + 1 : 0}/{eligibleCandidates.length})
                    </label>
                    <select
                      id="vm-candidate"
                      value={selectedCandidate?.id || ''}
                      disabled={videoManagerUploadSlot !== null}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setVideoManagerRegId(nextId);
                        void loadVideoManagerCandidateAccess(nextId, videoManagerPhaseId);
                      }}
                      className="w-full px-3 py-2 text-sm font-medium bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold"
                    >
                      {eligibleCandidates.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          {cand.firstName} {cand.lastName} ({cand.referenceCode})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-3 space-y-1">
                    <label
                      htmlFor="vm-phase"
                      className="block text-[11px] font-semibold uppercase tracking-wider text-ucaep-brown"
                    >
                      Phase
                    </label>
                    <select
                      id="vm-phase"
                      value={videoManagerPhaseId}
                      disabled={videoManagerUploadSlot !== null}
                      onChange={(e) => {
                        const nextPhase =
                          e.target.value === 'phase-2' ? 'phase-2' : 'phase-1';
                        setVideoManagerPhaseId(nextPhase);
                        if (selectedCandidate) {
                          void loadVideoManagerCandidateAccess(
                            selectedCandidate.id,
                            nextPhase,
                          );
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-medium bg-white border border-ucaep-brown/25 rounded-sm focus:outline-none focus:border-ucaep-gold"
                    >
                      <option value="phase-1">Phase 01 · La Plume</option>
                      <option value="phase-2">Phase 02 · La Connaissance</option>
                    </select>
                  </div>

                  <div className="md:col-span-3 flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={currentIdx <= 0 || videoManagerUploadSlot !== null}
                      onClick={() => moveToCandidate(currentIdx - 1)}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Préc.</span>
                    </button>
                    <button
                      type="button"
                      disabled={
                        currentIdx < 0 ||
                        currentIdx >= eligibleCandidates.length - 1 ||
                        videoManagerUploadSlot !== null
                      }
                      onClick={() => moveToCandidate(currentIdx + 1)}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper disabled:opacity-40"
                    >
                      <span>Suiv.</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {videoManagerError && (
                  <div
                    role="alert"
                    className="p-3.5 bg-red-50 border border-red-300 rounded-sm text-xs text-red-900 flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{videoManagerError}</span>
                  </div>
                )}

                {!selectedCandidate ? (
                  <p className="text-sm text-ucaep-ink/70">
                    Aucun candidat éligible disponible.
                  </p>
                ) : videoManagerLoading ? (
                  <div className="py-10 text-center text-sm text-ucaep-ink/70">
                    Chargement du dossier de {selectedCandidate.firstName}{' '}
                    {selectedCandidate.lastName}...
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {([1, 2] as const).map((slot) => {
                      const vData =
                        slot === 1
                          ? videoManagerAccess?.video1
                          : videoManagerAccess?.video2;
                      const slotTitle =
                        slot === 1 ? slotLabels.slot1Title : slotLabels.slot2Title;
                      const isUploadingThis = videoManagerUploadSlot === slot;

                      return (
                        <div
                          key={slot}
                          className="p-5 bg-ucaep-paper/45 border border-ucaep-brown/20 rounded-sm space-y-4 flex flex-col justify-between"
                        >
                          <div className="space-y-3">
                            <div className="flex items-center justify-between gap-2 border-b border-ucaep-brown/12 pb-2.5">
                              <div>
                                <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
                                  Vidéo {slot} sur 2
                                </p>
                                <h4 className="font-serif text-base font-semibold text-ucaep-brown">
                                  {slotTitle}
                                </h4>
                              </div>
                              <span
                                className={`px-2 py-0.5 text-[11px] font-semibold border rounded-sm shrink-0 ${
                                  vData
                                    ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                                    : 'bg-white text-ucaep-ink/60 border-ucaep-brown/20'
                                }`}
                              >
                                {vData ? 'Prête' : 'Vide'}
                              </span>
                            </div>

                            {vData ? (
                              <div className="space-y-2">
                                {vData.signedUrl && (
                                  <video
                                    controls
                                    preload="metadata"
                                    src={vData.signedUrl}
                                    className="w-full max-h-48 bg-black rounded-sm"
                                  />
                                )}
                                <p className="text-[11px] text-ucaep-ink/75 truncate tabular-nums">
                                  <strong className="text-ucaep-brown">
                                    {vData.fileName}
                                  </strong>{' '}
                                  · {formatFileSize(vData.sizeBytes)}
                                </p>
                              </div>
                            ) : (
                              <div className="py-8 px-4 bg-white border border-dashed border-ucaep-brown/25 rounded-sm text-center text-xs text-ucaep-ink/60">
                                Aucune Vidéo {slot} importée pour ce candidat.
                              </div>
                            )}
                          </div>

                          <div className="space-y-2 pt-2">
                            <label
                              className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-sm border transition-colors cursor-pointer ${
                                isUploadingThis
                                  ? 'bg-ucaep-paper border-ucaep-brown/25 text-ucaep-brown/65 cursor-wait'
                                  : vData
                                    ? 'bg-white border-ucaep-brown/30 text-ucaep-brown hover:border-ucaep-gold'
                                    : 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown hover:bg-[#3a1f16]'
                              }`}
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>
                                {isUploadingThis
                                  ? `Import Vidéo ${slot} (${videoManagerProgress ?? 0} %)...`
                                  : vData
                                    ? `Remplacer la Vidéo ${slot}`
                                    : `Importer la Vidéo ${slot}`}
                              </span>
                              <input
                                type="file"
                                accept={VIDEO_ACCEPT_ATTRIBUTE}
                                disabled={videoManagerUploadSlot !== null}
                                onChange={(e) => {
                                  const file = e.target.files?.[0] || null;
                                  void handleManagerSlotUpload(slot, file);
                                  e.target.value = '';
                                }}
                                className="sr-only"
                              />
                            </label>

                            {isUploadingThis && videoManagerProgress !== null && (
                              <div className="w-full h-2 bg-ucaep-brown/15 rounded-sm overflow-hidden">
                                <div
                                  className="h-full bg-ucaep-gold transition-all duration-150"
                                  style={{
                                    width: `${Math.min(100, Math.max(4, videoManagerProgress))}%`,
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* BARRE DE PUBLICATION FINALE */}
                {selectedCandidate && (
                  <div className="p-4 bg-ucaep-paper border border-ucaep-brown/20 rounded-sm flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-semibold text-ucaep-brown">
                        {selectedCandidate.firstName} {selectedCandidate.lastName} ·{' '}
                        <span className="font-mono">{selectedCandidate.referenceCode}</span>
                      </p>
                      <p className="text-ucaep-ink/75">
                        {matchedSubmission?.publishedToGallery &&
                        matchedSubmission.shortCode ? (
                          <span className="text-ucaep-green font-semibold">
                            En ligne sur le site (/v/{matchedSubmission.shortCode})
                          </span>
                        ) : hasAnyVideo ? (
                          'Vidéos importées — prêtes à être mises en ligne.'
                        ) : (
                          'Importez au moins une vidéo (idéalement Vidéo 1 et Vidéo 2) pour publier.'
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {matchedSubmission && hasAnyVideo && (
                        <button
                          type="button"
                          disabled={
                            publishingSubmissionId === matchedSubmission.id ||
                            videoManagerUploadSlot !== null
                          }
                          onClick={() => handleTogglePublishSubmission(matchedSubmission)}
                          className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-sm border transition-colors disabled:opacity-50 whitespace-nowrap ${
                            matchedSubmission.publishedToGallery
                              ? 'bg-emerald-50 text-emerald-900 border-emerald-400 hover:bg-emerald-100'
                              : 'bg-ucaep-gold text-ucaep-ink border-ucaep-gold hover:bg-[#c38c2d]'
                          }`}
                        >
                          <Globe className="w-3.5 h-3.5" />
                          <span>
                            {publishingSubmissionId === matchedSubmission.id
                              ? 'Mise à jour...'
                              : matchedSubmission.publishedToGallery
                                ? 'Retirer du site'
                                : 'Mettre en ligne sur le site'}
                          </span>
                        </button>
                      )}

                      {matchedSubmission?.publishedToGallery &&
                        matchedSubmission.shortCode && (
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyShortLink(
                                matchedSubmission.id,
                                matchedSubmission.shortCode!,
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-semibold rounded-sm border border-ucaep-brown/25 bg-white text-ucaep-brown hover:bg-ucaep-paper whitespace-nowrap"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>
                              {copiedShortUrlId === matchedSubmission.id
                                ? 'Lien copié'
                                : `Copier /v/${matchedSubmission.shortCode}`}
                            </span>
                          </button>
                        )}

                      {currentIdx >= 0 && currentIdx < eligibleCandidates.length - 1 && (
                        <button
                          type="button"
                          disabled={videoManagerUploadSlot !== null}
                          onClick={() => moveToCandidate(currentIdx + 1)}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-sm bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] disabled:opacity-45 whitespace-nowrap"
                        >
                          <span>Candidat suivant</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
