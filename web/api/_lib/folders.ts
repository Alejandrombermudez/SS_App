// Lógica pura para ubicar las carpetas de fotos, igual que hacía Access (CrearCarpetaPorFecha):
// 05.CLIENTES/{LÍNEA}-{PLACA}/{aaaa-mm-dd de ingreso}.

export interface DriveFolder {
  id: string;
  name: string;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Carpeta de la moto: la que contenga la placa en el nombre (como Access). Prefiere la que termina en la placa. */
export function pickPlateFolder(folders: DriveFolder[], plate: string): DriveFolder | null {
  const p = norm(plate);
  if (!p) return null;
  const matches = folders.filter((f) => norm(f.name).includes(p));
  return matches.find((f) => norm(f.name).endsWith(p)) ?? matches[0] ?? null;
}

/** Nombre de una carpeta nueva para la moto: LÍNEA-PLACA. */
export function plateFolderName(line: string, plate: string): string {
  const cleanLine = line.trim().toUpperCase().replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ');
  const cleanPlate = plate.trim().toUpperCase();
  return cleanLine ? `${cleanLine}-${cleanPlate}` : cleanPlate;
}

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Subcarpeta de la fecha de ingreso. Si no existe la exacta, acepta un día antes o después
 * (a veces la carpeta se creó el día que llegó la moto y la orden quedó con otra fecha).
 */
export function pickDateFolder(folders: DriveFolder[], entryDate: string): DriveFolder | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) return null;
  const t = Date.parse(`${entryDate}T00:00:00Z`);
  for (const day of [entryDate, isoDay(t - DAY), isoDay(t + DAY)]) {
    const found = folders.find((f) => f.name.trim().startsWith(day));
    if (found) return found;
  }
  return null;
}

export function folderIdFromUrl(url: string): string | null {
  const m = /\/folders\/([\w-]{10,})/.exec(url) ?? /[?&]id=([\w-]{10,})/.exec(url);
  return m ? m[1] : null;
}

export const folderUrl = (id: string) => `https://drive.google.com/drive/folders/${id}`;
