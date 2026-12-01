import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw, Search, Video } from 'lucide-react';
import { CandidateVideoShowcaseCard } from '../components/CandidateVideoShowcaseCard';
import { usePageSeo } from '../lib/format';
import { fetchPublicVideoApi } from '../lib/visitor-id';
import type { PublicCandidateVideoItem } from '../types/competition';

export function VideosPage() {
  usePageSeo(
    'Vidéos des candidats — Et si on lisait à haute voix ? 2026',
    'Regardez les deux prestations vidéo de chaque candidat du concours UCAEP et encouragez-les avec un cœur et vos réactions.',
  );

  const [items, setItems] = useState<PublicCandidateVideoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<'recent' | 'hearts' | 'reactions'>('recent');

  async function loadVideos(q = searchQuery, sort = sortMode) {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      params.set('sort', sort);
      const res = await fetchPublicVideoApi<{
        items: PublicCandidateVideoItem[];
        totalPublished: number;
      }>(`/api/public/videos?${params.toString()}`);
      setItems(res.items || []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Impossible de charger la galerie vidéo pour le moment.',
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadVideos(searchQuery, sortMode);
  }, [sortMode]);

  return (
    <div className="bg-ucaep-paper min-h-[80vh]">
      <section className="border-b border-ucaep-brown/12 py-12 sm:py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-ucaep-green">
                Galerie publique · UCAEP 2026
              </p>
              <h1 className="font-serif text-4xl sm:text-5xl font-semibold text-ucaep-brown tracking-tight leading-[1.08]">
                Vidéos des candidats
              </h1>
              <p className="text-sm sm:text-base text-ucaep-ink/80 leading-relaxed">
                Regardez les deux vidéos de chaque candidat, encouragez votre favori avec un cœur (un seul par personne) et partagez son lien court.
              </p>
            </div>

            <Link
              to="/depot"
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold uppercase tracking-wider rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] transition-colors whitespace-nowrap shrink-0 self-start lg:self-auto"
            >
              <span>Espace candidat</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadVideos(searchQuery, sortMode);
              }}
              className="flex flex-1 max-w-md gap-2"
            >
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ucaep-brown/50" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher un nom, filière ou code..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-ucaep-brown/25 rounded-[2px] focus:border-ucaep-gold focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold rounded-[2px] bg-ucaep-brown text-ucaep-paper hover:bg-[#3a1f16] whitespace-nowrap shrink-0"
              >
                Filtrer
              </button>
            </form>

            <div className="flex items-center gap-2">
              <select
                aria-label="Trier les vidéos"
                value={sortMode}
                onChange={(e) =>
                  setSortMode(e.target.value as 'recent' | 'hearts' | 'reactions')
                }
                className="px-3 py-2 text-xs font-semibold bg-white border border-ucaep-brown/25 rounded-[2px] text-ucaep-brown focus:border-ucaep-gold focus:outline-none"
              >
                <option value="recent">Plus récents</option>
                <option value="hearts">Plus de cœurs</option>
                <option value="reactions">Plus de réactions</option>
              </select>

              <button
                type="button"
                onClick={() => void loadVideos(searchQuery, sortMode)}
                disabled={loading}
                aria-label="Actualiser la galerie"
                className="p-2 border border-ucaep-brown/25 bg-white text-ucaep-brown rounded-[2px] hover:border-ucaep-gold disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
        {error ? (
          <div className="p-6 bg-red-50 border border-red-300 rounded-[2px] text-sm text-red-900">
            {error}
          </div>
        ) : loading ? (
          <div className="grid grid-cols-1 gap-6">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="h-64 bg-white border border-ucaep-brown/12 rounded-[2px] animate-pulse"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-10 bg-white border border-ucaep-brown/15 rounded-[2px] text-center space-y-2.5">
            <Video className="w-7 h-7 mx-auto text-ucaep-brown/45" aria-hidden="true" />
            <h2 className="font-serif text-xl font-semibold text-ucaep-brown">
              Aucune vidéo publiée pour le moment
            </h2>
          </div>
        ) : (
          <div className="space-y-8">
            {items.map((item) => (
              <CandidateVideoShowcaseCard
                key={item.registrationId}
                item={item}
                showSpotlightLink
                onItemUpdate={(updated) =>
                  setItems((prev) =>
                    prev.map((x) =>
                      x.registrationId === updated.registrationId ? updated : x,
                    ),
                  )
                }
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
