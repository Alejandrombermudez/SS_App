import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, getDoc, getDocs, writeBatch } from 'firebase/firestore';
import { AlertTriangle, IdCard, Search, Trash2 } from 'lucide-react';
import { db } from '../../firebase';
import Modal from '../../components/Modal';
import { CenteredMessage, ScreenHeader, Spinner } from '../../components/ui';
import { ALIASES_DOC, checkClientDelete, CLIENT_ID_RE, planClientDelete, planClientMove, type ClientSnapshot, type Write } from './clientOps';

async function readSnapshot(): Promise<ClientSnapshot> {
  const [c, v, o, a, s] = await Promise.all([
    getDocs(collection(db, 'clients')),
    getDocs(collection(db, 'vehicles')),
    getDocs(collection(db, 'orders')),
    getDocs(collection(db, 'client_accounts')),
    getDoc(doc(db, 'settings', ALIASES_DOC)),
  ]);
  const m = (x: typeof c) => new Map(x.docs.map((d) => [d.id, d.data()]));
  return { clients: m(c), vehicles: m(v), orders: m(o), accounts: m(a), aliases: (s.data()?.map as Record<string, string>) ?? {} };
}

async function applyWrites(writes: Write[]) {
  // Un solo lote (todo o nada). Firestore admite hasta 500 escrituras por lote.
  if (writes.length > 450) throw new Error('Demasiados cambios para un solo paso.');
  const batch = writeBatch(db);
  for (const w of writes) {
    const ref = doc(db, w.collection, w.id);
    if (w.data === null) batch.delete(ref);
    else batch.set(ref, w.data, { merge: !!w.merge });
  }
  await batch.commit();
}

type Action = { kind: 'move' | 'delete'; id: string };

/** Administración: cambiar la cédula de un cliente (o unir dos fichas) y eliminar clientes. */
export default function ClientsAdminScreen() {
  const navigate = useNavigate();
  const [snap, setSnap] = useState<ClientSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSnap(await readSnapshot());
    } catch (err) {
      console.error(err);
      setError('No se pudieron leer los clientes. ¿Tienes permisos de administrador?');
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const rows = useMemo(() => {
    if (!snap) return [];
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return [...snap.clients]
      .map(([id, c]) => {
        const check = checkClientDelete(snap, id);
        return { id, name: String(c.name ?? ''), email: String(c.email ?? ''), vehicles: check.vehicles.length, orders: check.orders.length };
      })
      .filter((r) => tokens.every((t) => `${r.id} ${r.name} ${r.email}`.toLowerCase().includes(t)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [snap, search]);

  async function done(message: string) {
    setAction(null);
    setNotice(message);
    await reload();
  }

  return (
    <div className="flex min-h-dvh flex-col bg-[#0A192F] text-white">
      <ScreenHeader title="Clientes" subtitle="Cambiar cédula o eliminar" onBack={() => navigate('/settings')} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-16 pt-3">
        <p className="rounded-lg bg-[#112240] p-3 text-xs text-gray-300">
          Los demás datos (nombre, teléfono, correo…) se editan en <strong>Clientes</strong> desde el menú. Aquí se
          corrige la <strong>cédula</strong>: pasan con ella sus motos, misiones, facturas y acceso al portal. Si la cédula
          nueva ya existe, las dos fichas se unen en una.
        </p>

        {notice && <p className="mt-3 rounded-lg bg-emerald-500/15 p-3 text-sm text-emerald-200">{notice}</p>}

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cédula, nombre o correo"
            className="w-full rounded-md border border-gray-700 bg-black/30 py-2.5 pl-9 pr-3 text-sm placeholder:text-gray-500 focus:border-white focus:outline-none"
          />
        </div>

        {error ? (
          <CenteredMessage>{error}</CenteredMessage>
        ) : !snap ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : rows.length === 0 ? (
          <CenteredMessage>No hay clientes con esa búsqueda.</CenteredMessage>
        ) : (
          <ul className="mt-3 space-y-2">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-2 rounded-lg bg-[#112240] p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{r.name || '(sin nombre)'}</p>
                  <p className="truncate text-xs text-gray-400">
                    CC {r.id} · {r.vehicles} {r.vehicles === 1 ? 'moto' : 'motos'} · {r.orders} {r.orders === 1 ? 'misión' : 'misiones'}
                    {r.email && ` · ${r.email}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAction({ kind: 'move', id: r.id })}
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-gray-600 px-2.5 py-2 text-xs hover:bg-white/10"
                >
                  <IdCard className="h-4 w-4" /> Cédula
                </button>
                <button
                  type="button"
                  onClick={() => setAction({ kind: 'delete', id: r.id })}
                  aria-label={`Eliminar el cliente ${r.id}`}
                  className="shrink-0 rounded-md border border-red-400/50 p-2 text-red-300 hover:bg-red-500/20"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>

      {snap && action?.kind === 'move' && <MoveDialog snap={snap} id={action.id} onClose={() => setAction(null)} onDone={done} />}
      {snap && action?.kind === 'delete' && <DeleteDialog snap={snap} id={action.id} onClose={() => setAction(null)} onDone={done} />}
    </div>
  );
}

interface DialogProps {
  snap: ClientSnapshot;
  id: string;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}

function MoveDialog({ snap, id, onClose, onDone }: DialogProps) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = to.trim().replace(/\s+/g, '');
  const name = String(snap.clients.get(id)?.name ?? id);
  const target = snap.clients.get(clean);
  const check = checkClientDelete(snap, id);
  const valid = CLIENT_ID_RE.test(clean) && clean !== id;

  async function run() {
    setBusy(true);
    setError(null);
    try {
      // Se relee justo antes de escribir para no pisar cambios recientes.
      await applyWrites(planClientMove(await readSnapshot(), id, clean));
      await onDone(`${name}: la cédula ${id} pasó a ${clean}.`);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error && !('code' in err) ? err.message : 'No se pudo cambiar. Solo un administrador puede hacerlo.');
      setBusy(false);
    }
  }

  return (
    <Modal onDismiss={busy ? () => undefined : onClose} maxWidthClassName="max-w-md">
      <div className="p-5 text-white">
        <h3 className="text-lg font-bold">Cambiar cédula</h3>
        <p className="mt-1 text-sm text-gray-300">
          {name} · CC {id}
        </p>
        <label className="mt-4 block text-xs text-gray-400" htmlFor="new-id">
          Cédula / NIT correcta
        </label>
        <input
          id="new-id"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          inputMode="numeric"
          autoFocus
          className="mt-1 w-full rounded-md border border-gray-600 bg-black/30 px-3 py-2 text-sm focus:border-white focus:outline-none"
        />
        {clean && !CLIENT_ID_RE.test(clean) && <p className="mt-1 text-xs text-red-300">Solo números, letras, puntos o guiones (3 a 20).</p>}

        {valid && (
          <div className="mt-3 space-y-1 rounded-md bg-black/30 p-3 text-xs text-gray-300">
            <p>
              Pasan a {clean}: {check.vehicles.length} motos, {check.orders.length} misiones y {check.accounts.length} acceso(s) al
              portal.
            </p>
            {target ? (
              <p className="text-amber-200">
                Ya existe un cliente con la cédula {clean} ({String(target.name || 'sin nombre')}). Se unen en una sola ficha: se
                quedan los datos de {name} y lo vacío se completa con lo que tenía {clean}.
              </p>
            ) : (
              <p>La cédula {clean} es nueva.</p>
            )}
            <p>
              La cédula {id} se elimina. Si vuelves a importar desde Access, lo que allá siga con {id} entra como {clean}.
            </p>
          </div>
        )}

        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 text-sm text-gray-400 hover:text-white">
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void run()}
            disabled={!valid || busy}
            className="flex items-center gap-2 rounded-md bg-white px-4 py-2 text-sm font-semibold text-black disabled:opacity-40"
          >
            {busy && <Spinner className="h-4 w-4" />} {target ? 'Unir clientes' : 'Cambiar cédula'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function DeleteDialog({ snap, id, onClose, onDone }: DialogProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = String(snap.clients.get(id)?.name ?? id);
  const check = checkClientDelete(snap, id);
  const blocked = check.orders.length > 0 || check.vehiclesWithOrders.length > 0;

  async function run() {
    setBusy(true);
    setError(null);
    try {
      await applyWrites(planClientDelete(await readSnapshot(), id));
      await onDone(`Cliente ${name} (CC ${id}) eliminado.`);
    } catch (err) {
      console.error(err);
      setError(err instanceof Error && !('code' in err) ? err.message : 'No se pudo eliminar. Solo un administrador puede hacerlo.');
      setBusy(false);
    }
  }

  return (
    <Modal onDismiss={busy ? () => undefined : onClose} maxWidthClassName="max-w-md">
      <div className="p-5 text-white">
        <h3 className="text-lg font-bold">Eliminar cliente</h3>
        <p className="mt-1 text-sm text-gray-300">
          {name} · CC {id}
        </p>

        {blocked ? (
          <div className="mt-3 flex items-start gap-2 rounded-md bg-amber-500/15 p-3 text-xs text-amber-100">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              No se puede eliminar: tiene misiones
              {check.orders.length > 0 && ` (${check.orders.map((n) => `Nº ${n}`).join(', ')})`}
              {check.vehiclesWithOrders.length > 0 && ` o motos con historial (${check.vehiclesWithOrders.join(', ')})`}. Si es
              un duplicado, usa <strong>Cédula</strong> para unirlo con el cliente correcto. Si son pruebas, bórralas primero en
              Configuración → Todas las misiones.
            </p>
          </div>
        ) : (
          <>
            <p className="mt-3 text-sm text-gray-300">
              Se borran para siempre la ficha
              {check.vehicles.length > 0 && `, sus motos (${check.vehicles.join(', ')})`}
              {check.accounts.length > 0 && ` y su acceso al portal (${check.accounts.join(', ')})`}. No se puede deshacer.
            </p>
            <label className="mt-4 block text-xs text-gray-400" htmlFor="delete-confirm">
              Para confirmar, escribe la cédula: <strong className="text-white">{id}</strong>
            </label>
            <input
              id="delete-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoFocus
              className="mt-1 w-full rounded-md border border-gray-600 bg-black/30 px-3 py-2 text-sm focus:border-white focus:outline-none"
            />
          </>
        )}

        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 text-sm text-gray-400 hover:text-white">
            {blocked ? 'Cerrar' : 'Cancelar'}
          </button>
          {!blocked && (
            <button
              type="button"
              onClick={() => void run()}
              disabled={typed.trim() !== id || busy}
              className="flex items-center gap-2 rounded-md bg-red-600 px-4 py-2 text-sm font-semibold disabled:opacity-40"
            >
              {busy && <Spinner className="h-4 w-4" />} Eliminar definitivamente
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
