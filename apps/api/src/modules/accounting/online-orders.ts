import { createHash } from 'node:crypto';
import { type AccessTokenClaims, type BranchMenu, systemRoles } from '@pos/shared';
import type { PrismaClient } from '../../lib/prisma';
import { z } from 'zod';
import { errors } from '../../lib/http-errors';
import type { RequestMeta } from '../../lib/request-meta';
import type { ActorContext } from '../../middleware/authenticate';
import { createScopedClient } from '../../tenancy/scoped-client';
import type { MenuService } from '../menu/menu.service';
import type { OrdersService } from '../orders/orders.service';
import type { ShiftsService } from '../shifts/shifts.service';

// Orders placed on the website, sent in by the website with an integration key. The POS menu is
// the master: the website sells the POS items, and its orders go to the kitchen like any other.
// They are taken by one "Website orders" person per brand, who cannot sign in.

export const onlineOrderSchema = z.strictObject({
  id: z.uuid(),
  branchId: z.uuid(),
  type: z.enum(['takeaway', 'delivery']),
  reference: z.string().trim().min(1).max(40),
  customer: z.strictObject({
    name: z.string().trim().max(80).optional(),
    phone: z.string().trim().min(6).max(20),
  }),
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(150).optional(),
  // The delivery fee the website charged; only on a delivery order.
  deliveryCharge: z
    .string()
    .regex(/^\d{1,4}(\.\d{1,3})?$/, 'DELIVERY_CHARGE_INVALID')
    .optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.uuid(),
        quantity: z.number().int().min(1).max(99),
        modifierIds: z.array(z.uuid()).max(50).default([]),
        note: z.string().trim().max(200).optional(),
      }),
    )
    .min(1)
    .max(100),
  // Paid online; without it the order is paid at the counter or on delivery.
  payment: z
    .strictObject({ method: z.string().min(1).max(40), reference: z.string().max(100).optional() })
    .optional(),
});
export const onlineSettleSchema = z.strictObject({
  method: z.string().min(1).max(40),
  reference: z.string().max(100).optional(),
});
export type OnlineSettleInput = z.infer<typeof onlineSettleSchema>;

export type OnlineOrderInput = z.infer<typeof onlineOrderSchema>;

export interface OnlineOrderResult {
  id: string;
  number: number;
  businessDate: string;
  total: string;
  paid: boolean;
  status: 'received' | 'preparing' | 'ready' | 'done' | 'cancelled';
}

// The same id for the same part of the same order, so a retry makes no copy.
export function stableId(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join(':')).digest('hex');
  const variant = ((parseInt(h[16] ?? '0', 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const META: RequestMeta = { ip: null, userAgent: 'website' };
const ROLE = 'brand_manager';

export function createOnlineOrders({
  prisma,
  orders,
  shifts,
  menu,
}: {
  prisma: PrismaClient;
  orders: OrdersService;
  shifts: ShiftsService;
  menu: MenuService;
}) {
  async function actor(brandId: string): Promise<ActorContext> {
    const email = `website+${brandId}@orders.pos`;
    const role = await prisma.role.findUnique({ where: { key: ROLE } });
    if (!role) throw new Error(`The ${ROLE} role is missing`);
    // Two first orders of a brand at once both find no one: the upsert makes the person once.
    const user =
      (await prisma.user.findUnique({ where: { email } })) ??
      (await prisma.user.upsert({
        where: { email },
        update: {},
        create: { email, name: 'Website orders', brandId, roleId: role.id, passwordHash: null },
      }));
    const permissions = systemRoles.find((r) => r.key === ROLE)?.permissions ?? [];
    const auth: AccessTokenClaims = {
      sub: user.id,
      role: ROLE,
      scope: 'BRAND',
      brandId,
      branchIds: [],
      permissions: [...permissions],
    };
    return { auth, db: createScopedClient(prisma, { scope: 'BRAND', brandId, branchIds: [] }) };
  }

  async function brandOf(branchId: string): Promise<string> {
    const branch = await prisma.branch.findUnique({
      where: { id: branchId },
      select: { brandId: true },
    });
    if (!branch) throw errors.notFound('Branch');
    return branch.brandId;
  }

  async function statusOf(orderId: string): Promise<OnlineOrderResult['status']> {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { status: true },
    });
    if (order?.status === 'voided') return 'cancelled';
    const tickets = await prisma.kitchenTicket.findMany({
      where: { orderId },
      select: { status: true },
    });
    if (tickets.length === 0) return 'received';
    if (tickets.every((t) => t.status === 'done')) return 'done';
    if (tickets.every((t) => t.status === 'ready' || t.status === 'done')) return 'ready';
    if (tickets.some((t) => t.status !== 'new')) return 'preparing';
    return 'received';
  }

  async function result(ctx: ActorContext, orderId: string): Promise<OnlineOrderResult> {
    const order = await orders.get(ctx, orderId);
    return {
      id: order.id,
      number: order.number,
      businessDate: order.businessDate,
      total: order.total,
      paid: order.status === 'paid',
      status: await statusOf(order.id),
    };
  }

  async function payNow(
    ctx: ActorContext,
    orderId: string,
    branchId: string,
    payment: { method: string; reference?: string | undefined },
  ) {
    const shift = await prisma.shift.findFirst({
      where: { branchId, openedById: ctx.auth.sub, status: 'open' },
      select: { id: true },
    });
    if (!shift) await shifts.open(ctx, { branchId, openingCash: '0.000' }, META);
    const current = await orders.get(ctx, orderId);
    await orders.pay(ctx, orderId, {
      tenders: [
        {
          id: stableId(orderId, 'payment'),
          method: payment.method,
          amount: current.total,
          ...(payment.method === 'cash' ? { tendered: current.total } : {}),
          ...(payment.reference ? { reference: payment.reference.slice(0, 40) } : {}),
        },
      ],
    });
  }

  return {
    async menu(branchId: string): Promise<BranchMenu> {
      const ctx = await actor(await brandOf(branchId));
      return JSON.parse(await menu.branchMenu.load(ctx, branchId)) as BranchMenu;
    },

    async place(input: OnlineOrderInput): Promise<{ order: OnlineOrderResult; created: boolean }> {
      const ctx = await actor(await brandOf(input.branchId));
      const note = [`Website #${input.reference}`, input.note].filter(Boolean).join(' — ');
      const lines = input.lines.map((line, index) => ({
        id: stableId(input.id, 'line', String(index)),
        kind: 'item' as const,
        itemId: line.itemId,
        quantity: line.quantity,
        modifierIds: line.modifierIds,
        ...(line.note ? { note: line.note } : {}),
      }));
      // Made whole in one go: a dish not on sale, or a way to pay the brand does not take,
      // refuses the order and leaves nothing behind.
      const { order, created } = await orders.createWhole(
        ctx,
        {
          id: input.id,
          branchId: input.branchId,
          type: input.type,
          note,
          ...(input.type === 'delivery'
            ? {
                delivery: {
                  name: input.customer.name ?? null,
                  phone: input.customer.phone,
                  address: input.address ?? '',
                  note: null,
                },
              }
            : {}),
        },
        lines,
        { deliveryCharge: input.deliveryCharge, payWith: input.payment?.method },
      );
      if (order.status !== 'open') return { order: await result(ctx, order.id), created: false };
      if (!created) {
        // Sent again, the order is still open until it is paid at the door, or an older order
        // stopped half way: what is missing goes on, and the charge and each line only once.
        if (input.type === 'delivery' && input.deliveryCharge) {
          await orders.setDeliveryCharge(ctx, order.id, input.deliveryCharge);
        }
        for (const line of lines) await orders.addLine(ctx, order.id, line);
      }
      try {
        await orders.setCustomer(
          ctx,
          order.id,
          { phone: input.customer.phone, name: input.customer.name },
          META,
        );
      } catch {
        // A phone the POS cannot read keeps the order; the number is on the delivery details.
      }

      if (input.payment) {
        await payNow(ctx, order.id, input.branchId, input.payment);
      } else {
        await orders.send(ctx, order.id).catch((error: unknown) => {
          if ((error as { code?: string }).code !== 'NOTHING_TO_SEND') throw error;
        });
      }
      return { order: await result(ctx, order.id), created };
    },

    // Paid at the door or the counter, once the order is handed over.
    async settle(id: string, payment: OnlineSettleInput): Promise<OnlineOrderResult> {
      const row = await prisma.order.findUnique({
        where: { id },
        select: { brandId: true, branchId: true, status: true },
      });
      if (!row) throw errors.notFound('Order');
      const ctx = await actor(row.brandId);
      if (row.status === 'open') await payNow(ctx, id, row.branchId, payment);
      return result(ctx, id);
    },

    async get(id: string): Promise<OnlineOrderResult> {
      const row = await prisma.order.findUnique({ where: { id }, select: { brandId: true } });
      if (!row) throw errors.notFound('Order');
      return result(await actor(row.brandId), id);
    },
  };
}

export type OnlineOrders = ReturnType<typeof createOnlineOrders>;
