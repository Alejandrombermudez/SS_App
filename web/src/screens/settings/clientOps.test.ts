import { describe, expect, it } from 'vitest';
import { buildPlan, type AccessExport } from './importPlan';
import { planClientMove, resolveAlias, type ClientSnapshot } from './clientOps';

const snap = (): ClientSnapshot => ({
  clients: new Map([
    ['1000123456', { name: 'ALEJANDRO BERMUDEZ', phone: '323', email: 'a@gmail.com', legacy: 1 }],
    ['1013682600', { name: 'Alejandro', phone: '', city: 'Bogotá' }],
  ]),
  vehicles: new Map([['CBZ51H', { client_id: '1000123456' }]]),
  orders: new Map([
    ['19', { client_id: '1000123456' }],
    ['20', { client_id: 'otro' }],
  ]),
  accounts: new Map([['a@gmail.com', { client_id: '1000123456' }]]),
  aliases: { '999': '1000123456' },
});

describe('cambiar cédula', () => {
  it('une las fichas: gana la que tiene los datos y lo vacío se completa', () => {
    const w = planClientMove(snap(), '1000123456', '1013682600');
    expect(w[0]).toEqual({
      collection: 'clients',
      id: '1013682600',
      merge: true,
      data: { name: 'ALEJANDRO BERMUDEZ', phone: '323', email: 'a@gmail.com', city: 'Bogotá' },
    });
    expect(w.filter((x) => x.collection === 'orders').map((x) => x.id)).toEqual(['19']);
    expect(w.find((x) => x.collection === 'settings')!.data).toEqual({ map: { '999': '1013682600', '1000123456': '1013682600' } });
    expect(w.at(-1)).toEqual({ collection: 'clients', id: '1000123456', data: null });
  });

  it('rechaza cédulas inválidas o iguales', () => {
    expect(() => planClientMove(snap(), '1000123456', '1000123456')).toThrow();
    expect(() => planClientMove(snap(), '1000123456', 'a b/')).toThrow();
    expect(() => planClientMove(snap(), 'nope', '123456')).toThrow();
  });

  it('la importación de Access usa la cédula corregida', () => {
    expect(resolveAlias({ a: 'b', b: 'c' }, 'a')).toBe('c');
    const exp = {
      clients: [{ id: '1000123456', name: 'ALEJANDRO BERMUDEZ', email: 'a@gmail.com' }],
      vehicles: [{ plate: 'CBZ51H', client_id: '1000123456', km: '' }],
      services: [],
      orders: [],
      professions: [],
    } as unknown as AccessExport;
    const empty = new Map();
    const plan = buildPlan(
      exp,
      { clients: empty, vehicles: empty, services: empty, orders: empty, professions: new Set(), clientAccounts: empty, counter: 0 },
      { clientAliases: { '1000123456': '1013682600' } },
    );
    expect(plan.clients.map((c) => c.id)).toEqual(['1013682600']);
    expect(plan.vehicles[0].data.client_id).toBe('1013682600');
    expect(plan.client_accounts[0].data).toEqual({ client_id: '1013682600' });
  });
});
