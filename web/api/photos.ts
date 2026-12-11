import { folderIdFromUrl, folderUrl, pickDateFolder, pickPlateFolder, plateFolderName } from './_lib/folders.js';
import { assertFolderAccess, createFolder, fetchPhoto, HttpError, listFolders, listPhotos, readAsUser } from './_lib/google.js';

// Fotos de las misiones en Drive (carpeta 05.CLIENTES del taller):
//   GET  /api/photos?order=N              -> fotos de la misión (quien pueda ver la misión)
//   GET  /api/photos?order=N&file=ID&s=400 -> una foto reducida
//   POST /api/photos {order}              -> busca o crea la carpeta, como Access (solo personal)

const ROOT = process.env.PHOTOS_ROOT_FOLDER_ID || '1ZYbo_O7g5XgszDOkgsGXaMWpaGF_TJcM';

interface OrderInfo {
  plate: string;
  entryDate: string;
  photosUrl: string;
}

function bearer(req: Request): string {
  const m = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '');
  if (!m) throw new HttpError(401, 'auth', 'Inicia sesión para ver las fotos.');
  return m[1];
}

function orderNumber(value: unknown): string {
  const n = String(value ?? '');
  if (!/^\d{1,7}$/.test(n)) throw new HttpError(400, 'bad-request', 'Número de misión inválido.');
  return n;
}

async function readOrder(idToken: string, n: string): Promise<OrderInfo> {
  const o = await readAsUser(idToken, `orders/${n}`);
  return { plate: String(o.vehicle_plate ?? ''), entryDate: String(o.entry_date ?? ''), photosUrl: String(o.photos_url ?? '') };
}

// Carpeta de cada misión, recordada unos minutos (cada foto se pide por separado).
const folderCache = new Map<string, { id: string | null; at: number }>();

async function findFolder(n: string, o: OrderInfo): Promise<string | null> {
  const hit = folderCache.get(n);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.id;
  const linked = o.photosUrl ? folderIdFromUrl(o.photosUrl) : null;
  if (linked) {
    // Sin acceso, Drive responde una lista vacía: se comprueba antes para avisar bien.
    await assertFolderAccess(linked, false).catch(rootNotShared);
    folderCache.set(n, { id: linked, at: Date.now() });
    return linked;
  }
  await assertFolderAccess(ROOT, false).catch(rootNotShared);
  const plateFolder = pickPlateFolder(await listFolders(ROOT, o.plate), o.plate);
  const day = plateFolder ? pickDateFolder(await listFolders(plateFolder.id), o.entryDate) : null;
  const id = day?.id ?? null;
  folderCache.set(n, { id, at: Date.now() });
  return id;
}

function rootNotShared(err: unknown): never {
  if (err instanceof HttpError && err.code === 'no-access') {
    throw new HttpError(404, 'no-access', 'La carpeta 05.CLIENTES aún no está compartida con la app.');
  }
  throw err;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

function fail(err: unknown): Response {
  if (err instanceof HttpError) return json({ code: err.code, message: err.message }, err.status);
  console.error(err);
  return json({ code: 'error', message: 'Error inesperado con las fotos.' }, 500);
}

export async function GET(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    const n = orderNumber(url.searchParams.get('order'));
    const order = await readOrder(bearer(req), n);
    const folder = await findFolder(n, order);
    const file = url.searchParams.get('file');
    if (file) {
      if (!folder || !/^[\w-]{10,}$/.test(file)) throw new HttpError(404, 'not-found', 'Foto no encontrada.');
      const size = Math.min(2400, Math.max(100, Number(url.searchParams.get('s')) || 400));
      const photo = await fetchPhoto(file, folder, size);
      return new Response(photo.body, { headers: { 'Content-Type': photo.type, 'Cache-Control': 'private, max-age=86400' } });
    }
    if (!folder) return json({ folderUrl: null, photos: [] });
    return json({ folderUrl: folderUrl(folder), photos: await listPhotos(folder) });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const token = bearer(req);
    const body = (await req.json().catch(() => ({}))) as { order?: unknown };
    const n = orderNumber(body.order);
    // Solo el personal: el contador de misiones solo lo pueden leer ellos.
    await readAsUser(token, 'counters/orders').catch(() => {
      throw new HttpError(403, 'forbidden', 'Solo el personal del taller crea carpetas.');
    });
    const order = await readOrder(token, n);
    if (!order.plate) throw new HttpError(400, 'bad-request', 'La misión no tiene placa.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(order.entryDate)) throw new HttpError(400, 'bad-request', 'La misión no tiene fecha de ingreso.');
    const vehicle = await readAsUser(token, `vehicles/${encodeURIComponent(order.plate)}`).catch(() => ({}) as Record<string, string>);

    await assertFolderAccess(ROOT, true).catch(rootNotShared);
    let created = false;
    let plateFolder = pickPlateFolder(await listFolders(ROOT, order.plate), order.plate);
    if (!plateFolder) {
      plateFolder = await createFolder(ROOT, plateFolderName(String(vehicle.line ?? ''), order.plate));
      created = true;
    }
    let day = pickDateFolder(await listFolders(plateFolder.id), order.entryDate);
    if (!day) {
      day = await createFolder(plateFolder.id, order.entryDate);
      created = true;
    }
    folderCache.set(n, { id: day.id, at: Date.now() });
    return json({ folderUrl: folderUrl(day.id), path: `05.CLIENTES/${plateFolder.name}/${day.name}`, created });
  } catch (err) {
    return fail(err);
  }
}
