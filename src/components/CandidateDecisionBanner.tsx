import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Award,
  BookOpen,
  Compass,
  Feather,
  Home,
  Lock,
  Mail,
  Newspaper,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { EDITORIAL_EASE, EDITORIAL_SPRING } from '../lib/motion';
import type {
  CandidateProgressionRecord,
  CompetitionPhaseId,
  SubmissionPublicPhaseStatus,
} from '../types/competition';

interface CandidateDecisionBannerProps {
  candidateName: string;
  referenceCode: string;
  progression: CandidateProgressionRecord;
  phases: SubmissionPublicPhaseStatus[];
}

const PHASE_FALLBACK_LABELS: Record<
  CompetitionPhaseId,
  { number: string; title: string; subtitle: string }
> = {
  'phase-1': {
    number: '01',
    title: 'La Plume',
    subtitle: 'Écriture personnelle et lecture vidéo',
  },
  'phase-2': {
    number: '02',
    title: 'La Connaissance',
    subtitle: 'Vulgarisation scientifique et réflexion éducative',
  },
  'phase-3': {
    number: '03',
    title: "L'Éloquence",
    subtitle: 'Ateliers et Grande Finale en présentiel à l’ENSET de Lokossa',
  },
};

function getFirstName(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return 'Candidat(e)';
  return trimmed.split(/\s+/)[0] || trimmed;
}

function formatDecisionDate(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(ms));
}

export function CandidateDecisionBanner({
  candidateName,
  referenceCode,
  progression,
  phases,
}: CandidateDecisionBannerProps) {
  const shouldReduce = useReducedMotion();
  const [replaySeed, setReplaySeed] = useState(0);

  const firstName = getFirstName(candidateName);
  const phaseMeta =
    phases.find((p) => p.id === progression.currentPhaseId) || null;
  const fallbackMeta =
    PHASE_FALLBACK_LABELS[progression.currentPhaseId] ||
    PHASE_FALLBACK_LABELS['phase-1'];
  const phaseNumber = phaseMeta?.number || fallbackMeta.number;
  const phaseTitle = phaseMeta?.title || fallbackMeta.title;
  const phaseSubtitle = fallbackMeta.subtitle;

  const hasScore = Boolean(progression.score && progression.score.trim());
  const hasRecommendation = Boolean(
    progression.recommendation && progression.recommendation.trim(),
  );
  const decidedDateLabel = formatDecisionDate(
    progression.decidedAt || progression.updatedAt,
  );

  // 1) CANDIDAT ADMIS À LA PHASE SUIVANTE : Animation cérémonielle dédiée
  if (progression.decision === 'admitted') {
    const reachedOrder =
      progression.currentPhaseId === 'phase-3'
        ? 3
        : progression.currentPhaseId === 'phase-2'
          ? 2
          : 1;

    return (
      <motion.section
        key={`admitted-${replaySeed}-${progression.currentPhaseId}`}
        aria-label="Notification officielle d'admission à la phase suivante"
        initial={shouldReduce ? false : { opacity: 0, y: 18, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.55, ease: EDITORIAL_EASE }}
        className="relative overflow-hidden rounded-[2px] border border-ucaep-gold/70 bg-[#171412] text-[#FBF9F5]"
      >
        {/* Halo doré subtil + reflets scéniques GPU uniquement */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_75%_60%_at_50%_0%,rgba(209,154,58,0.22),transparent_72%)]"
        />

        {!shouldReduce && (
          <motion.div
            aria-hidden="true"
            initial={{ x: '-120%', opacity: 0 }}
            animate={{ x: '160%', opacity: [0, 0.55, 0] }}
            transition={{ duration: 1.5, delay: 0.25, ease: EDITORIAL_EASE }}
            className="pointer-events-none absolute inset-y-0 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-ucaep-gold/20 to-transparent"
          />
        )}

        {/* Éclats géométriques fins lors de l'ouverture */}
        {!shouldReduce && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            {[
              { left: '12%', top: '20%', delay: 0.18, yEnd: -26 },
              { left: '28%', top: '14%', delay: 0.3, yEnd: -34 },
              { left: '72%', top: '16%', delay: 0.24, yEnd: -28 },
              { left: '86%', top: '24%', delay: 0.36, yEnd: -22 },
            ].map((spark, idx) => (
              <motion.span
                key={idx}
                style={{ left: spark.left, top: spark.top }}
                initial={{ opacity: 0, y: 12, scale: 0.4 }}
                animate={{
                  opacity: [0, 0.95, 0],
                  y: [12, spark.yEnd],
                  scale: [0.4, 1.1, 0.7],
                }}
                transition={{
                  duration: 1.8,
                  delay: spark.delay,
                  ease: EDITORIAL_EASE,
                }}
                className="absolute block h-1.5 w-1.5 rotate-45 bg-ucaep-gold"
              />
            ))}
          </div>
        )}

        <div className="relative z-10 p-6 sm:p-8 space-y-6">
          {/* En-tête + Emblème SVG animé */}
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-5 border-b border-ucaep-gold/25 pb-6">
            <div className="flex items-start gap-4 sm:gap-5">
              {/* Emblème laurier & étoile animé en SVG */}
              <motion.div
                initial={shouldReduce ? false : { scale: 0.75, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={EDITORIAL_SPRING}
                className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-[2px] border border-ucaep-gold/55 bg-[#241D16]"
              >
                <svg
                  viewBox="0 0 64 64"
                  className="h-12 w-12"
                  fill="none"
                  aria-hidden="true"
                >
                  <motion.circle
                    cx="32"
                    cy="32"
                    r="24"
                    stroke="#D19A3A"
                    strokeWidth="1.4"
                    strokeDasharray="3 3"
                    initial={shouldReduce ? undefined : { pathLength: 0, opacity: 0.3 }}
                    animate={{ pathLength: 1, opacity: 0.85 }}
                    transition={{ duration: 0.9, delay: 0.1, ease: EDITORIAL_EASE }}
                  />
                  <motion.path
                    d="M20 42 C15 35, 16 24, 24 18 M44 42 C49 35, 48 24, 40 18"
                    stroke="#F7E6C8"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    initial={shouldReduce ? undefined : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.85, delay: 0.25, ease: EDITORIAL_EASE }}
                  />
                  <motion.path
                    d="M32 16 L35.5 25.5 L45 26.5 L37.8 32.8 L39.8 42.5 L32 37.2 L24.2 42.5 L26.2 32.8 L19 26.5 L28.5 25.5 Z"
                    stroke="#D19A3A"
                    fill="rgba(209,154,58,0.22)"
                    strokeWidth="1.6"
                    strokeLinejoin="round"
                    initial={shouldReduce ? undefined : { pathLength: 0, scale: 0.8 }}
                    animate={{ pathLength: 1, scale: 1 }}
                    transition={{ duration: 0.85, delay: 0.35, ease: EDITORIAL_EASE }}
                  />
                </svg>
              </motion.div>

              <div className="space-y-1.5">
                <motion.p
                  initial={shouldReduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.35, delay: 0.12, ease: EDITORIAL_EASE }}
                  className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-ucaep-gold"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Décision officielle du jury · Passage confirmé</span>
                </motion.p>

                <div className="overflow-hidden">
                  <motion.h3
                    initial={shouldReduce ? false : { y: '100%', opacity: 0 }}
                    animate={{ y: '0%', opacity: 1 }}
                    transition={{ duration: 0.55, delay: 0.2, ease: EDITORIAL_EASE }}
                    className="font-serif text-2xl sm:text-3xl font-semibold text-[#FBF9F5] leading-tight text-balance"
                  >
                    Félicitations, {firstName} — Admission en Phase {phaseNumber} ({phaseTitle})
                  </motion.h3>
                </div>

                <motion.p
                  initial={shouldReduce ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.45, delay: 0.34, ease: EDITORIAL_EASE }}
                  className="text-xs sm:text-sm text-[#F7E6C8]/85 leading-relaxed"
                >
                  {phaseSubtitle}
                  {decidedDateLabel ? (
                    <span className="text-[#F7E6C8]/65 tabular-nums">
                      {' · Décision enregistrée le '}
                      {decidedDateLabel}
                    </span>
                  ) : null}
                </motion.p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setReplaySeed((s) => s + 1)}
              className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-[2px] border border-ucaep-gold/35 bg-[#241D16] text-[#F7E6C8] hover:border-ucaep-gold transition-colors shrink-0"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Revoir l&apos;animation</span>
            </button>
          </div>

          {/* Frise de progression des 3 phases */}
          <motion.div
            initial={shouldReduce ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.42, delay: 0.38, ease: EDITORIAL_EASE }}
            className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums"
          >
            {(['phase-1', 'phase-2', 'phase-3'] as const).map((pid, idx) => {
              const stepNum = idx + 1;
              const info = PHASE_FALLBACK_LABELS[pid];
              const isCurrentTarget = pid === progression.currentPhaseId;
              const isPassed = stepNum < reachedOrder;
              return (
                <div
                  key={pid}
                  className={`p-3 rounded-[2px] border transition-colors ${
                    isCurrentTarget
                      ? 'border-ucaep-gold bg-[#261E15]'
                      : isPassed
                        ? 'border-emerald-500/40 bg-[#1B261E]'
                        : 'border-white/12 bg-white/[0.03] opacity-65'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-[0.16em]">
                    <span className="font-mono text-ucaep-gold">
                      Phase {info.number}
                    </span>
                    <span
                      className={
                        isCurrentTarget
                          ? 'text-ucaep-gold'
                          : isPassed
                            ? 'text-emerald-300'
                            : 'text-[#F7E6C8]/55'
                      }
                    >
                      {isCurrentTarget
                        ? 'Qualifié(e)'
                        : isPassed
                          ? 'Validée'
                          : 'Étape suivante'}
                    </span>
                  </div>
                  <p className="mt-1 font-serif text-base font-semibold text-[#FBF9F5]">
                    {info.title}
                  </p>
                </div>
              );
            })}
          </motion.div>

          {/* Note obtenue + Recommandations & consignes de l'administrateur */}
          {(hasScore || hasRecommendation) && (
            <motion.div
              initial={shouldReduce ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.46, ease: EDITORIAL_EASE }}
              className="grid grid-cols-1 md:grid-cols-12 gap-4"
            >
              {hasScore && (
                <div className="md:col-span-4 p-4 rounded-[2px] border border-ucaep-gold/45 bg-[#231B14] space-y-1.5">
                  <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-gold">
                    <Award className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Note obtenue</span>
                  </div>
                  <p className="font-serif text-3xl font-semibold text-[#FBF9F5] tabular-nums">
                    {progression.score}
                  </p>
                  <p className="text-[11px] text-[#F7E6C8]/70">
                    Évaluation officielle · Réf. {referenceCode}
                  </p>
                </div>
              )}

              {hasRecommendation && (
                <div
                  className={`${
                    hasScore ? 'md:col-span-8' : 'md:col-span-12'
                  } p-4 rounded-[2px] border border-white/15 bg-[#1F1A17] space-y-2`}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-gold">
                    Recommandations &amp; consignes de l&apos;administrateur
                  </p>
                  <p className="text-sm text-[#FBF9F5]/92 leading-relaxed whitespace-pre-line">
                    {progression.recommendation}
                  </p>
                </div>
              )}
            </motion.div>
          )}

          {/* Message d'orientation concret selon la phase atteinte */}
          <motion.div
            initial={shouldReduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.54, ease: EDITORIAL_EASE }}
            className="pt-2 border-t border-white/12 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#F7E6C8]/85"
          >
            <p className="leading-relaxed">
              {progression.currentPhaseId === 'phase-3'
                ? "Votre qualification pour la Grande Finale en présentiel à l'ENSET de Lokossa est confirmée. Présentez-vous aux ateliers des Jours 12 et 13 : aucun dépôt en ligne n'est demandé pour cette phase."
                : progression.currentPhaseId === 'phase-2'
                  ? 'Votre espace de dépôt est ouvert pour la Phase 02 (La Connaissance) ci-dessous dès l’ouverture des soumissions.'
                  : 'Votre admission est confirmée. Poursuivez le suivi de vos productions ci-dessous.'}
            </p>
            <Link
              to="/parcours"
              className="inline-flex items-center gap-1.5 font-semibold text-ucaep-gold hover:text-white shrink-0 underline"
            >
              <span>Consulter le programme de la phase</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </motion.div>
        </div>
      </motion.section>
    );
  }

  // 2) CANDIDAT NON ADMIS (ÉLIMINÉ) : Animation sobre & verrouillage complet du dépôt
  if (progression.decision === 'eliminated') {
    return (
      <motion.section
        key={`eliminated-${replaySeed}-${progression.currentPhaseId}`}
        aria-label="Notification de non-admission et clôture de l'espace de dépôt"
        initial={shouldReduce ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: EDITORIAL_EASE }}
        className="relative overflow-hidden rounded-[2px] border border-ucaep-brown/28 bg-[#FBF8F2] text-ucaep-ink"
      >
        {/* Bandeau supérieur sombre et digne avec animation du sceau clôturé */}
        <div className="relative bg-[#221D1A] text-[#FBF9F5] p-6 sm:p-8 border-b border-ucaep-brown/25 overflow-hidden">
          {!shouldReduce && (
            <motion.div
              aria-hidden="true"
              initial={{ opacity: 0.45, scaleX: 0 }}
              animate={{ opacity: 1, scaleX: 1 }}
              transition={{ duration: 0.7, delay: 0.15, ease: EDITORIAL_EASE }}
              className="absolute bottom-0 inset-x-0 h-[2px] origin-left bg-gradient-to-r from-ucaep-brown via-[#A58565] to-transparent"
            />
          )}

          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-5">
            <div className="flex items-start gap-4 sm:gap-5">
              {/* Sceau SVG de clôture */}
              <motion.div
                initial={shouldReduce ? false : { opacity: 0, scale: 0.88 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.45, ease: EDITORIAL_EASE }}
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[2px] border border-white/20 bg-[#2C2521]"
              >
                <svg
                  viewBox="0 0 64 64"
                  className="h-11 w-11"
                  fill="none"
                  aria-hidden="true"
                >
                  <motion.circle
                    cx="32"
                    cy="32"
                    r="22"
                    stroke="#C8B49B"
                    strokeWidth="1.5"
                    initial={shouldReduce ? undefined : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.85, delay: 0.1, ease: EDITORIAL_EASE }}
                  />
                  <motion.path
                    d="M22 40 C28 34, 34 26, 42 20"
                    stroke="#E5D5BE"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    initial={shouldReduce ? undefined : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.65, delay: 0.3, ease: EDITORIAL_EASE }}
                  />
                  <motion.path
                    d="M19 46 H45"
                    stroke="#D19A3A"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    initial={shouldReduce ? undefined : { pathLength: 0 }}
                    animate={{ pathLength: 1 }}
                    transition={{ duration: 0.55, delay: 0.45, ease: EDITORIAL_EASE }}
                  />
                </svg>
              </motion.div>

              <div className="space-y-1.5">
                <motion.p
                  initial={shouldReduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.35, delay: 0.12, ease: EDITORIAL_EASE }}
                  className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#D8B989]"
                >
                  <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Délibération du jury · Accès dépôt clôturé</span>
                </motion.p>

                <div className="overflow-hidden">
                  <motion.h3
                    initial={shouldReduce ? false : { y: '100%', opacity: 0 }}
                    animate={{ y: '0%', opacity: 1 }}
                    transition={{ duration: 0.52, delay: 0.22, ease: EDITORIAL_EASE }}
                    className="font-serif text-2xl sm:text-3xl font-semibold text-[#FBF9F5] leading-tight text-balance"
                  >
                    {firstName}, votre parcours s&apos;arrête à l&apos;issue de la Phase{' '}
                    {phaseNumber}
                  </motion.h3>
                </div>

                <motion.p
                  initial={shouldReduce ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.4, delay: 0.36, ease: EDITORIAL_EASE }}
                  className="text-xs sm:text-sm text-[#E8DFD3]/82 leading-relaxed max-w-2xl"
                >
                  Après examen de votre dossier (<span className="font-mono">{referenceCode}</span>) pour la Phase {phaseNumber} — {phaseTitle}, le jury ne vous a pas retenu(e) pour la phase suivante.
                  {decidedDateLabel ? (
                    <span className="text-[#E8DFD3]/65 tabular-nums">
                      {' · Décision enregistrée le '}
                      {decidedDateLabel}.
                    </span>
                  ) : null}
                </motion.p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setReplaySeed((s) => s + 1)}
              className="self-start inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold rounded-[2px] border border-white/20 bg-[#2C2521] text-[#F7E6C8] hover:border-[#D8B989] transition-colors shrink-0"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Revoir l&apos;animation</span>
            </button>
          </div>
        </div>

        {/* Corps : Note, Recommandations & Navigation Visiteur */}
        <motion.div
          initial={shouldReduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.34, ease: EDITORIAL_EASE }}
          className="p-6 sm:p-8 space-y-6"
        >
          {/* Statut d'accès visiteur */}
          <div className="p-4 bg-white border border-ucaep-brown/18 rounded-[2px] flex items-start gap-3">
            <Lock
              className="w-4 h-4 text-ucaep-brown shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1 text-xs sm:text-sm text-ucaep-ink/85 leading-relaxed">
              <p className="font-semibold text-ucaep-brown">
                Espace de dépôt désactivé — Accès visiteur maintenu
              </p>
              <p>
                Vous ne pouvez plus déposer ni modifier de textes ou de vidéos sur le site. Vous conservez toutefois l&apos;accès libre à toutes les pages publiques du concours (parcours, annonces, actualités et contact).
              </p>
            </div>
          </div>

          {/* Note et recommandations */}
          {(hasScore || hasRecommendation) && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              {hasScore && (
                <div className="md:col-span-4 p-4 bg-white border border-ucaep-brown/20 rounded-[2px] space-y-1.5">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-brown/75">
                    Note attribuée
                  </p>
                  <p className="font-serif text-3xl font-semibold text-ucaep-brown tabular-nums">
                    {progression.score}
                  </p>
                  <p className="text-[11px] text-ucaep-ink/65">
                    Phase {phaseNumber} · {phaseTitle}
                  </p>
                </div>
              )}

              {hasRecommendation && (
                <div
                  className={`${
                    hasScore ? 'md:col-span-8' : 'md:col-span-12'
                  } p-4 bg-white border border-ucaep-brown/20 rounded-[2px] space-y-2`}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-ucaep-brown">
                    Recommandations &amp; retours de l&apos;administrateur
                  </p>
                  <p className="text-sm text-ucaep-ink/90 leading-relaxed whitespace-pre-line">
                    {progression.recommendation}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Liens publics accessibles en tant que visiteur */}
          <div className="pt-4 border-t border-ucaep-brown/15 space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-brown/75">
              Continuer la visite du site
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                to="/"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors"
              >
                <Home className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Accueil</span>
              </Link>
              <Link
                to="/parcours"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors"
              >
                <Compass className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Parcours</span>
              </Link>
              <Link
                to="/annonces"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Annonces</span>
              </Link>
              <Link
                to="/actualites"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors"
              >
                <Newspaper className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Actualités</span>
              </Link>
              <Link
                to="/contact"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors"
              >
                <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Contacter le comité</span>
              </Link>
            </div>
          </div>
        </motion.div>
      </motion.section>
    );
  }

  // 3) CANDIDAT EN LICE AVEC NOTE OU RECOMMANDATION : Encart de suivi sobre
  if (!hasScore && !hasRecommendation) {
    return null;
  }

  return (
    <motion.section
      aria-label="Note et recommandations de l'administrateur"
      initial={shouldReduce ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: EDITORIAL_EASE }}
      className="p-5 sm:p-6 bg-white border border-ucaep-gold/50 rounded-[2px] space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ucaep-brown/12 pb-3">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.2em] text-ucaep-green">
          <Feather className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            Suivi du jury · Phase {phaseNumber} ({phaseTitle})
          </span>
        </div>
        <span className="px-2.5 py-1 text-[11px] font-semibold rounded-[2px] border border-ucaep-brown/20 bg-ucaep-paper text-ucaep-brown">
          En cours d&apos;évaluation
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
        {hasScore && (
          <div className="md:col-span-4 p-4 bg-ucaep-paper border border-ucaep-brown/15 rounded-[2px] space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ucaep-brown/75">
              Note provisoire / actuelle
            </p>
            <p className="font-serif text-2xl font-semibold text-ucaep-brown tabular-nums">
              {progression.score}
            </p>
          </div>
        )}

        {hasRecommendation && (
          <div
            className={`${
              hasScore ? 'md:col-span-8' : 'md:col-span-12'
            } p-4 bg-[#FBF8F1] border border-ucaep-brown/15 rounded-[2px] space-y-1.5`}
          >
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ucaep-brown">
              Recommandations &amp; consignes de l&apos;administrateur
            </p>
            <p className="text-sm text-ucaep-ink/90 leading-relaxed whitespace-pre-line">
              {progression.recommendation}
            </p>
          </div>
        )}
      </div>
    </motion.section>
  );
}
