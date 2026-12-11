import { createSign } from 'node:crypto';
import type { DriveFolder } from './folders.js';

// Acceso a Drive con la cuenta de servicio ss-fotos (clave en GOOGLE_SERVICE_ACCOUNT_JSON) y a
// Firestore con la sesión de quien pide (así las reglas de seguridad deciden qué misión puede ver).

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PROJECT = 'taller-ss';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// ---------- Cuenta de servicio ----------

let cachedToken: { token: string; expires: number } | null = null;

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export async function serviceToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.token;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new HttpError(503, 'not-configured', 'Falta configurar la cuenta de servicio de las fotos.');
  let key: { client_email: string; private_key: string };
  try {
    key = JSON.parse(raw);
  } catch {
    throw new HttpError(503, 'not-configured', 'La clave de la cuenta de servicio no es un JSON válido.');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: key.client_email,
      scope: 'https://www.googleapis.com/auth/drive',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${signature}` }),
  });
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!res.ok || !data.access_token) throw new HttpError(503, 'not-configured', 'Google rechazó la clave de la cuenta de servicio.');
  cachedToken = { token: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

async function drive(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await serviceToken();
  const res = await fetch(`${DRIVE}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (res.status === 403 && /has not been used|is disabled/i.test(body.error?.message ?? '')) {
    throw new HttpError(503, 'api-disabled', 'La API de Google Drive no está activada en el proyecto.');
  }
  if (res.status === 404 || res.status === 403) throw new HttpError(404, 'no-access', 'La app no tiene acceso a esa carpeta de Drive.');
  throw new HttpError(502, 'drive', body.error?.message || `Error de Drive (${res.status}).`);
}

const COMMON = 'supportsAllDrives=true&includeItemsFromAllDrives=true';

export async function listFolders(parentId: string, nameContains?: string): Promise<DriveFolder[]> {
  const q = [`'${parentId}' in parents`, `mimeType = '${FOLDER_MIME}'`, 'trashed = false'];
  if (nameContains) q.push(`name contains '${nameContains.replace(/['\\]/g, '')}'`);
  const out: DriveFolder[] = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ q: q.join(' and '), fields: 'nextPageToken, files(id, name)', pageSize: '1000' });
    if (pageToken) params.set('pageToken', pageToken);
    const data = (await (await drive(`/files?${params}&${COMMON}`)).json()) as { files?: DriveFolder[]; nextPageToken?: string };
    out.push(...(data.files ?? []));
    pageToken = data.nextPageToken ?? '';
  } while (pageToken && out.length < 5000);
  return out;
}

export async function createFolder(parentId: string, name: string): Promise<DriveFolder> {
  const res = await drive(`/files?${COMMON}&fields=id,name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
  });
  return (await res.json()) as DriveFolder;
}

/** Comprueba que la carpeta raíz (05.CLIENTES) esté compartida con la cuenta de servicio. */
export async function assertFolderAccess(id: string, needWrite: boolean): Promise<void> {
  const data = (await (await drive(`/files/${id}?fields=id,capabilities(canAddChildren)&${COMMON}`)).json()) as {
    capabilities?: { canAddChildren?: boolean };
  };
  if (needWrite && !data.capabilities?.canAddChildren) {
    throw new HttpError(403, 'no-write', 'La carpeta 05.CLIENTES está compartida con la app solo como lector: debe ser Editor.');
  }
}

export interface DrivePhoto {
  id: string;
  name: string;
  createdTime: string;
}

export async function listPhotos(folderId: string): Promise<DrivePhoto[]> {
  const out: DrivePhoto[] = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false and mimeType contains 'image/'`,
      fields: 'nextPageToken, files(id, name, createdTime)',
      pageSize: '500',
      orderBy: 'createdTime',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const data = (await (await drive(`/files?${params}&${COMMON}`)).json()) as { files?: DrivePhoto[]; nextPageToken?: string };
    out.push(...(data.files ?? []));
    pageToken = data.nextPageToken ?? '';
  } while (pageToken && out.length < 2000);
  return out;
}

/**
 * Imagen reducida (Drive genera versiones de cualquier tamaño). Se usa en lugar del archivo
 * original porque las fotos del celular pesan más de lo que una función puede responder.
 */
export async function fetchPhoto(fileId: string, parentId: string, size: number): Promise<{ body: ArrayBuffer; type: string }> {
  const meta = (await (await drive(`/files/${fileId}?fields=parents,mimeType,thumbnailLink,size&${COMMON}`)).json()) as {
    parents?: string[];
    mimeType?: string;
    thumbnailLink?: string;
    size?: string;
  };
  // Solo fotos de la carpeta de ESA misión.
  if (!meta.parents?.includes(parentId) || !meta.mimeType?.startsWith('image/')) {
    throw new HttpError(404, 'not-found', 'La foto no pertenece a esta misión.');
  }
  const token = await serviceToken();
  if (meta.thumbnailLink) {
    const res = await fetch(meta.thumbnailLink.replace(/=s\d+(-c)?$/, `=s${size}`), { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return { body: await res.arrayBuffer(), type: res.headers.get('content-type') ?? 'image/jpeg' };
  }
  if (Number(meta.size ?? 0) > 4_000_000) throw new HttpError(502, 'too-big', 'La foto es demasiado grande para mostrarla aquí.');
  const res = await drive(`/files/${fileId}?alt=media&${COMMON}`);
  return { body: await res.arrayBuffer(), type: meta.mimeType };
}

// ---------- Firestore con la sesión de quien pide ----------

type FsValue = { stringValue?: string; integerValue?: string; booleanValue?: boolean };

/** Lee un documento como el usuario: si las reglas no lo dejan, responde 403. */
export async function readAsUser(idToken: string, path: string): Promise<Record<string, string | boolean | number>> {
  const res = await fetch(`${FIRESTORE}/${path}`, { headers: { Authorization: `Bearer ${idToken}` } });
  if (res.status === 401) throw new HttpError(401, 'auth', 'La sesión venció. Vuelve a entrar.');
  if (res.status === 403 || res.status === 404) throw new HttpError(403, 'forbidden', 'No tienes acceso a esta misión.');
  if (!res.ok) throw new HttpError(502, 'firestore', `Error leyendo la misión (${res.status}).`);
  const doc = (await res.json()) as { fields?: Record<string, FsValue> };
  const out: Record<string, string | boolean | number> = {};
  for (const [k, v] of Object.entries(doc.fields ?? {})) {
    if (v.stringValue !== undefined) out[k] = v.stringValue;
    else if (v.integerValue !== undefined) out[k] = Number(v.integerValue);
    else if (v.booleanValue !== undefined) out[k] = v.booleanValue;
  }
  return out;
}
