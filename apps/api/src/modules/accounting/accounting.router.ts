import { type OnlineOrders, onlineOrderSchema, onlineSettleSchema } from './online-orders';
import { type Request, type RequestHandler, Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../../middleware/authorize';
import { errors } from '../../lib/http-errors';
import { parseWith } from '../../lib/validate';
import type { AccountingService } from './accounting.service';

const rangeQuery = z.strictObject({ from: z.iso.date(), to: z.iso.date() });
const idParams = z.object({ id: z.uuid() });
const money = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);
const stockPostBody = z.strictObject({
  key: z.string().trim().min(1).max(200),
  branchId: z.uuid(),
  kind: z.enum(['received', 'transfer_in', 'transfer_out']),
  note: z.string().max(500).optional(),
  lines: z
    .array(z.strictObject({ ingredientId: z.uuid(), quantity: money, unitCost: money.optional() }))
    .min(1)
    .max(500),
});
const signedMoney = z.string().regex(/^-?\d{1,9}(\.\d{1,3})?$/);
const quantity = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,3})?$/)
  .refine((v) => Number(v) > 0);
const ingredientBody = z.strictObject({
  id: z.uuid().optional(),
  brandId: z.uuid(),
  name: z.strictObject({ en: z.string().trim().min(1).max(120), ar: z.string().trim().max(120) }),
  unit: z.enum(['g', 'kg', 'ml', 'l', 'piece']),
  isActive: z.boolean().optional(),
});
const productionBody = z.strictObject({
  key: z.string().trim().min(1).max(200),
  branchId: z.uuid(),
  outputIngredientId: z.uuid(),
  outputQuantity: quantity,
  inputs: z
    .array(z.strictObject({ ingredientId: z.uuid(), quantity }))
    .min(1)
    .max(200),
  note: z.string().max(500).optional(),
});
const revalueBody = z.strictObject({
  key: z.string().trim().min(1).max(200),
  branchId: z.uuid(),
  lines: z
    .array(z.strictObject({ ingredientId: z.uuid(), receivedQuantity: money, amount: signedMoney }))
    .min(1)
    .max(500),
  note: z.string().max(500).optional(),
});
const createKeyBody = z.strictObject({ name: z.string().trim().min(1).max(100) });

// The routes the ERP uses with its integration key (docs/specs/029-erp-link.md). It reads the
// figures, and posts the stock it bought and transferred, since purchases are entered there.
export function createAccountingRouter({
  service,
  stockPosts = false,
  online,
}: {
  service: AccountingService;
  // Only when purchasing is in the ERP may it post stock; otherwise the keys only read.
  stockPosts?: boolean;
  // Website orders, when the website sells the POS menu.
  online?: OnlineOrders;
}): Router {
  const router = Router();

  const authenticateKey: RequestHandler = async (req, res, next) => {
    const [scheme, key] = (req.headers.authorization ?? '').split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !key) throw errors.unauthenticated();
    const integration = await service.authenticate(key);
    if (!integration) throw errors.unauthenticated();
    res.locals.integration = integration;
    next();
  };
  router.use(authenticateKey);

  if (online) {
    const branchQuery = z.object({ branchId: z.uuid() });
    const orderParams = z.object({ id: z.uuid() });
    router.get('/online/menu', async (req, res) => {
      res.json(await online.menu(parseWith(branchQuery, req.query).branchId));
    });
    router.post('/online/orders', async (req, res) => {
      const { order, created } = await online.place(parseWith(onlineOrderSchema, req.body));
      res.status(created ? 201 : 200).json(order);
    });
    router.post('/online/orders/:id/settle', async (req, res) => {
      const { id } = parseWith(orderParams, req.params);
      res.json(await online.settle(id, parseWith(onlineSettleSchema, req.body)));
    });
    router.get('/online/orders/:id', async (req, res) => {
      res.json(await online.get(parseWith(orderParams, req.params).id));
    });
  }

  router.get('/structure', async (_req, res) => {
    res.json(await service.structure());
  });
  router.get('/days', async (req, res) => {
    res.json(await service.days(parseWith(rangeQuery, req.query)));
  });
  router.get('/goods-receipts', async (req, res) => {
    res.json(await service.goodsReceipts(parseWith(rangeQuery, req.query)));
  });
  router.get('/ingredients', async (_req, res) => {
    res.json(await service.ingredients());
  });
  router.get('/stock-on-hand', async (_req, res) => {
    res.json(await service.stockOnHand());
  });
  router.get('/stock-costs', async (req, res) => {
    res.json(await service.stockCosts(parseWith(rangeQuery, req.query)));
  });
  router.get('/stock-movements', async (req, res) => {
    res.json(await service.stockMovements(parseWith(rangeQuery, req.query)));
  });
  router.post('/stock', async (req, res) => {
    if (!stockPosts) {
      throw errors.conflict('PURCHASING_IN_POS', 'Purchases are entered in the POS');
    }
    const result = await service.postStock(parseWith(stockPostBody, req.body));
    res.status(result.duplicate ? 200 : 201).json(result);
  });
  const erpWrites: RequestHandler = (_req, _res, next) => {
    if (!stockPosts) {
      throw errors.conflict('PURCHASING_IN_POS', 'Purchases are entered in the POS');
    }
    next();
  };
  router.get('/recipes', async (_req, res) => {
    res.json(await service.recipes());
  });
  router.post('/ingredients', erpWrites, async (req, res) => {
    res.json(await service.saveIngredient(parseWith(ingredientBody, req.body)));
  });
  router.post('/production', erpWrites, async (req, res) => {
    const result = await service.postProduction(parseWith(productionBody, req.body));
    res.status(result.duplicate ? 200 : 201).json(result);
  });
  router.post('/revalue', erpWrites, async (req, res) => {
    const result = await service.revalue(parseWith(revalueBody, req.body));
    res.status(result.duplicate ? 200 : 201).json(result);
  });
  return router;
}

// Only a group administrator (who sees every brand) makes or revokes the keys.
const requireGroup: RequestHandler = (req, _res, next) => {
  if (req.auth?.scope !== 'GROUP') throw errors.forbidden();
  next();
};
const userOf = (req: Request) => {
  if (!req.auth) throw errors.unauthenticated();
  return req.auth.sub;
};

export function createIntegrationKeysRouter({ service }: { service: AccountingService }): Router {
  const router = Router();
  router.use(requireGroup, requirePermission('brands:write'));

  router.get('/', async (_req, res) => {
    res.json(await service.listKeys());
  });
  router.post('/', async (req, res) => {
    const { name } = parseWith(createKeyBody, req.body);
    res.status(201).json(await service.createKey(name, userOf(req)));
  });
  router.delete('/:id', async (req, res) => {
    const { id } = parseWith(idParams, req.params);
    await service.revokeKey(id);
    res.status(204).end();
  });
  return router;
}
