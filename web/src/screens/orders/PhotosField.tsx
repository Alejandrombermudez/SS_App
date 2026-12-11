import { useState } from 'react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { ExternalLink, FolderPlus } from 'lucide-react';
import { db } from '../../firebase';
import { useAuth } from '../../contexts/AuthContext';
import PhotosButton from '../../drive/PhotoGallery';
import { ensureMissionFolder, PhotoError } from '../../drive/photosApi';
import { Spinner } from '../../components/ui';
import { formatOrderNumber } from '../../utils/format';
import type { Order } from '../../types';

const fieldClass =
  'w-full rounded-md border border-gray-600 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-white focus:outline-none';
const isDriveUrl = (u: string) => /^https:\/\/drive\.google\.com\/./.test(u);

/**
 * Fotos de la misión. "Carpeta de fotos" busca o crea 05.CLIENTES/{LÍNEA}-{PLACA}/{fecha de ingreso}
 * en el Drive del taller (como hacía Access) y guarda el enlace en la misión.
 */
export default function PhotosField({ draft, onLink }: { draft: Order; onLink: (url: string) => void }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [manual, setManual] = useState(false);

  async function ensureFolder() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await ensureMissionFolder(draft.number);
      if (res.folderUrl !== draft.photosUrl) {
        // Se guarda de una vez para no perder el enlace aunque no se pulse Guardar.
        await updateDoc(doc(db, 'orders', String(draft.number)), {
          photos_url: res.folderUrl,
          updated_by: user!.email!.toLowerCase(),
          updated_at: serverTimestamp(),
        });
        onLink(res.folderUrl);
      }
      setMessage({ ok: true, text: `${res.created ? 'Carpeta creada' : 'Carpeta encontrada'}: ${res.path}` });
      window.open(res.folderUrl, '_blank', 'noreferrer');
    } catch (err) {
      setMessage({ ok: false, text: err instanceof PhotoError ? err.message : 'No se pudo crear la carpeta.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <span className="mb-1 block text-xs text-gray-400">Fotos (Drive del taller · 05.CLIENTES)</span>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void ensureFolder()}
          disabled={busy || !draft.entryDate}
          className="flex items-center gap-2 rounded-md bg-white/10 px-3 py-2 text-sm hover:bg-white/20 disabled:opacity-50"
        >
          {busy ? <Spinner className="h-4 w-4" /> : <FolderPlus className="h-4 w-4" />}
          {draft.photosUrl ? 'Abrir carpeta de fotos' : 'Carpeta de fotos'}
        </button>
        <PhotosButton
          order={draft.number}
          title={`Misión Nº ${formatOrderNumber(draft.number)}`}
          showDriveLink
          className="flex items-center gap-2 rounded-md bg-white/10 px-3 py-2 text-sm hover:bg-white/20"
        />
      </div>
      {message && <p className={`mt-1 text-xs ${message.ok ? 'text-emerald-300' : 'text-amber-300'}`}>{message.text}</p>}
      {!draft.entryDate && <p className="mt-1 text-xs text-gray-500">Pon la fecha de ingreso para crear la carpeta.</p>}

      {manual || (draft.photosUrl && !isDriveUrl(draft.photosUrl)) ? (
        <div className="mt-2">
          <input
            value={draft.photosUrl}
            onChange={(e) => onLink(e.target.value.trim())}
            inputMode="url"
            placeholder="https://drive.google.com/drive/folders/…"
            className={fieldClass}
          />
          {draft.photosUrl && !isDriveUrl(draft.photosUrl) && (
            <p className="mt-1 text-xs text-amber-300">Debe ser un enlace de Google Drive (drive.google.com).</p>
          )}
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs">
          {draft.photosUrl && (
            <a href={draft.photosUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-[#E63946] underline">
              <ExternalLink className="h-3 w-3" /> Enlace guardado
            </a>
          )}
          <button type="button" onClick={() => setManual(true)} className="text-gray-500 underline hover:text-gray-300">
            Pegar otro enlace
          </button>
        </div>
      )}
    </div>
  );
}
