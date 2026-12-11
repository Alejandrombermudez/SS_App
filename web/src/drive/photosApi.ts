import { auth } from '../firebase';

// Fotos de las misiones a través de /api/photos (la función usa la cuenta de servicio del taller;
// nadie necesita acceso propio a Drive). La sesión de Firebase decide qué misión se puede ver.

export interface MissionPhoto {
  id: string;
  name: string;
  createdTime: string;
}

export type PhotoErrorCode = 'auth' | 'forbidden' | 'no-access' | 'no-write' | 'not-configured' | 'api-disabled' | 'network' | 'error';

export class PhotoError extends Error {
  code: PhotoErrorCode;
  constructor(code: PhotoErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const user = auth.currentUser;
  if (!user) throw new PhotoError('auth', 'Inicia sesión para ver las fotos.');
  const token = await user.getIdToken();
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  } catch {
    throw new PhotoError('network', 'Sin conexión. Revisa tu internet.');
  }
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { code?: PhotoErrorCode; message?: string };
  throw new PhotoError(body.code ?? 'error', body.message ?? `No se pudieron cargar las fotos (${res.status}).`);
}

export async function listMissionPhotos(order: number): Promise<{ folderUrl: string | null; photos: MissionPhoto[] }> {
  return (await call(`/api/photos?order=${order}`)).json();
}

/** Foto como URL local (la petición lleva la sesión, por eso no se usa la URL directa). */
export async function missionPhotoUrl(order: number, fileId: string, size: number): Promise<string> {
  const res = await call(`/api/photos?order=${order}&file=${encodeURIComponent(fileId)}&s=${size}`);
  return URL.createObjectURL(await res.blob());
}

/** Busca o crea 05.CLIENTES/{LÍNEA}-{PLACA}/{fecha de ingreso}, como hacía Access. Solo personal. */
export async function ensureMissionFolder(order: number): Promise<{ folderUrl: string; path: string; created: boolean }> {
  const res = await call('/api/photos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order }),
  });
  return res.json();
}
