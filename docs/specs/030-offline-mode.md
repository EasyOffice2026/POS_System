# Spec 030: Taking orders when the internet is down (offline mode)

**Status:** Plan, not built. It needs the client's answers to the questions at the end before work starts. The till today does every step on the server (open an order, add a line, pay), so without the internet it stops.

## Goal

When a branch loses the internet, its tills keep taking and charging orders. When the internet is back, the orders go to the server by themselves, with no copy and nothing lost, and the reports count them on the day they were made.

## What already helps

- **The till makes the order's id** (`createOrderRequestSchema`, `id`), so sending the same order twice makes no copy. Website orders, coming with the current release (`feat/integration-keys-screen`), already make a whole order in one request and one transaction (`orders.createWhole`); offline orders can use the same path.
- **Money rules are shared** (`packages/shared`: `toMils`, `applyPromotions`, `pointsEarned`), so the till can price an order the same way as the server.
- **The till keeps its terminal setup** in the browser (`terminal-store.ts`).

## What works offline (first version)

| Works                                                                                 | Does not work until the internet is back                          |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| New takeaway and dine-in orders, with extras and combos, at the menu kept on the till | Delivery orders and website orders                                |
| Changing quantities and removing lines before paying                                  | Voids after sending to the kitchen, refunds (they need a manager) |
| Automatic promotions (not codes)                                                      | Promo codes, customer points, customer lookup                     |
| Paying with cash, or a way to pay typed by hand (KNET on the separate card machine)   | Opening or closing a shift, cash in and out                       |
| The receipt and the kitchen slip printed through the till's own browser print         | The print bridge, kitchen screens and the group dashboard         |
| The person signed in when the internet went down goes on working                      | Signing in another person (see question 4)                        |

## How it works

1. **Kept on the till:** after each load, the till keeps the branch's menu (prices, extras, combos, hours), the brand's settings and ways to pay, and the open shift in the browser's storage (IndexedDB). An offline order is priced from that copy.
2. **Going offline:** when a request cannot reach the server, or the browser says it is offline, the till shows a clear "Offline: orders are kept on this till" bar. New orders are kept on the till, each whole (order, lines, payments, the time it was made).
3. **Coming back:** the till sends each kept order, oldest first, to a new route `POST /api/v1/orders/offline` that makes the whole order in one transaction, the same way as website orders. Sent again, it answers the same and makes no copy. The order counts on the business day of the time it was made, on the branch clock.
4. **Prices:** the till's price wins, because the customer already paid it. If the server would price the order differently (the menu changed meanwhile), the order is kept as charged and marked, and the audit log says so.
5. **The cashier sees** how many orders wait to be sent, and the bar disappears once all are in. An order the server refuses (for example a closed branch) stays on the till with the reason, for a manager.
6. **Safety:** kept orders hold no card numbers and no passwords. Signing out on a till that still has orders to send asks first.

## Work

About two weeks: the storage and the offline bar, local pricing and kept orders, the new route with tests, sending and the waiting list, printing offline, and a test day in a branch with the internet unplugged.

## Questions for the client

1. **Order numbers.** The server gives the numbers (1, 2, 3… per branch and day). Offline, the till does not know the next one. Should offline orders get a till number (for example "A-7"), with the server's number added when they are sent?
2. **The kitchen.** Kitchen screens read from the server, so they stop too. Is a printed slip from the till's own printer enough while offline? (This needs a printer the till's browser can print to; an iPad cannot, see spec 028.)
3. **Ways to pay.** Cash and KNET typed by hand only, or also delivery platforms?
4. **Who can work.** Only the person signed in when the internet went down, or may other staff sign in with their PIN offline? (That needs their PIN check kept on the till.)
5. **How long.** Up to how many hours or orders may a till work offline before it asks for a manager?
