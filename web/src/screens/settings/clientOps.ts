// Operaciones de administración sobre clientes: cambiar la cédula (o unir dos fichas) y eliminar.
// Funciones puras: reciben los documentos tal como están en Firestore y devuelven las escrituras.

type Doc = Record<string, unknown>;

export interface Write {
  collection: 'clients' | 'vehicles' | 'orders' | 'client_accounts' | 'settings';
  id: string;
  /** null = borrar el documento. */
  data: Doc | null;
  merge?: boolean;
}

export interface ClientSnapshot {
  clients: Map<string, Doc>;
  vehicles: Map<string, Doc>; // id = placa
  orders: Map<string, Doc>; // id = número
  accounts: Map<string, Doc>; // id = correo
  aliases: Record<string, string>; // cédula de Access -> cédula correcta
}

export const ALIASES_DOC = 'client_aliases';

// Campos de la ficha que permiten las reglas (los que dejó la app Android se ignoran).
const CLIENT_FIELDS = ['name', 'phone', 'email', 'address', 'city', 'profession', 'instagram', 'birth_date', 'gender', 'first_name', 'last_name'];

export const CLIENT_ID_RE = /^[0-9A-Za-z.-]{3,20}$/;

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Pasa todo lo de la cédula `from` a la cédula `to`: datos del cliente, motos, misiones (activas o
 * eliminadas), acceso al portal y el historial de traspasos. Si `to` ya existe, se unen: gana lo de
 * `from` y los campos vacíos se completan con lo que tenía `to`. Al final `from` se borra y queda
 * registrado como alias para que la importación de Access no la vuelva a crear.
 */
export function planClientMove(snap: ClientSnapshot, fromRaw: string, toRaw: string): Write[] {
  const from = fromRaw.trim();
  const to = toRaw.trim().replace(/\s+/g, '');
  if (!snap.clients.has(from)) throw new Error(`No existe el cliente ${from}.`);
  if (!CLIENT_ID_RE.test(to)) throw new Error('La cédula nueva solo puede tener números, letras, puntos o guiones (3 a 20).');
  if (from === to) throw new Error('La cédula nueva es igual a la actual.');

  const source = snap.clients.get(from)!;
  const target = snap.clients.get(to) ?? {};
  const merged: Doc = {};
  for (const k of CLIENT_FIELDS) {
    const v = isEmpty(source[k]) ? target[k] : source[k];
    if (v !== undefined && v !== null) merged[k] = v;
  }

  const writes: Write[] = [{ collection: 'clients', id: to, data: merged, merge: true }];

  const swap = (v: unknown) => (v === from ? to : v);
  for (const [plate, v] of snap.vehicles) {
    const patch: Doc = {};
    if (v.client_id === from) patch.client_id = to;
    if (Array.isArray(v.transfers) && v.transfers.some((t: Doc) => t?.from === from || t?.to === from)) {
      patch.transfers = (v.transfers as Doc[]).map((t) => ({ ...t, from: swap(t.from), to: swap(t.to) }));
    }
    if (Object.keys(patch).length) writes.push({ collection: 'vehicles', id: plate, data: patch, merge: true });
  }
  for (const [id, o] of snap.orders) {
    if (o.client_id === from) writes.push({ collection: 'orders', id, data: { client_id: to }, merge: true });
  }
  for (const [email, a] of snap.accounts) {
    if (a.client_id === from) writes.push({ collection: 'client_accounts', id: email, data: { client_id: to } });
  }

  // Alias: la cédula vieja (y las que ya apuntaban a ella) llevan a la nueva; nunca a sí misma.
  const aliases: Record<string, string> = {};
  for (const [k, v] of Object.entries(snap.aliases)) if (k !== to) aliases[k] = v === from ? to : v;
  aliases[from] = to;
  writes.push({ collection: 'settings', id: ALIASES_DOC, data: { map: aliases } });

  writes.push({ collection: 'clients', id: from, data: null });
  return writes;
}

export interface DeleteCheck {
  orders: string[]; // misiones a nombre del cliente
  vehicles: string[]; // motos del cliente
  vehiclesWithOrders: string[]; // motos suyas con misiones (aunque las pagara otro)
  accounts: string[];
}

export function checkClientDelete(snap: ClientSnapshot, id: string): DeleteCheck {
  const vehicles = [...snap.vehicles].filter(([, v]) => v.client_id === id).map(([p]) => p);
  const plates = new Set(vehicles);
  const orders = [...snap.orders].filter(([, o]) => o.client_id === id).map(([n]) => n);
  const vehiclesWithOrders = [...new Set([...snap.orders.values()].map((o) => String(o.vehicle_plate)).filter((p) => plates.has(p)))];
  const accounts = [...snap.accounts].filter(([, a]) => a.client_id === id).map(([e]) => e);
  return { orders, vehicles, vehiclesWithOrders, accounts };
}

/** Borra el cliente, sus motos y su acceso al portal. No se permite si hay misiones de por medio. */
export function planClientDelete(snap: ClientSnapshot, id: string): Write[] {
  const check = checkClientDelete(snap, id);
  if (check.orders.length || check.vehiclesWithOrders.length) {
    throw new Error('Tiene misiones: cámbiale la cédula para unirlo con otro cliente, o borra primero esas misiones.');
  }
  return [
    ...check.accounts.map((e): Write => ({ collection: 'client_accounts', id: e, data: null })),
    ...check.vehicles.map((p): Write => ({ collection: 'vehicles', id: p, data: null })),
    { collection: 'clients', id, data: null },
  ];
}

/** Aplica los alias a una exportación de Access (cédulas viejas -> correctas). */
export function resolveAlias(aliases: Record<string, string>, id: string): string {
  let cur = id;
  for (let i = 0; i < 10 && aliases[cur]; i++) cur = aliases[cur];
  return cur;
}
