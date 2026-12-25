-- Add fields from the official dataset to Restaurant.
ALTER TABLE "Restaurant"
  ADD COLUMN "openHours" TEXT,
  ADD COLUMN "priceBand" INTEGER;
