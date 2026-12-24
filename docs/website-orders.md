# Website orders

How an order placed on the restaurant's website reaches the POS kitchen, how to set it up, and what to check when an order does not arrive. It is written for the person who sets up the link and looks after it.

## How it works

The POS menu is the master. The website reads the menu of each branch from the POS, sells those items at the POS prices, and sends every order straight to the POS. There the order goes to the kitchen like an order taken at the till: on the kitchen screen or slip, with its number for the day.

```
guest --> website --(integration key)--> POS API --> kitchen screen / slip
                  <--- order number and kitchen status ---
```

- **Who takes the order.** Each brand has a hidden person called "Website orders" who takes its website orders. The POS makes this person by itself on the first order. Nobody can sign in as them: they have no password.
- **Paid online.** The order is paid in the POS at once, with the pay method the website sends. For this the POS opens a shift for "Website orders" in that branch, with 0.000 opening cash. Website payments therefore never land in a cashier's drawer.
- **Paid at the door or the counter.** The order goes to the kitchen and stays open in the POS. When the guest pays, the website settles the order, naming the pay method (cash or card).
- **Sent twice.** The website gives every order its own id. If it sends the same order again, after a timeout or because staff press retry, the POS answers with the same order. There is no second copy, nothing more goes to the kitchen and no second delivery charge is added. A first answer is `201`, a repeat is `200`, and both carry the same order.
- **Following the order.** The website asks the POS for the order's status: `received`, `preparing`, `ready`, `done` or `cancelled` (voided in the POS). It also gets `paid: true` or `false`.

The routes the website uses, all with `Authorization: Bearer <integration key>`:

| Route                                              | What it does                                                    |
| -------------------------------------------------- | --------------------------------------------------------------- |
| `GET /api/v1/accounting/online/menu?branchId=…`    | The branch's menu as the till sees it: items, prices, modifiers |
| `POST /api/v1/accounting/online/orders`            | Places an order                                                 |
| `POST /api/v1/accounting/online/orders/:id/settle` | Pays an open order at the door or the counter                   |
| `GET /api/v1/accounting/online/orders/:id`         | The order's number, total, paid and kitchen status              |

The website's own side of the link (its menu copy, sending orders, following them) is in the website project (EasyOffice2026/Mudawwrah-website, branch `devin/1796640778-pos-master`, not yet live). Without its POS settings the website keeps sending orders to Foodics as before.

## Setting it up

Do these steps in this order, at a quiet hour, starting with one branch.

1. **Release the POS side first.** This needs migration `20261207120000_delivery_charge`, plus the three ERP-link migrations if they are not there yet. Run `npm run db:check`. If migrations are missing, run `npm run db:deploy`, then check again. See `docs/deployment.md`.
2. **Let the branch take the order types.** In the POS, open **Settings**, section **Order types**, and for the branch switch on **Takeaway** and **Delivery**, whichever the website sells. A branch refuses an order type it has switched off.
3. **Check the ways to pay.** In **Settings**, section **Ways to pay**, the brand needs an active way to pay for each key the website sends. The website sends a key, never a name, and the POS refuses a key it does not know. With the website as it is now:
   - `website`: paid online. Add it.
   - `cash`: paid in cash at the door or the counter. It is always there.
   - `knet`: paid by card at the door (KNET, card or Apple Pay on the website). Add it if the brand does not have it.

   Give each one exactly that key, and a name in both languages for the reports.

4. **Make an integration key.** Sign in as a group administrator and open **Integration keys** (under Business). Make a key named after the system, for example `Website`. Copy it at once: it is shown only once, and the POS keeps only a fingerprint of it.
5. **Put the key in the website.** On the website's server (Render), set `POS_API_URL` to the POS address (for example `https://pos.nexerakw.com`) and `POS_API_KEY` to the key. Then map each website branch (pickup location) to its POS branch id.
6. **Expect the menu to change.** On its first menu copy (then every 10 minutes), the website hides every item and category that is not on the POS menu, and shows the POS items instead. Photos and descriptions of the old website items are not carried over. Agree this with the restaurant first.
7. **Try one order of each kind:** paid online, cash at the door, and a delivery with a fee. Check that each one is on the kitchen screen and in the day's sales. The **Last used** column on the Integration keys page should now show a time.

## Integration keys

- **One key for each system,** for example `Website` and `ERP`. Then each one's **Last used** shows whether that system is talking to the POS, and one can be stopped without stopping the other.
- **The key is shown once.** If it is lost, make a new key, put it in the system, then revoke the old one.
- **Revoke** stops a key at once. The system that used it gets `401` from then on. Revoking cannot be undone: to connect again, make a new key.
- **Only a group administrator** can see, make and revoke keys.
- **The audit log** shows who made or revoked each key, and when (**Integration key made**, **Integration key revoked**). It keeps the key's name, never the key.
- **A key is not tied to a brand.** A website key can place orders for any branch of any brand. Give it only to systems you trust, and revoke it when a system is retired.
- **If a key may have leaked** (pasted in a chat or an email), make a new one, put it in the system, and revoke the old one.

## Delivery charge

- **Sending it.** The website sends the delivery fee it charged the guest in `deliveryCharge`, for example `"0.500"`. It is taken only on a delivery order; on a takeaway order it is ignored.
- **On the bill.** It is paid on top of the food: the total is food, minus any discounts, plus the charge. It is never discounted.
- **Set once.** A repeat of the same order does not add it again, and a repeat with a different fee does not change it.
- **In reports.** The day's figures for accounting show the delivery charges of the day for each branch, by pay method (`deliveryCharges` in `GET /api/v1/accounting/days`). For an order paid in parts, the method used is the one that paid the most.
- **Address.** A delivery order needs the guest's phone and address. Without an address, the POS refuses to send it to the kitchen.

## When an order does not arrive

First look on the website: an order the POS refused keeps the POS's answer in its POS error, and staff can retry it from there. The website does not retry by itself. Then match the answer:

| Answer from the POS                                             | What it means                                                                                                                                              | What to do                                                                                                                                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No answer, or a timeout                                         | The POS is down, or the website has the wrong `POS_API_URL`                                                                                                | Open `https://pos.nexerakw.com/api/v1/health/ready`. If the Supabase project is paused, resume it. Then retry the order: a retry never makes a copy.                    |
| `401`                                                           | The key is wrong, or it was revoked                                                                                                                        | On the Integration keys page, check that the key is not revoked. Make a new one if needed and put it in `POS_API_KEY`.                                                  |
| `400`, details `PAYMENT_METHOD_INVALID`                         | An order paid online, but the brand has no active way to pay with the key the website sent. The order waits in the POS, unpaid and not yet in the kitchen. | Add or switch on that way to pay (step 3), then retry the order: it is paid and goes to the kitchen.                                                                    |
| `400`, details `ITEM_NOT_AVAILABLE` or `ITEM_NOT_AVAILABLE_NOW` | The item is no longer on the branch's menu, or not sold at this hour                                                                                       | Check the item in the POS menu. Wait for the website's next menu copy (10 minutes). The whole order is refused: nothing is left in the POS and no order number is used. |
| `404`, `NOT_FOUND`                                              | The website's branch is mapped to a POS branch id that does not exist                                                                                      | Fix the branch mapping on the website (step 5).                                                                                                                         |
| `403`, `BRANCH_INACTIVE`                                        | The branch or its brand is switched off in the POS                                                                                                         | Switch it on, or take the branch off the website.                                                                                                                       |
| `409`, `ORDER_TYPE_NOT_OFFERED`                                 | The branch does not take takeaway or delivery                                                                                                              | Switch the order type on (step 2).                                                                                                                                      |
| `409`, `DELIVERY_DETAILS_REQUIRED`                              | A delivery order came without an address                                                                                                                   | Correct it on the website, then retry.                                                                                                                                  |
| `500`                                                           | An error in the POS                                                                                                                                        | Look at the API's logs at that time (Vercel), with the `X-Request-Id` header of the answer.                                                                             |

**An order is in the POS but the website shows no number.** The answer was lost on the way back. Retry the order from the website: it gets back the same order, without a copy.

**Orders arrive, but the kitchen does not see them.** It is the same as for till orders: check the branch's kitchen settings (screen or slip) and its printers. An order paid online is already paid, so it never waits at the till.

**The day's cash does not match.** Orders paid at the door stay open until the website settles them. An open website order at the end of the day was handed over but never settled: settle it from the website, or take the payment at the till.
