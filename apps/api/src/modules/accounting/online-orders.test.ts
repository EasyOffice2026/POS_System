import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { OnlineOrderResult } from './online-orders';
import { createTestPrisma, resetDatabase, testConfig } from '../../../test/helpers';
import { createMenuWorld, type MenuWorld } from '../../../test/menu-world';
import { as, signIn } from '../../../test/users-world';
import { createPasswordHasher, hashProfiles } from '../../lib/password';
import { syncSystemRoles } from '../../lib/roles';

// Website orders: the website reads the POS menu and sends its orders in with an integration key.
const prisma = createTestPrisma();
const hasher = createPasswordHasher(hashProfiles.fast);
const app = createApp({ prisma, config: testConfig({ AUTH_RATE_LIMIT_MAX: '1000' }) });

let world: MenuWorld;
let key: string;

beforeAll(() => syncSystemRoles(prisma));
afterAll(() => prisma.$disconnect());
beforeEach(async () => {
  await resetDatabase(prisma);
  world = await createMenuWorld(prisma, hasher);
  await prisma.brand.update({
    where: { id: world.pizza.id },
    data: {
      settings: {
        paymentMethods: [{ key: 'website', name: { en: 'Website', ar: 'الموقع' }, isActive: true }],
      },
    },
  });
  const admin = as(app, await signIn(app, 'admin@x.io'));
  key = (
    (await admin.post('/api/v1/integration-keys', { name: 'website' })).body as { key: string }
  ).key;
});

const auth = () => ({ Authorization: `Bearer ${key}` });
const place = async (body: object) => {
  const res = await request(app).post('/api/v1/accounting/online/orders').set(auth()).send(body);
  return { status: res.status, body: res.body as OnlineOrderResult };
};

const order = (extra: object = {}) => ({
  id: randomUUID(),
  branchId: world.mall.id,
  type: 'takeaway',
  reference: 'W-101',
  customer: { name: 'Sara', phone: '+96551234567' },
  lines: [
    { itemId: world.items.cola.id, quantity: 2 },
    { itemId: world.items.margherita.id, quantity: 1 },
  ],
  ...extra,
});

describe('website orders', () => {
  it('needs an integration key', async () => {
    const res = await request(app).get(`/api/v1/accounting/online/menu?branchId=${world.mall.id}`);
    expect(res.status).toBe(401);
  });

  it('gives the website the branch menu of the POS', async () => {
    const res = await request(app)
      .get(`/api/v1/accounting/online/menu?branchId=${world.mall.id}`)
      .set(auth());
    expect(res.status).toBe(200);
    const items = (res.body as { categories: { items: { id: string }[] }[] }).categories.flatMap(
      (c) => c.items.map((i) => i.id),
    );
    expect(items).toContain(world.items.cola.id);
  });

  it('takes a paid order at POS prices, sends it to the kitchen, and makes no copy on retry', async () => {
    const body = order({ payment: { method: 'website', reference: 'chg_123' } });
    const first = await place(body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ paid: true, total: '30.000' });

    const again = await place(body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: first.body.id, paid: true });

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: body.id },
      include: { lines: true, payments: true },
    });
    expect(row.note).toBe('Website #W-101');
    expect(row.lines).toHaveLength(2);
    expect(row.lines.every((line) => line.status !== 'pending')).toBe(true);
    expect(row.payments.map((p) => [p.method, p.amount.toFixed(3)])).toEqual([
      ['website', '30.000'],
    ]);

    const status = await request(app)
      .get(`/api/v1/accounting/online/orders/${body.id}`)
      .set(auth());
    expect(status.status).toBe(200);
    expect((status.body as OnlineOrderResult).id).toBe(body.id);
  });

  it('adds the delivery charge on top of the food and reports it with the day', async () => {
    await prisma.branch.update({
      where: { id: world.mall.id },
      data: { config: { orderTypes: { dine_in: true, takeaway: true, delivery: true } } },
    });
    const body = order({
      type: 'delivery',
      address: 'Jahra, Block 4',
      deliveryCharge: '0.500',
      payment: { method: 'website' },
    });
    const placed = await place(body);
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ paid: true, total: '30.500' });
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: body.id },
      include: { payments: true },
    });
    expect(row.deliveryCharge.toFixed(3)).toBe('0.500');
    expect(row.payments.map((p) => p.amount.toFixed(3))).toEqual(['30.500']);

    const takeaway = await place(order({ deliveryCharge: '0.500' }));
    expect(takeaway.body.total).toBe('30.000');

    const date = placed.body.businessDate;
    const days = await request(app)
      .get(`/api/v1/accounting/days?from=${date}&to=${date}`)
      .set(auth());
    expect(days.status).toBe(200);
    const mall = (
      days.body as { days: { branchId: string; deliveryCharges: { method: string; amount: string }[] }[] }
    ).days.find((d) => d.branchId === world.mall.id);
    expect(mall?.deliveryCharges).toEqual([
      { method: 'website', name: expect.any(Object) as object, amount: '0.500' },
    ]);
  });

  it('sends an unpaid order to the kitchen and leaves it open for the counter', async () => {
    const body = order();
    const res = await place(body);
    expect(res.status).toBe(201);
    expect(res.body.paid).toBe(false);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: body.id },
      include: { lines: true },
    });
    expect(row.status).toBe('open');
    expect(row.lines.every((line) => line.status !== 'pending')).toBe(true);

    const settled = await request(app)
      .post(`/api/v1/accounting/online/orders/${body.id}/settle`)
      .set(auth())
      .send({ method: 'cash' });
    expect(settled.status).toBe(200);
    expect((settled.body as OnlineOrderResult).paid).toBe(true);
    const payments = await prisma.payment.findMany({ where: { orderId: body.id } });
    expect(payments.map((p) => [p.method, p.amount.toFixed(3)])).toEqual([['cash', '30.000']]);
  });

  it('refuses a way to pay the brand does not take', async () => {
    const res = await place(order({ payment: { method: 'bitcoin' } }));
    expect(res.status).toBe(400);
  });
});
