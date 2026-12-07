-- What the customer pays for delivery on top of the food.
ALTER TABLE "orders" ADD COLUMN "delivery_charge" DECIMAL(15,3) NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_charge_check" CHECK ("delivery_charge" >= 0);
ALTER TABLE "orders" DROP CONSTRAINT "orders_amounts_check";
ALTER TABLE "orders" ADD CONSTRAINT "orders_amounts_check"
  CHECK ("subtotal" >= 0 AND "promotion_discount" >= 0 AND "discount_amount" >= 0
         AND "points_discount" >= 0
         AND "promotion_discount" + "discount_amount" + "points_discount" <= "subtotal"
         AND "total" = "subtotal" - "promotion_discount" - "discount_amount" - "points_discount" + "delivery_charge");
