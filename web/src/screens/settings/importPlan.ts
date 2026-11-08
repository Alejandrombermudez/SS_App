import { computeTotals } from '../../utils/orderMath';
import { planCatalog } from './catalogSync';
import { resolveAlias } from './clientOps';

// Formato de DB/export/ssm-export.json (tools/access-export/export_access.py).
export interface AccessExport {
  exported_at: string;
  source: string;
  clients: Record<string, string>[];
  vehicles: Record<string, string>[];
  services: { item_code: string; section: string; description: string; cost_type: string; price: number; service_group: string }[];
  orders: AccessOrder[];
  professions: string[];
  warnings: string[];
}

export interface AccessOrder {
  number: number;
  status: string;
  vehicle_plate: string;
  client_id: string;
  service_type: string;
  entry_date: string;
  exit_date: string;
  km: number;
  initial_notes: string;
  final_notes: string;
  discount_pct: number;
  vehicle_category: string;
  services: { item_code: string; section: string; description: string; quantity: number; price: number; total: number }[];
  parts: { type: string; description: string; quantity: number; price: number; total: number }[];
  access_totals: { subtotal: number; discount: number; services_total: number; parts_total: number; total: number };
}

export type Kind = 'new' | 'update' | 'same' | 'conflict' | 'delete';

export interface PlanItem {
  id: string;
  label: string;
  kind: Kind;
  changes: string[]; // campos que cambian (en update)
  data: Record<string, unknown>; // lo que se escribe (merge)
  note?: string;
}

export type CollectionKey = 'clients' | 'vehicles' | 'services' | 'orders' | 'professions' | 'client_accounts';

export const COLLECTION_KEYS: CollectionKey[] = ['clients', 'vehicles', 'services', 'orders', 'professions', 'client_accounts'];

export interface ImportPlan {
  clients: PlanItem[];
  vehicles: PlanItem[];
  services: PlanItem[];
  orders: PlanItem[];
  professions: PlanItem[];
  client_accounts: PlanItem[]; // correo del cliente -> su cédula (acceso al portal)
  counterTo: number | null; // nuevo valor de counters/orders, si hay que subirlo
  totalsFixed: { number: number; access: number; computed: number }[];
}

type Existing = Map<string, Record<string, unknown>>;

// Comparación independiente del orden de las claves (Firestore no conserva el orden de los mapas).
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? '');
}

const same = (a: unknown, b: unknown) => stable(a) === stable(b);

// Valores de relleno de Access (el cliente no tenía el dato). Si ya se migraron, se vacían.
// Deben coincidir con PLACEHOLDER_* en tools/access-export/export_access.py.
// Importante por seguridad: un correo inventado que exista en Gmail le daría a un extraño
// acceso al portal de ese cliente, así que nunca se enlaza.
const PLACEHOLDER_LOCAL_PARTS = ['abc', 'asd', 'asdf', 'qwe', 'xxx', 'test', 'prueba', 'na', 'no', 'ninguno', 'sincorreo'];

export function isPlaceholderEmail(email: string): boolean {
  const [local, domain] = email.trim().toLowerCase().split('@');
  return !domain || PLACEHOLDER_LOCAL_PARTS.includes(local) || domain === 'google.com';
}

export const PLACEHOLDERS: Record<string, (v: string) => boolean> = {
  email: (v) => v !== '' && isPlaceholderEmail(v),
  instagram: (v) => v.trim().toLowerCase() === '@abc',
};

/**
 * Compara un registro de Access con el existente. Solo se tocan los campos que Access conoce y
 * nunca se borra un valor con uno vacío: lo que se haya agregado en la app (dirección, color,
 * dependencias, etc.) se conserva.
 */
function diff(id: string, label: string, access: Record<string, unknown>, existing: Record<string, unknown> | undefined, defaults: Record<string, unknown>): PlanItem {
  if (!existing) return { id, label, kind: 'new', changes: [], data: { ...defaults, ...access } };
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(access)) {
    if (v === '' || v === null || v === undefined) {
      if (PLACEHOLDERS[k]?.(String(existing[k] ?? ''))) data[k] = '';
      continue;
    }
    if (!same(existing[k], v)) data[k] = v;
  }
  const changes = Object.keys(data);
  return { id, label, kind: changes.length ? 'update' : 'same', changes, data };
}

/**
 * Cédulas corregidas en la app (Configuración → Clientes): lo que en Access sigue con la cédula
 * vieja se importa con la correcta, así la importación no vuelve a crear al cliente duplicado.
 */
function withAliases(exp: AccessExport, aliases: Record<string, string>): AccessExport {
  if (!Object.keys(aliases).length) return exp;
  const fix = (id: string) => resolveAlias(aliases, id);
  const seen = new Set<string>();
  return {
    ...exp,
    clients: exp.clients
      .map((c) => ({ ...c, id: fix(c.id) }))
      .filter((c) => !seen.has(c.id) && !!seen.add(c.id)),
    vehicles: exp.vehicles.map((v) => ({ ...v, client_id: fix(v.client_id) })),
    orders: exp.orders.map((o) => ({ ...o, client_id: fix(o.client_id) })),
  };
}

export function buildPlan(
  exp: AccessExport,
  existing: {
    clients: Existing;
    vehicles: Existing;
    services: Existing;
    orders: Existing;
    professions: Set<string>;
    clientAccounts: Existing;
    counter: number;
  },
  options: { catalogExact?: boolean; clientAliases?: Record<string, string> } = {},
): ImportPlan {
  exp = withAliases(exp, options.clientAliases ?? {});
  const clients = exp.clients.map((c) => {
    const { id, ...fields } = c;
    return diff(id, fields.name || id, fields, existing.clients.get(id), { address: '', city: '' });
  });

  const vehicles = exp.vehicles.map((v) => {
    const { plate, ...fields } = v;
    const current = existing.vehicles.get(plate);
    // El kilometraje nunca baja: se queda el mayor entre la app y la última orden de Access.
    const km = Math.max(Number.parseInt(String(current?.km ?? ''), 10) || 0, Number.parseInt(fields.km, 10) || 0);
    return diff(plate, `${plate} · ${fields.brand} ${fields.line}`, { ...fields, km: km ? String(km) : '' }, current, {
      color: '',
      license_image: '',
    });
  });

  // Catálogo: Access manda en códigos y nombres (ver catalogSync.ts).
  const services = planCatalog(exp.services, existing.services, options.catalogExact ?? false);

  const totalsFixed: ImportPlan['totalsFixed'] = [];
  const orders = exp.orders.map((o): PlanItem => {
    const id = String(o.number);
    const t = computeTotals(o.services, o.parts, o.discount_pct);
    if (t.total !== o.access_totals.total) totalsFixed.push({ number: o.number, access: o.access_totals.total, computed: t.total });

    const data = {
      number: o.number,
      status: o.status,
      vehicle_plate: o.vehicle_plate,
      client_id: o.client_id,
      service_type: o.service_type,
      entry_date: o.entry_date,
      exit_date: o.exit_date,
      km: o.km,
      initial_notes: o.initial_notes,
      final_notes: o.final_notes,
      discount_pct: o.discount_pct,
      services: o.services,
      parts: o.parts,
      subtotal: t.subtotal,
      discount: t.discount,
      services_total: t.servicesTotal,
      parts_total: t.partsTotal,
      total: t.total,
      vehicle_category: o.vehicle_category,
      source: 'access',
    };
    const label = `Nº ${o.number} · ${o.vehicle_plate} · ${o.status}`;
    const current = existing.orders.get(id);
    if (!current) return { id, label, kind: 'new', changes: [], data: { ...data, deleted: false } };
    // Misiones creadas antes de que existiera el campo "deleted": se marcan como activas.
    const needsDeleted = current.deleted === undefined;
    if (current.source !== 'access') {
      if (needsDeleted) return { id, label, kind: 'update', changes: ['deleted'], data: { deleted: false } };
      return { id, label, kind: 'conflict', changes: [], data, note: 'Ya existe una misión creada en la app con este número; no se toca.' };
    }
    const changes = Object.keys(data).filter((k) => !same(current[k], (data as Record<string, unknown>)[k]));
    // Se agrega `deleted: false` solo si falta; nunca se pisa una misión ya eliminada en la app.
    if (needsDeleted) changes.push('deleted');
    return { id, label, kind: changes.length ? 'update' : 'same', changes, data: needsDeleted ? { ...data, deleted: false } : data };
  });

  const professions = exp.professions.map(
    (name): PlanItem => ({
      id: name,
      label: name,
      kind: existing.professions.has(name.trim().toLowerCase()) ? 'same' : 'new',
      changes: [],
      data: { name },
    }),
  );

  // Acceso al portal: cada correo apunta a una sola cédula (el primero si se repite).
  const accountIds = new Set<string>();
  const client_accounts: PlanItem[] = [];
  for (const c of exp.clients) {
    const email = String(c.email ?? '').trim().toLowerCase();
    if (!email || isPlaceholderEmail(email) || accountIds.has(email)) continue;
    accountIds.add(email);
    const current = existing.clientAccounts.get(email);
    const data = { client_id: c.id };
    const label = `${email} → ${c.name || c.id}`;
    if (!current) client_accounts.push({ id: email, label, kind: 'new', changes: [], data });
    else if (current.client_id === c.id) client_accounts.push({ id: email, label, kind: 'same', changes: [], data });
    else client_accounts.push({ id: email, label, kind: 'update', changes: ['client_id'], data });
  }

  const maxNumber = Math.max(0, ...exp.orders.map((o) => o.number));
  return {
    clients,
    vehicles,
    services,
    orders,
    professions,
    client_accounts,
    counterTo: maxNumber > existing.counter ? maxNumber : null,
    totalsFixed,
  };
}

export function count(items: PlanItem[], kind: Kind): number {
  return items.filter((i) => i.kind === kind).length;
}

// ---------- Escrituras ----------

// Marcadores que quien ejecuta reemplaza por valores de su SDK (serverTimestamp / Timestamp).
// Así este módulo no depende de firebase y lo pueden usar la app y las pruebas del emulador.
export const SERVER_TIME = { __serverTimestamp: true } as const;
export const dateAt = (iso: string) => ({ __date: iso });

export interface WriteOp {
  collection: string;
  id: string | null; // null = id automático
  data: Record<string, unknown>;
  merge: boolean;
  delete?: boolean;
}

export const COLLECTION_LABELS: Record<CollectionKey, string> = {
  clients: 'Clientes',
  vehicles: 'Vehículos',
  services: 'Catálogo de servicios',
  orders: 'Misiones',
  professions: 'Profesiones',
  client_accounts: 'Acceso de clientes al portal',
};

/** 'none' = no tocar la colección; 'new' = solo crear lo que falta; 'all' = crear y actualizar. */
export type ImportMode = 'none' | 'new' | 'all';

/** Escrituras a realizar, agrupadas y en orden (primero clientes/motos, luego misiones y contador). */
export function planWrites(plan: ImportPlan, modes: Record<CollectionKey, ImportMode>, email: string): [string, WriteOp[]][] {
  const groups: [string, WriteOp[]][] = [];
  const creates = (k: CollectionKey) => modes[k] !== 'none';
  const updates = (k: CollectionKey) => modes[k] === 'all';

  for (const key of ['clients', 'vehicles', 'services'] as const) {
    const ops: WriteOp[] = [];
    for (const item of plan[key]) {
      if (item.kind === 'new' && creates(key)) ops.push({ collection: key, id: item.id, data: item.data, merge: false });
      if (item.kind === 'update' && updates(key)) ops.push({ collection: key, id: item.id, data: item.data, merge: true });
      if (item.kind === 'delete' && updates(key)) ops.push({ collection: key, id: item.id, data: {}, merge: false, delete: true });
    }
    groups.push([COLLECTION_LABELS[key], ops]);
  }

  groups.push([
    COLLECTION_LABELS.professions,
    creates('professions')
      ? plan.professions.filter((p) => p.kind === 'new').map((p) => ({ collection: 'professions', id: null, data: p.data, merge: false }))
      : [],
  ]);

  const orderOps: WriteOp[] = [];
  for (const item of plan.orders) {
    if (!creates('orders')) break;
    if (item.kind === 'new') {
      const entry = String(item.data.entry_date || '');
      orderOps.push({
        collection: 'orders',
        id: item.id,
        merge: false,
        data: {
          ...item.data,
          // Las misiones históricas quedan con su fecha de ingreso como fecha de creación.
          created_at: entry ? dateAt(entry) : SERVER_TIME,
          deleted: false,
          created_by: email,
          updated_at: SERVER_TIME,
          updated_by: email,
        },
      });
    } else if (item.kind === 'update' && updates('orders')) {
      orderOps.push({ collection: 'orders', id: item.id, merge: true, data: { ...item.data, updated_at: SERVER_TIME, updated_by: email } });
    }
  }
  groups.push([COLLECTION_LABELS.orders, orderOps]);

  const accountOps: WriteOp[] = [];
  for (const item of plan.client_accounts) {
    if ((item.kind === 'new' && creates('client_accounts')) || (item.kind === 'update' && updates('client_accounts'))) {
      accountOps.push({ collection: 'client_accounts', id: item.id, data: item.data, merge: false });
    }
  }
  groups.push([COLLECTION_LABELS.client_accounts, accountOps]);

  if (plan.counterTo !== null && creates('orders')) {
    groups.push(['Contador de misiones', [{ collection: 'counters', id: 'orders', data: { last: plan.counterTo }, merge: false }]]);
  }
  return groups;
}

/**
 * Tamaño de lote por colección. Firestore permite máximo 500 escrituras por lote, pero las
 * reglas solo pueden leer 20 documentos distintos por lote: los enlaces de clientes verifican
 * que la cédula exista (existsAfter), así que van en lotes pequeños.
 */
export function batchSizeFor(collection: string): number {
  return collection === 'client_accounts' ? 10 : 400;
}

/** Reemplaza los marcadores por los valores reales del SDK que ejecuta la escritura. */
export function materialize(
  data: Record<string, unknown>,
  sdk: { serverTimestamp: () => unknown; fromDate: (d: Date) => unknown },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && '__serverTimestamp' in v) out[k] = sdk.serverTimestamp();
    else if (v && typeof v === 'object' && '__date' in v) out[k] = sdk.fromDate(new Date(`${(v as { __date: string }).__date}T12:00:00`));
    else out[k] = v;
  }
  return out;
}
