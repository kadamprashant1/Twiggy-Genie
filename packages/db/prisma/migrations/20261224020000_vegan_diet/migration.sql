-- Add VEGAN to the diet enum.
-- VEGAN users can only receive VEG/JAIN dishes whose allergen tags do not include
-- dairy, egg, honey or gelatin (enforced in the cart service and eval checks).
ALTER TYPE "Diet" ADD VALUE IF NOT EXISTS 'VEGAN';
