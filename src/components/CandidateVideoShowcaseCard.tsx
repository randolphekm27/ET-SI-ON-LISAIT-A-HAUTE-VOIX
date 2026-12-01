import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  Copy,
  Flame,
  Heart,
  MessageSquare,
  Mic,
  Send,
  Share2,
  Sparkles,
  Star,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { formatFrenchDate } from '../lib/format';
import { EDITORIAL_EASE, TACTILE_SPRING } from '../lib/motion';
import { formatFileSize } from '../lib/submissions-config';
import { fetchPublicVideoApi } from '../lib/visitor-id';
import type {
  PublicCandidateVideoItem,
  PublicEncouragementComment,
  PublicReactionKind,
} from '../types/competition';

const REACTION_META: Array<{
  kind: PublicReactionKind;
  label: string;
  Icon: typeof Sparkles;
}> = [
  { kind: 'bravo', label: 'Bravo', Icon: Sparkles },
  { kind: 'eloquent', label: 'Éloquent', Icon: Mic },
  { kind: 'inspirant', label: 'Inspirant', Icon: Flame },
  { kind: 'coup_de_coeur', label: 'Coup de cœur', Icon: Star },
];

interface CandidateVideoShowcaseCardProps {
  item: PublicCandidateVideoItem;
  onItemUpdate: (updated: PublicCandidateVideoItem) => void;
  showSpotlightLink?: boolean;
  defaultCommentsOpen?: boolean;
}

export function CandidateVideoShowcaseCard({
  item,
  onItemUpdate,
  showSpotlightLink = true,
  defaultCommentsOpen = false,
}: CandidateVideoShowcaseCardProps) {
  const [heartLoading, setHeartLoading] = useState(false);
  const [reactLoading, setReactLoading] = useState<PublicReactionKind | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(defaultCommentsOpen);
  const [authorName, setAuthorName] = useState('');
  const [commentText, setCommentText] = useState('');
  const [commentLoading, setCommentLoading] = useState(false);
  const [commentError, setCommentError] = useState('');

  const shortUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${item.shortPath}`
      : item.shortPath;

  const videos = [item.video1, item.video2].filter(
    (v): v is NonNullable<typeof v> => Boolean(v),
  );

  async function handleSendHeart() {
    if (item.viewerHasHearted || heartLoading) return;
    setHeartLoading(true);
    setFeedbackMsg('');
    try {
      const res = await fetchPublicVideoApi<{
        heartsCount: number;
        viewerHasHearted: boolean;
      }>(`/api/public/videos/${encodeURIComponent(item.registrationId)}/heart`, {
        method: 'POST',
      });
      onItemUpdate({
        ...item,
        heartsCount: res.heartsCount,
        viewerHasHearted: res.viewerHasHearted,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Votre cœur a déjà été enregistré.';
      setFeedbackMsg(msg);
      if (/déjà/i.test(msg)) {
        onItemUpdate({ ...item, viewerHasHearted: true });
      }
    } finally {
      setHeartLoading(false);
    }
  }

  async function handleSendReaction(kind: PublicReactionKind) {
    if (item.viewerReactions.includes(kind) || reactLoading) return;
    setReactLoading(kind);
    setFeedbackMsg('');
    try {
      const res = await fetchPublicVideoApi<{
        reactions: Record<PublicReactionKind, number>;
        viewerReactions: PublicReactionKind[];
      }>(`/api/public/videos/${encodeURIComponent(item.registrationId)}/react`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reaction: kind }),
      });
      onItemUpdate({
        ...item,
        reactions: res.reactions,
        viewerReactions: res.viewerReactions,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Réaction déjà enregistrée.';
      setFeedbackMsg(msg);
      if (/déjà/i.test(msg) && !item.viewerReactions.includes(kind)) {
        onItemUpdate({
          ...item,
          viewerReactions: [...item.viewerReactions, kind],
        });
      }
    } finally {
      setReactLoading(null);
    }
  }

  function handleCopyShortUrl() {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shortUrl).catch(() => {});
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    }
  }

  function handleNativeShare() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      navigator
        .share({
          title: `${item.candidateName} — Concours UCAEP`,
          text: `Découvrez les prestations vidéo de ${item.candidateName} et envoyez-lui un cœur !`,
          url: shortUrl,
        })
        .catch(() => {});
    } else {
      handleCopyShortUrl();
    }
  }

  async function handleSubmitComment(e: FormEvent) {
    e.preventDefault();
    setCommentError('');
    if (authorName.trim().length < 2) {
      setCommentError('Indiquez votre prénom ou pseudo (min. 2 caractères).');
      return;
    }
    if (commentText.trim().length < 3) {
      setCommentError('Écrivez un message d’encouragement (min. 3 caractères).');
      return;
    }

    setCommentLoading(true);
    try {
      const res = await fetchPublicVideoApi<{
        comments: PublicEncouragementComment[];
      }>(`/api/public/videos/${encodeURIComponent(item.registrationId)}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorName: authorName.trim(),
          message: commentText.trim(),
        }),
      });
      onItemUpdate({
        ...item,
        comments: res.comments,
      });
      setCommentText('');
    } catch (err) {
      setCommentError(
        err instanceof Error ? err.message : 'Impossible d’envoyer ce message.',
      );
    } finally {
      setCommentLoading(false);
    }
  }

  return (
    <article className="bg-white border border-ucaep-brown/16 rounded-[2px] overflow-hidden">
      {/* En-tête candidat : Nom, filière & lien court */}
      <div className="p-5 sm:p-6 bg-ucaep-paper/65 border-b border-ucaep-brown/12 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-ucaep-green">
            <span>
              Phase {item.phaseNumber} · {item.phaseTitle}
            </span>
            <span className="text-ucaep-brown/40">·</span>
            <span className="font-mono text-ucaep-brown/75 normal-case tracking-normal tabular-nums">
              {item.shortPath}
            </span>
          </div>
          <h3 className="font-serif text-2xl sm:text-3xl font-semibold text-ucaep-brown leading-tight">
            {item.candidateName}
          </h3>
          <p className="text-xs sm:text-sm text-ucaep-ink/75">
            {item.department} · {item.studyLevel}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopyShortUrl}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors whitespace-nowrap shrink-0"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-ucaep-green" aria-hidden="true" />
            ) : (
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{copiedLink ? 'Lien copié' : 'Copier le lien'}</span>
          </button>

          <button
            type="button"
            onClick={handleNativeShare}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[2px] border border-ucaep-brown/25 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors whitespace-nowrap shrink-0"
          >
            <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Partager</span>
          </button>

          {showSpotlightLink && (
            <Link
              to={item.shortPath}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors whitespace-nowrap shrink-0"
            >
              <span>Ouvrir</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>

      {/* Lecteurs vidéo (Vidéo 1 et Vidéo 2 côte à côte) */}
      <div
        className={`p-5 sm:p-6 grid grid-cols-1 ${
          videos.length > 1 ? 'md:grid-cols-2' : ''
        } gap-5`}
      >
        {videos.map((video) => (
          <div
            key={video.slot}
            className="space-y-2.5 p-3.5 bg-ucaep-paper/45 border border-ucaep-brown/12 rounded-[2px]"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-ucaep-brown">
                {video.title}
              </span>
              <span className="text-[11px] text-ucaep-ink/60 tabular-nums">
                {formatFileSize(video.sizeBytes)}
              </span>
            </div>
            <video
              controls
              playsInline
              preload="metadata"
              src={video.streamUrl}
              className="w-full aspect-video bg-[#120D0A] rounded-[2px]"
            />
          </div>
        ))}
      </div>

      {/* Zone d'encouragement : 1 cœur max par personne + réactions + messages */}
      <div className="px-5 sm:px-6 pb-5 sm:pb-6 pt-1 space-y-4 border-t border-ucaep-brown/10">
        <div className="pt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <motion.button
              type="button"
              whileTap={!item.viewerHasHearted ? { scale: 0.94 } : undefined}
              transition={TACTILE_SPRING}
              disabled={item.viewerHasHearted || heartLoading}
              onClick={handleSendHeart}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-[2px] border transition-colors tabular-nums whitespace-nowrap shrink-0 ${
                item.viewerHasHearted
                  ? 'bg-red-50 text-red-900 border-red-300 cursor-default'
                  : 'bg-ucaep-gold text-ucaep-ink border-ucaep-gold hover:bg-[#c38c2d]'
              }`}
            >
              <Heart
                className={`w-4 h-4 ${
                  item.viewerHasHearted ? 'fill-red-600 text-red-600' : 'text-ucaep-ink'
                }`}
                aria-hidden="true"
              />
              <span>
                {item.viewerHasHearted ? 'Cœur envoyé' : 'Envoyer un cœur'}
              </span>
              <span className="px-1.5 py-0.5 text-xs font-mono font-bold bg-white/75 text-ucaep-ink rounded-[2px]">
                {item.heartsCount}
              </span>
            </motion.button>

            {REACTION_META.map(({ kind, label, Icon }) => {
              const active = item.viewerReactions.includes(kind);
              const count = item.reactions[kind] || 0;
              return (
                <button
                  key={kind}
                  type="button"
                  disabled={active || reactLoading !== null}
                  onClick={() => handleSendReaction(kind)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[2px] border transition-colors tabular-nums whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-ucaep-brown text-ucaep-paper border-ucaep-brown cursor-default'
                      : 'bg-ucaep-paper/60 text-ucaep-brown border-ucaep-brown/20 hover:border-ucaep-gold'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{label}</span>
                  <span className="font-mono text-[11px] opacity-85">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setCommentsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-[2px] border border-ucaep-brown/20 bg-white text-ucaep-brown hover:border-ucaep-gold transition-colors tabular-nums whitespace-nowrap shrink-0"
          >
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Encouragements ({item.comments.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ucaep-ink/65">
          <span>
            Un seul cœur autorisé par personne · Chaque encouragement soutient le candidat.
          </span>
          {feedbackMsg && (
            <span className="font-semibold text-ucaep-brown">{feedbackMsg}</span>
          )}
        </div>

        <AnimatePresence initial={false}>
          {commentsOpen && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.2, ease: EDITORIAL_EASE }}
              className="pt-3 border-t border-ucaep-brown/12 space-y-4"
            >
              <form
                onSubmit={handleSubmitComment}
                className="p-4 bg-ucaep-paper/55 border border-ucaep-brown/15 rounded-[2px] space-y-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      maxLength={50}
                      value={authorName}
                      onChange={(e) => setAuthorName(e.target.value)}
                      placeholder="Votre prénom ou pseudo"
                      aria-label="Votre prénom ou pseudo"
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-[2px] focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-6">
                    <input
                      type="text"
                      maxLength={240}
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      placeholder="Un mot d’encouragement pour ce candidat..."
                      aria-label="Message d’encouragement"
                      className="w-full px-3 py-2 text-xs bg-white border border-ucaep-brown/25 rounded-[2px] focus:border-ucaep-gold focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={commentLoading}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{commentLoading ? '...' : 'Envoyer'}</span>
                    </button>
                  </div>
                </div>
                {commentError && (
                  <p className="text-xs text-red-800">{commentError}</p>
                )}
              </form>

              {item.comments.length === 0 ? (
                <p className="text-xs text-ucaep-ink/65 italic">
                  Soyez la première personne à encourager {item.candidateName}.
                </p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                  {item.comments.map((c) => (
                    <div
                      key={c.id}
                      className="p-3 bg-ucaep-paper/35 border border-ucaep-brown/12 rounded-[2px] space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-ucaep-brown">
                          {c.authorName}
                        </span>
                        <span className="text-ucaep-ink/55 tabular-nums">
                          {formatFrenchDate(c.createdAt)}
                        </span>
                      </div>
                      <p className="text-xs text-ucaep-ink/88 leading-relaxed break-words">
                        {c.message}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </article>
  );
}
