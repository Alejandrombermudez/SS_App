import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALIASES_DOC, planClientDelete, planClientMove, type ClientSnapshot } from '../web/src/screens/settings/clientOps';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';

const OWNER = 'alejucha@gmail.com';
const STAFF = 'mecanico@gmail.com';
const OTHER_ADMIN = 'jefe@gmail.com';
const STRANGER = 'curioso@gmail.com';
const CLIENT = 'cliente@gmail.com';

let env: RulesTestEnvironment;

function dbAs(email: string, verified = true): Firestore {
  return env.authenticatedContext(email.replace(/[^a-z]/g, ''), { email, email_verified: verified }).firestore() as unknown as Firestore;
}
const anon = () => env.unauthenticatedContext().firestore() as unknown as Firestore;

function order(number: number, by: string, extra: Record<string, unknown> = {}) {
  return {
    number,
    status: 'Cotización',
    vehicle_plate: 'ABC12D',
    client_id: '1000',
    service_type: 'Especifico',
    entry_date: '2026-09-25',
    exit_date: '',
    km: 1200,
    initial_notes: '',
    final_notes: '',
    discount_pct: 10,
    services: [{ item_code: '8001', section: 'Motor', description: 'x', quantity: 1, price: 100000, total: 100000 }],
    parts: [],
    subtotal: 100000,
    discount: 10000,
    services_total: 90000,
    parts_total: 0,
    total: 90000,
    vehicle_category: 'BAJO',
    created_at: serverTimestamp(),
    created_by: by,
    updated_at: serverTimestamp(),
    updated_by: by,
    deleted: false,
    ...extra,
  };
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-ss-app',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', STAFF), { role: 'staff' });
    await setDoc(doc(db, 'users', OTHER_ADMIN), { role: 'admin' });
    await setDoc(doc(db, 'clients', '1000'), { name: 'Cliente', phone: '300', legacy_field: 42 });
    await setDoc(doc(db, 'vehicles', 'ABC12D'), { brand: 'Yamaha', client_id: '1000' });
    await setDoc(doc(db, 'services', '8001'), { item_code: '8001', price: 100000, cost_type: 'Fijo' });
    await setDoc(doc(db, 'counters', 'orders'), { last: 127 });
    await setDoc(doc(db, 'orders', '127'), { number: 127, created_by: OWNER, client_id: '1000', deleted: false });
    // Otro cliente, con su moto y su misión.
    await setDoc(doc(db, 'clients', '2000'), { name: 'Otro cliente' });
    await setDoc(doc(db, 'vehicles', 'OTR99X'), { brand: 'AKT', client_id: '2000' });
    await setDoc(doc(db, 'orders', '126'), { number: 126, created_by: OWNER, client_id: '2000', deleted: false });
    // El cliente 1000 entra al portal con su Gmail.
    await setDoc(doc(db, 'client_accounts', CLIENT), { client_id: '1000' });
    await setDoc(doc(db, 'settings', 'business'), { name: 'SS' });
  });
});

describe('acceso', () => {
  it('sin sesión no lee nada', async () => {
    await assertFails(getDoc(doc(anon(), 'clients', '1000')));
    await assertFails(getDoc(doc(anon(), 'orders', '127')));
  });

  it('una cuenta de Google cualquiera no lee datos del taller', async () => {
    const db = dbAs(STRANGER);
    await assertFails(getDoc(doc(db, 'clients', '1000')));
    await assertFails(getDoc(doc(db, 'services', '8001')));
    await assertFails(getDoc(doc(db, 'orders', '127')));
    await assertFails(setDoc(doc(db, 'clients', '2000'), { name: 'x' }));
  });

  it('una cuenta sin rol puede consultar su propio doc de users (para saber que no tiene acceso)', async () => {
    await assertSucceeds(getDoc(doc(dbAs(STRANGER), 'users', STRANGER)));
    await assertFails(getDoc(doc(dbAs(STRANGER), 'users', STAFF)));
  });

  it('el dueño con correo no verificado no entra', async () => {
    await assertFails(getDoc(doc(dbAs(OWNER, false), 'clients', '1000')));
  });

  it('dueño, admin y personal leen', async () => {
    for (const email of [OWNER, OTHER_ADMIN, STAFF]) {
      await assertSucceeds(getDoc(doc(dbAs(email), 'clients', '1000')));
      await assertSucceeds(getDoc(doc(dbAs(email), 'orders', '127')));
    }
  });
});

describe('portal de clientes', () => {
  it('el cliente lee su ficha, sus motos y sus misiones', async () => {
    const db = dbAs(CLIENT);
    await assertSucceeds(getDoc(doc(db, 'clients', '1000')));
    await assertSucceeds(getDoc(doc(db, 'vehicles', 'ABC12D')));
    await assertSucceeds(getDoc(doc(db, 'orders', '127')));
    await assertSucceeds(getDocs(query(collection(db, 'vehicles'), where('client_id', '==', '1000'))));
    await assertSucceeds(getDocs(query(collection(db, 'orders'), where('client_id', '==', '1000'), where('deleted', '==', false))));
    await assertSucceeds(getDoc(doc(db, 'settings', 'business')));
    await assertSucceeds(getDoc(doc(db, 'client_accounts', CLIENT)));
  });

  it('no ve nada de otros clientes ni el catálogo', async () => {
    const db = dbAs(CLIENT);
    await assertFails(getDoc(doc(db, 'clients', '2000')));
    await assertFails(getDoc(doc(db, 'vehicles', 'OTR99X')));
    await assertFails(getDoc(doc(db, 'orders', '126')));
    await assertFails(getDocs(query(collection(db, 'orders'), where('client_id', '==', '2000'), where('deleted', '==', false))));
    await assertFails(getDocs(collection(db, 'orders')));
    await assertFails(getDocs(collection(db, 'clients')));
    await assertFails(getDoc(doc(db, 'services', '8001')));
    await assertFails(getDoc(doc(db, 'client_accounts', 'otro@gmail.com')));
  });

  it('el cliente no puede escribir nada, ni enlazarse a otra cédula', async () => {
    const db = dbAs(CLIENT);
    await assertFails(setDoc(doc(db, 'clients', '1000'), { phone: '1' }, { merge: true }));
    await assertFails(updateDoc(doc(db, 'orders', '127'), { total: 0 }));
    await assertFails(setDoc(doc(db, 'client_accounts', CLIENT), { client_id: '2000' }));
    await assertFails(setDoc(doc(db, 'settings', 'business'), { name: 'x' }));
  });

  it('el personal enlaza correos solo a clientes que existen', async () => {
    await assertSucceeds(setDoc(doc(dbAs(OWNER), 'client_accounts', 'nuevo@gmail.com'), { client_id: '2000' }));
    await assertFails(setDoc(doc(dbAs(OWNER), 'client_accounts', 'x@gmail.com'), { client_id: '9999' }));
    await assertFails(setDoc(doc(dbAs(OWNER), 'client_accounts', 'X@gmail.com'), { client_id: '2000' }));
  });
});

describe('traslado de motos: el historial sigue a la moto', () => {
  // La moto OTR99X (del cliente 2000, con la misión 126) se traslada al cliente 1000.
  async function transfer() {
    await assertSucceeds(
      updateDoc(doc(dbAs(STAFF), 'vehicles', 'OTR99X'), {
        client_id: '1000',
        transfers: [{ from: '2000', to: '1000', date: '2026-11-06', by: STAFF }],
      }),
    );
  }
  const byPlate = (db: Firestore, plate: string) =>
    getDocs(query(collection(db, 'orders'), where('vehicle_plate', '==', plate), where('deleted', '==', false)));

  it('antes del traslado, el cliente no ve la moto ni sus misiones', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'orders', '126'), { number: 126, client_id: '2000', vehicle_plate: 'OTR99X', deleted: false });
    });
    await assertFails(byPlate(dbAs(CLIENT), 'OTR99X'));
    await assertFails(getDoc(doc(dbAs(CLIENT), 'orders', '126')));
  });

  it('después del traslado, el nuevo dueño ve todo el historial de la moto', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'orders', '126'), { number: 126, client_id: '2000', vehicle_plate: 'OTR99X', deleted: false });
    });
    await transfer();
    await assertSucceeds(getDoc(doc(dbAs(CLIENT), 'vehicles', 'OTR99X')));
    await assertSucceeds(byPlate(dbAs(CLIENT), 'OTR99X'));
    await assertSucceeds(getDoc(doc(dbAs(CLIENT), 'orders', '126')));
    // Pero no puede leer los datos personales del dueño anterior.
    await assertFails(getDoc(doc(dbAs(CLIENT), 'clients', '2000')));
  });

  it('el dueño anterior conserva sus facturas, y nadie ve motos ajenas por placa', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'orders', '126'), { number: 126, client_id: '2000', vehicle_plate: 'OTR99X', deleted: false });
      await setDoc(doc(db, 'client_accounts', 'otro@gmail.com'), { client_id: '2000' });
    });
    await transfer();
    const previous = dbAs('otro@gmail.com');
    await assertSucceeds(getDocs(query(collection(previous, 'orders'), where('client_id', '==', '2000'), where('deleted', '==', false))));
    await assertFails(byPlate(previous, 'OTR99X'));
    await assertFails(byPlate(dbAs(CLIENT), 'ZZZ99Z'));
  });
});

describe('personal (users)', () => {
  it('solo los admins agregan personal', async () => {
    await assertSucceeds(setDoc(doc(dbAs(OWNER), 'users', 'nuevo@gmail.com'), { role: 'staff' }));
    await assertSucceeds(setDoc(doc(dbAs(OTHER_ADMIN), 'users', 'otro@gmail.com'), { role: 'admin' }));
    await assertFails(setDoc(doc(dbAs(STAFF), 'users', 'amigo@gmail.com'), { role: 'staff' }));
  });

  it('el personal no puede subirse a admin', async () => {
    await assertFails(setDoc(doc(dbAs(STAFF), 'users', STAFF), { role: 'admin' }));
  });

  it('rechaza roles inventados y correos con mayúsculas', async () => {
    await assertFails(setDoc(doc(dbAs(OWNER), 'users', 'x@gmail.com'), { role: 'superuser' }));
    await assertFails(setDoc(doc(dbAs(OWNER), 'users', 'X@gmail.com'), { role: 'staff' }));
  });
});

describe('clientes y vehículos', () => {
  it('el personal crea y edita clientes', async () => {
    const db = dbAs(STAFF);
    await assertSucceeds(setDoc(doc(db, 'clients', '2000'), { name: 'Nuevo', phone: '301', instagram: '@x' }));
    await assertSucceeds(setDoc(doc(db, 'clients', '1000'), { phone: '302' }, { merge: true }));
  });

  it('no deja agregar campos desconocidos ni tipos incorrectos', async () => {
    const db = dbAs(STAFF);
    await assertFails(setDoc(doc(db, 'clients', '1000'), { is_admin: true }, { merge: true }));
    await assertFails(setDoc(doc(db, 'clients', '1000'), { phone: 300 }, { merge: true }));
  });

  it('solo los admins borran clientes y vehículos', async () => {
    await assertFails(deleteDoc(doc(dbAs(STAFF), 'clients', '1000')));
    await assertFails(deleteDoc(doc(dbAs(STAFF), 'vehicles', 'ABC12D')));
    await assertSucceeds(deleteDoc(doc(dbAs(OWNER), 'vehicles', 'ABC12D')));
  });

  it('valida la placa al crear y la categoría', async () => {
    const db = dbAs(STAFF);
    await assertSucceeds(setDoc(doc(db, 'vehicles', 'XYZ98A'), { brand: 'AKT', category: 'BAJO', client_id: '1000' }));
    await assertFails(setDoc(doc(db, 'vehicles', 'xyz 98a'), { brand: 'AKT' }));
    await assertFails(updateDoc(doc(db, 'vehicles', 'ABC12D'), { category: 'SUPER' }));
  });
});

describe('catálogo y configuración', () => {
  it('solo los admins cambian precios de servicios', async () => {
    await assertFails(updateDoc(doc(dbAs(STAFF), 'services', '8001'), { price: 1 }));
    await assertSucceeds(updateDoc(doc(dbAs(OWNER), 'services', '8001'), { price: 120000 }));
    await assertFails(updateDoc(doc(dbAs(OWNER), 'services', '8001'), { price: -5 }));
  });

  it('solo los admins cambian los datos de la factura', async () => {
    await assertSucceeds(getDoc(doc(dbAs(STAFF), 'settings', 'business')));
    await assertFails(setDoc(doc(dbAs(STAFF), 'settings', 'business'), { name: 'x' }));
    await assertSucceeds(setDoc(doc(dbAs(OWNER), 'settings', 'business'), { name: 'SS' }));
  });

  it('el personal agrega profesiones pero no las borra', async () => {
    await assertSucceeds(setDoc(doc(dbAs(STAFF), 'professions', 'p1'), { name: 'Ingeniero' }));
    await assertFails(deleteDoc(doc(dbAs(STAFF), 'professions', 'p1')));
  });
});

describe('misiones (órdenes y cotizaciones)', () => {
  async function createNext(db: Firestore, by: string, extra: Record<string, unknown> = {}) {
    return runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', 'orders');
      const last = (await tx.get(counterRef)).data()!.last as number;
      const next = last + 1;
      tx.update(counterRef, { last: next });
      tx.set(doc(db, 'orders', String(next)), order(next, by, extra));
      return next;
    });
  }

  it('el personal crea la siguiente misión incrementando el contador', async () => {
    await assertSucceeds(createNext(dbAs(STAFF), STAFF));
  });

  it('el personal no puede crear un número sin mover el contador ni saltarse números', async () => {
    const db = dbAs(STAFF);
    await assertFails(setDoc(doc(db, 'orders', '128'), order(128, STAFF)));
    const batch = writeBatch(db);
    batch.update(doc(db, 'counters', 'orders'), { last: 130 });
    batch.set(doc(db, 'orders', '130'), order(130, STAFF));
    await assertFails(batch.commit());
  });

  it('nadie puede firmar como otra persona', async () => {
    await assertFails(createNext(dbAs(STAFF), OWNER));
  });

  it('una creación no puede pisar una misión existente', async () => {
    await assertFails(setDoc(doc(dbAs(STAFF), 'orders', '127'), order(127, STAFF)));
  });

  it('rechaza totales que no cuadran, estados y tipos inventados', async () => {
    await assertFails(createNext(dbAs(STAFF), STAFF, { total: 1 }));
    await assertFails(createNext(dbAs(STAFF), STAFF, { status: 'Pagada' }));
    await assertFails(createNext(dbAs(STAFF), STAFF, { service_type: 'Premium' }));
    await assertFails(createNext(dbAs(STAFF), STAFF, { discount_pct: 150 }));
  });

  it('el personal edita pero no cambia número ni autor, y no borra', async () => {
    const staff = dbAs(STAFF);
    const n = await createNext(staff, STAFF);
    const ref = doc(staff, 'orders', String(n));
    await assertSucceeds(updateDoc(ref, { status: 'Orden de Servicio', updated_by: STAFF, updated_at: serverTimestamp() }));
    await assertFails(updateDoc(ref, { number: 999, updated_by: STAFF, updated_at: serverTimestamp() }));
    await assertFails(updateDoc(ref, { created_by: OWNER, updated_by: STAFF, updated_at: serverTimestamp() }));
    await assertFails(deleteDoc(ref));
    // Otro miembro del personal puede seguir la misión, firmando con su propio correo.
    await assertSucceeds(updateDoc(doc(dbAs(OWNER), 'orders', String(n)), { km: 5000, updated_by: OWNER, updated_at: serverTimestamp() }));
  });

  it('el enlace de fotos solo admite carpetas de Google Drive', async () => {
    const db = dbAs(STAFF);
    const n = await createNext(db, STAFF);
    const ref = doc(db, 'orders', String(n));
    const edit = (photos_url: string) => updateDoc(ref, { photos_url, updated_by: STAFF, updated_at: serverTimestamp() });
    await assertSucceeds(edit('https://drive.google.com/drive/folders/1mAI9MbtMiB05Nm_A1IbcDSWf062Et2uG'));
    await assertSucceeds(edit(''));
    await assertFails(edit('https://evil.example.com/drive.google.com/x'));
    await assertFails(edit('http://drive.google.com/drive/folders/abc'));
    await assertFails(edit('https://drive-google.com/drive/folders/abc'));
  });

  describe('eliminar y reabrir', () => {
    const del = (by: string, reason: unknown = 'Cliente no aceptó la cotización') => ({
      deleted: true,
      deleted_reason: reason,
      deleted_by: by,
      deleted_at: serverTimestamp(),
      updated_by: by,
      updated_at: serverTimestamp(),
    });

    it('se elimina con razón obligatoria; sin razón o con razón corta se rechaza', async () => {
      const db = dbAs(STAFF);
      const n = await createNext(db, STAFF);
      const ref = doc(db, 'orders', String(n));
      await assertFails(updateDoc(ref, del(STAFF, '')));
      await assertFails(updateDoc(ref, del(STAFF, '   ')));
      await assertFails(updateDoc(ref, del(STAFF, 'no')));
      await assertFails(updateDoc(ref, { ...del(STAFF), deleted_by: OWNER }));
      await assertSucceeds(updateDoc(ref, del(STAFF)));
    });

    it('una misión eliminada solo se puede reabrir: no se edita ni se borra', async () => {
      const db = dbAs(STAFF);
      const n = await createNext(db, STAFF);
      const ref = doc(db, 'orders', String(n));
      await assertSucceeds(updateDoc(ref, del(STAFF)));
      await assertFails(updateDoc(ref, { km: 99, updated_by: STAFF, updated_at: serverTimestamp() }));
      await assertFails(deleteDoc(doc(dbAs(STAFF), 'orders', String(n))));
      await assertSucceeds(updateDoc(doc(dbAs(OWNER), 'orders', String(n)), { deleted: false, updated_by: OWNER, updated_at: serverTimestamp() }));
      await assertSucceeds(updateDoc(ref, { km: 99, updated_by: STAFF, updated_at: serverTimestamp() }));
    });

    it('el cliente no ve las misiones eliminadas', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'orders', '125'), { number: 125, client_id: '1000', deleted: true });
      });
      const c = dbAs(CLIENT);
      await assertFails(getDoc(doc(c, 'orders', '125')));
      await assertSucceeds(getDocs(query(collection(c, 'orders'), where('client_id', '==', '1000'), where('deleted', '==', false))));
      await assertFails(getDocs(query(collection(c, 'orders'), where('client_id', '==', '1000'))));
    });
  });

  it('solo un administrador borra definitivamente una misión', async () => {
    await assertFails(deleteDoc(doc(dbAs(STAFF), 'orders', '127')));
    await assertFails(deleteDoc(doc(dbAs(CLIENT), 'orders', '127')));
    await assertSucceeds(deleteDoc(doc(dbAs(OTHER_ADMIN), 'orders', '127')));
  });

  it('los admins migran números arbitrarios y ajustan el contador', async () => {
    const db = dbAs(OWNER);
    await assertSucceeds(setDoc(doc(db, 'orders', '16'), order(16, OWNER, { source: 'access' })));
    await assertSucceeds(setDoc(doc(db, 'counters', 'orders'), { last: 200 }));
    await assertFails(setDoc(doc(dbAs(STAFF), 'counters', 'orders'), { last: 500 }));
  });

  it('el id del documento debe ser el número', async () => {
    await assertFails(setDoc(doc(dbAs(OWNER), 'orders', 'abc'), order(20, OWNER)));
  });
});

describe('administración de clientes: cambiar cédula y eliminar', () => {
  async function snapshot(db: Firestore): Promise<ClientSnapshot> {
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
  async function apply(db: Firestore, writes: ReturnType<typeof planClientMove>) {
    const batch = writeBatch(db);
    for (const w of writes) {
      const ref = doc(db, w.collection, w.id);
      if (w.data === null) batch.delete(ref);
      else batch.set(ref, w.data, { merge: !!w.merge });
    }
    await batch.commit();
  }

  it('el admin pasa todo a la cédula correcta (incluso misiones eliminadas) y la vieja desaparece', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'orders', '120'), { number: 120, client_id: '1000', deleted: true, deleted_by: STAFF });
      await setDoc(doc(d, 'vehicles', 'OTR99X'), { brand: 'AKT', client_id: '2000', transfers: [{ from: '1000', to: '2000', date: '2026-01-01', by: OWNER }] });
      await setDoc(doc(d, 'clients', '1013'), { name: '', phone: '311' });
    });
    const db = dbAs(OWNER);
    await assertSucceeds(apply(db, planClientMove(await snapshot(db), '1000', '1013')));
    const after = await snapshot(db);
    expect(after.clients.has('1000')).toBe(false);
    expect(after.clients.get('1013')).toMatchObject({ name: 'Cliente', phone: '300' });
    expect(after.vehicles.get('ABC12D')!.client_id).toBe('1013');
    expect(after.vehicles.get('OTR99X')!.transfers).toEqual([{ from: '1013', to: '2000', date: '2026-01-01', by: OWNER }]);
    expect(after.orders.get('127')!.client_id).toBe('1013');
    expect(after.orders.get('120')!.client_id).toBe('1013');
    expect(after.accounts.get(CLIENT)!.client_id).toBe('1013');
    expect(after.aliases).toEqual({ '1000': '1013' });
    // El cliente sigue viendo su moto y sus misiones con la cédula nueva.
    await assertSucceeds(getDoc(doc(dbAs(CLIENT), 'vehicles', 'ABC12D')));
  });

  it('el personal no puede cambiar el cliente de una misión fuera de la edición normal', async () => {
    await assertFails(updateDoc(doc(dbAs(STAFF), 'orders', '127'), { client_id: '2000' }));
    await assertFails(updateDoc(doc(dbAs(OWNER), 'orders', '127'), { client_id: '2000', km: 5 }));
    await assertSucceeds(updateDoc(doc(dbAs(OWNER), 'orders', '127'), { client_id: '2000' }));
  });

  it('eliminar: se bloquea si hay misiones; sin misiones borra cliente, motos y acceso', async () => {
    const db = dbAs(OWNER);
    expect(() => planClientDelete({ clients: new Map(), vehicles: new Map(), orders: new Map([['1', { client_id: '1000' }]]), accounts: new Map(), aliases: {} }, '1000')).toThrow();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      await setDoc(doc(d, 'clients', '3000'), { name: 'Prueba' });
      await setDoc(doc(d, 'vehicles', 'PRB11A'), { brand: 'X', client_id: '3000' });
      await setDoc(doc(d, 'client_accounts', 'prueba@gmail.com'), { client_id: '3000' });
    });
    await assertFails(apply(dbAs(STAFF), planClientDelete(await snapshot(db), '3000')));
    await assertSucceeds(apply(db, planClientDelete(await snapshot(db), '3000')));
    const after = await snapshot(db);
    expect(after.clients.has('3000') || after.vehicles.has('PRB11A') || after.accounts.has('prueba@gmail.com')).toBe(false);
  });
});
