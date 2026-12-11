import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, Images, X } from 'lucide-react';
import { Spinner } from '../components/ui';
import { listMissionPhotos, missionPhotoUrl, PhotoError, type MissionPhoto } from './photosApi';

/** Botón + galería a pantalla completa con las fotos de una misión, sin salir de la app. */
export default function PhotosButton({
  order,
  title,
  className,
  showDriveLink = false,
}: {
  order: number;
  title: string;
  className?: string;
  /** Solo el personal abre la carpeta en Drive (los clientes no tienen acceso a ella). */
  showDriveLink?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        <Images className="h-4 w-4" /> Ver fotos
      </button>
      {/* En un portal: así la galería ocupa toda la pantalla aunque el botón esté dentro de un
          contenedor con filtro/desenfoque (que haría que "fixed" se midiera contra ese contenedor). */}
      {open &&
        createPortal(<Gallery order={order} title={title} showDriveLink={showDriveLink} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; photos: MissionPhoto[]; folderUrl: string | null }
  | { kind: 'error'; error: PhotoError };

function Gallery({ order, title, showDriveLink, onClose }: { order: number; title: string; showDriveLink: boolean; onClose: () => void }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [index, setIndex] = useState<number | null>(null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const { photos, folderUrl } = await listMissionPhotos(order);
      setState({ kind: 'ready', photos, folderUrl });
    } catch (err) {
      setState({ kind: 'error', error: err instanceof PhotoError ? err : new PhotoError('error', 'No se pudieron cargar las fotos.') });
    }
  }, [order]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (index === null ? onClose : () => setIndex(null))();
      if (state.kind === 'ready' && index !== null) {
        if (e.key === 'ArrowRight') setIndex((i) => (i === null ? i : (i + 1) % state.photos.length));
        if (e.key === 'ArrowLeft') setIndex((i) => (i === null ? i : (i - 1 + state.photos.length) % state.photos.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, state, onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-[#020C1B] text-white">
      <header className="flex items-center gap-3 border-b border-white/10 px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button type="button" onClick={onClose} aria-label="Cerrar galería" className="rounded p-1 hover:bg-white/10">
          <X className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">Fotos · {title}</h2>
          {state.kind === 'ready' && <p className="text-xs text-gray-400">{state.photos.length} foto{state.photos.length === 1 ? '' : 's'}</p>}
        </div>
        {showDriveLink && state.kind === 'ready' && state.folderUrl && (
          <a href={state.folderUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-gray-400 hover:text-white">
            <ExternalLink className="h-3.5 w-3.5" /> Drive
          </a>
        )}
      </header>

      <div className="flex-1 overflow-y-auto p-3">
        {state.kind === 'loading' && (
          <Centered>
            <Spinner />
            <p className="mt-3 text-sm text-gray-400">Cargando fotos…</p>
          </Centered>
        )}

        {state.kind === 'error' && <ErrorView error={state.error} onRetry={() => void load()} />}

        {state.kind === 'ready' && state.photos.length === 0 && (
          <Centered>
            <Images className="mx-auto h-10 w-10 text-gray-500" />
            <p className="mt-3 text-sm text-gray-400">
              {state.folderUrl ? 'La carpeta de esta misión todavía no tiene fotos.' : 'Esta misión todavía no tiene fotos.'}
            </p>
          </Centered>
        )}

        {state.kind === 'ready' && state.photos.length > 0 && (
          <div className="mx-auto grid max-w-5xl grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-5">
            {state.photos.map((p, i) => (
              <button key={p.id} type="button" onClick={() => setIndex(i)} className="aspect-square overflow-hidden rounded bg-white/5">
                <Thumb order={order} photo={p} />
              </button>
            ))}
          </div>
        )}
      </div>

      {state.kind === 'ready' && index !== null && (
        <Lightbox order={order} photos={state.photos} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />
      )}
    </div>
  );
}

/** Miniatura que se descarga cuando entra en pantalla. */
function Thumb({ order, photo }: { order: number; photo: MissionPhoto }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let url: string | null = null;
    let alive = true;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        missionPhotoUrl(order, photo.id, 400)
          .then((u) => {
            url = u;
            if (alive) setSrc(u);
            else URL.revokeObjectURL(u);
          })
          .catch(() => alive && setFailed(true));
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [order, photo.id]);

  return (
    <span ref={ref} className="flex h-full w-full items-center justify-center">
      {src ? (
        <img src={src} alt={photo.name} className="h-full w-full object-cover" />
      ) : failed ? (
        <span className="px-1 text-[10px] text-gray-500">{photo.name}</span>
      ) : (
        <Spinner className="h-4 w-4" />
      )}
    </span>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center text-center">{children}</div>;
}

const HELP: Partial<Record<PhotoError['code'], string>> = {
  'no-access': 'Debe compartirse como Editor con ss-fotos@taller-ss.iam.gserviceaccount.com.',
  'no-write': 'Debe compartirse como Editor con ss-fotos@taller-ss.iam.gserviceaccount.com.',
  'not-configured': 'Falta terminar la configuración de las fotos en el servidor.',
  'api-disabled': 'Falta activar la API de Google Drive en el proyecto.',
  network: 'Revisa tu conexión a internet.',
};

function ErrorView({ error, onRetry }: { error: PhotoError; onRetry: () => void }) {
  return (
    <Centered>
      <p className="font-medium">No se pudieron mostrar las fotos</p>
      <p className="mt-1 max-w-xs text-sm text-gray-300">{error.message}</p>
      {HELP[error.code] && <p className="mt-1 max-w-xs text-xs text-gray-400">{HELP[error.code]}</p>}
      <button type="button" onClick={onRetry} className="mt-4 rounded-md bg-white/10 px-4 py-2 text-sm hover:bg-white/20">
        Reintentar
      </button>
    </Centered>
  );
}

function Lightbox({
  order,
  photos,
  index,
  onIndex,
  onClose,
}: {
  order: number;
  photos: MissionPhoto[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const photo = photos[index];
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const touchX = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    let url: string | null = null;
    setSrc(null);
    setFailed(false);
    missionPhotoUrl(order, photo.id, 1600)
      .then((u) => {
        url = u;
        if (alive) setSrc(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [order, photo.id]);

  const step = (d: number) => onIndex((index + d + photos.length) % photos.length);

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-black/95"
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
        touchX.current = null;
      }}
    >
      <div className="flex items-center justify-between px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-sm text-gray-300">
        <span>
          {index + 1} / {photos.length}
        </span>
        <button type="button" onClick={onClose} aria-label="Cerrar foto" className="rounded p-1 hover:bg-white/10">
          <X className="h-6 w-6" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {!src && !failed && <Spinner />}
        {failed && <p className="text-sm text-gray-400">No se pudo cargar esta foto.</p>}
        {src && <img src={src} alt={photo.name} className="max-h-full max-w-full object-contain" />}
        {photos.length > 1 && (
          <>
            <button type="button" onClick={() => step(-1)} aria-label="Anterior" className="absolute left-2 rounded-full bg-black/50 p-2 hover:bg-black/70">
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button type="button" onClick={() => step(1)} aria-label="Siguiente" className="absolute right-2 rounded-full bg-black/50 p-2 hover:bg-black/70">
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}
      </div>
      <p className="truncate px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center text-xs text-gray-500">{photo.name}</p>
    </div>
  );
}
