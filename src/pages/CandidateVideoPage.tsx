import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Video } from 'lucide-react';
import { CandidateVideoShowcaseCard } from '../components/CandidateVideoShowcaseCard';
import { usePageSeo } from '../lib/format';
import { fetchPublicVideoApi } from '../lib/visitor-id';
import type { PublicCandidateVideoItem } from '../types/competition';

export function CandidateVideoPage() {
  const { code = '' } = useParams();
  const [item, setItem] = useState<PublicCandidateVideoItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  usePageSeo(
    item
      ? `${item.candidateName} — Vidéos UCAEP 2026`
      : 'Prestation vidéo — Concours UCAEP 2026',
    item
      ? `Regardez les deux vidéos de ${item.candidateName} et soutenez sa prestation avec un cœur sur le concours UCAEP.`
      : 'Découvrez la prestation vidéo du candidat sur le concours Et si on lisait à haute voix ? 2026.',
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    fetchPublicVideoApi<{ item: PublicCandidateVideoItem }>(
      `/api/public/videos/${encodeURIComponent(code)}`,
    )
      .then((res) => {
        if (!active) return;
        setItem(res.item);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Prestation vidéo introuvable ou retirée.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [code]);

  return (
    <div className="bg-ucaep-paper min-h-[80vh] py-10 sm:py-14">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            to="/videos"
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-ucaep-brown hover:text-ucaep-gold transition-colors"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Voir tous les candidats</span>
          </Link>

          <Link
            to="/"
            className="text-xs font-medium text-ucaep-ink/70 hover:text-ucaep-brown underline"
          >
            Retour à l&apos;accueil
          </Link>
        </div>

        {loading ? (
          <div className="h-80 bg-white border border-ucaep-brown/15 rounded-[2px] animate-pulse" />
        ) : error || !item ? (
          <div className="p-10 bg-white border border-ucaep-brown/15 rounded-[2px] text-center space-y-4">
            <Video className="w-8 h-8 mx-auto text-ucaep-brown/50" aria-hidden="true" />
            <h1 className="font-serif text-3xl font-semibold text-ucaep-brown">
              Prestation vidéo indisponible
            </h1>
            <p className="text-sm text-ucaep-ink/75 max-w-md mx-auto">
              {error ||
                'Aucune prestation publiée ne correspond à ce lien pour le moment.'}
            </p>
            <div className="pt-2">
              <Link
                to="/videos"
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold uppercase tracking-wider rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16]"
              >
                <span>Découvrir les vidéos publiées</span>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <CandidateVideoShowcaseCard
              item={item}
              showSpotlightLink={false}
              defaultCommentsOpen
              onItemUpdate={setItem}
            />
          </div>
        )}
      </div>
    </div>
  );
}
