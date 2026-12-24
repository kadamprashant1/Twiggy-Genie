-- Carts and orders may contain dishes from multiple restaurants.
-- Order.restaurantId is kept for single-restaurant orders and left NULL for multi-restaurant orders;
-- the authoritative per-line restaurant is stored in the order items snapshot.
ALTER TABLE "Order" ALTER COLUMN "restaurantId" DROP NOT NULL;
