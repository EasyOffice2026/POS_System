import { randomUUID } from 'node:crypto';
import { closedWeek } from '@pos/shared';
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
      days.body as {
        days: { branchId: string; deliveryCharges: { method: string; amount: string }[] }[];
      }
    ).days.find((d) => d.branchId === world.mall.id);
    expect(mall?.deliveryCharges).toEqual([
      { method: 'website', name: expect.any(Object) as object, amount: '0.500' },
    ]);
  });

  it('gives the same answer when an unpaid delivery order is sent again, with one delivery charge', async () => {
    await prisma.branch.update({
      where: { id: world.mall.id },
      data: { config: { orderTypes: { dine_in: true, takeaway: true, delivery: true } } },
    });
    // Paid at the door: the order stays open in the POS, so the retry finds it still open.
    const body = order({ type: 'delivery', address: 'Jahra, Block 4', deliveryCharge: '0.500' });
    const first = await place(body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ id: body.id, paid: false, total: '30.500' });

    const again = await place(body);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    const third = await place(body);
    expect(third.body).toEqual(first.body);

    const rows = await prisma.order.findMany({
      where: { branchId: world.mall.id },
      include: { lines: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.deliveryCharge.toFixed(3)).toBe('0.500');
    expect(rows[0]?.subtotal.toFixed(3)).toBe('30.000');
    expect(rows[0]?.total.toFixed(3)).toBe('30.500');
    expect(rows[0]?.lines).toHaveLength(2);
    const tickets = await prisma.kitchenTicket.count({ where: { orderId: body.id } });

    // Paid at the door afterwards: the charge is paid once.
    const settled = await request(app)
      .post(`/api/v1/accounting/online/orders/${body.id}/settle`)
      .set(auth())
      .send({ method: 'website' });
    expect(settled.status).toBe(200);
    expect(settled.body).toMatchObject({ paid: true, total: '30.500' });
    const payments = await prisma.payment.findMany({ where: { orderId: body.id } });
    expect(payments.map((p) => p.amount.toFixed(3))).toEqual(['30.500']);

    // Sent again once paid: still the same order, nothing more sent to the kitchen.
    const late = await place(body);
    expect(late.status).toBe(200);
    expect(late.body).toMatchObject({ id: body.id, paid: true, total: '30.500' });
    expect(await prisma.kitchenTicket.count({ where: { orderId: body.id } })).toBe(tickets);
  });

  it('finishes a delivery order that stopped half way, adding the charge once', async () => {
    await prisma.branch.update({
      where: { id: world.mall.id },
      data: { config: { orderTypes: { dine_in: true, takeaway: true, delivery: true } } },
    });
    const body = order({ type: 'delivery', address: 'Jahra, Block 4', deliveryCharge: '0.500' });
    // The first try made the order and one line, then the connection dropped.
    const first = await place({ ...body, lines: body.lines.slice(0, 1) });
    expect(first.body.total).toBe('10.500');
    // ...before its delivery charge was written.
    await prisma.order.update({
      where: { id: body.id },
      data: { deliveryCharge: 0, total: '10.000' },
    });

    const again = await place(body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: body.id, paid: false, total: '30.500' });
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: body.id },
      include: { lines: true },
    });
    expect(row.deliveryCharge.toFixed(3)).toBe('0.500');
    expect(row.lines).toHaveLength(2);
  });

  it('makes one order when the website sends the same order twice at once', async (context) => {
    const [server] = await prisma.$queryRaw<{ version: string }[]>`SELECT version()`;
    // The local WebAssembly database mixes up requests sent in parallel; CI runs real PostgreSQL.
    if (server?.version.toLowerCase().includes('wasm')) context.skip();
    await prisma.branch.update({
      where: { id: world.mall.id },
      data: { config: { orderTypes: { dine_in: true, takeaway: true, delivery: true } } },
    });
    const body = order({ type: 'delivery', address: 'Jahra, Block 4', deliveryCharge: '0.500' });
    const answers = await Promise.all([place(body), place(body)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
    expect(answers.every((a) => a.body.id === body.id && a.body.total === '30.500')).toBe(true);
    const row = await prisma.order.findUniqueOrThrow({
      where: { id: body.id },
      include: { lines: true },
    });
    expect(row.total.toFixed(3)).toBe('30.500');
    expect(row.lines).toHaveLength(2);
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

  it('refuses an order with a dish not on sale at this hour, and leaves nothing behind', async () => {
    // The Margherita is sold on no day at the mall, like a breakfast dish in the evening.
    const manager = as(app, await signIn(app, 'pizza@x.io'));
    const off = await manager.put(
      `/api/v1/menu/items/${world.items.margherita.id}/branch-override`,
      {
        branchId: world.mall.id,
        schedule: closedWeek(),
      },
    );
    expect(off.status).toBe(200);
    const body = order();

    const res = await place(body);

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('ITEM_NOT_AVAILABLE_NOW');
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderLine.count()).toBe(0);
    // The refused order took no number: the next one is still the first of the day.
    expect(await prisma.orderCounter.count()).toBe(0);

    // Without the dish the same order goes in, as the first order of the day.
    const fixed = await place({ ...body, lines: body.lines.slice(0, 1) });
    expect(fixed.status).toBe(201);
    expect(fixed.body).toMatchObject({ id: body.id, number: 1, total: '10.000' });
  });

  it('refuses a way to pay the brand does not take, and leaves nothing behind', async () => {
    // KNET is set up but switched off; bitcoin is not set up at all.
    await prisma.brand.update({
      where: { id: world.pizza.id },
      data: {
        settings: {
          paymentMethods: [
            { key: 'website', name: { en: 'Website', ar: 'الموقع' }, isActive: true },
            { key: 'knet', name: { en: 'KNET', ar: 'كي نت' }, isActive: false },
          ],
        },
      },
    });
    const body = order();

    for (const method of ['bitcoin', 'knet']) {
      const res = await place({ ...body, payment: { method } });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('PAYMENT_METHOD_INVALID');
    }
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.orderLine.count()).toBe(0);
    expect(await prisma.shift.count()).toBe(0);
    expect(await prisma.orderCounter.count()).toBe(0);

    // With a way to pay the brand takes, the same order goes in, as the first of the day.
    const fixed = await place({ ...body, payment: { method: 'website' } });
    expect(fixed.status).toBe(201);
    expect(fixed.body).toMatchObject({ id: body.id, number: 1, paid: true, total: '30.000' });
  });
});
