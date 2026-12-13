-- Upgrade an existing v1 database to v2 (V16 feature parity). Run once:
--   mysql -u root -p < database/migrate_v2.sql
-- Fresh installs only need schema.sql, which already contains these changes.
USE asha_jewellers_rfid;

-- Allow 14K, 9K and Silver in addition to 24K/22K/18K/Other.
ALTER TABLE items MODIFY purity VARCHAR(12) NOT NULL DEFAULT '22K';
UPDATE items SET purity='Other' WHERE purity='OTHER';

-- Making charges can be a percentage, a fixed rupee amount, or both.
ALTER TABLE items ADD COLUMN making_fixed DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER making_percent;

ALTER TABLE sales
  ADD COLUMN purity_factor DECIMAL(6,3) NOT NULL DEFAULT 0 AFTER purity,
  ADD COLUMN making_fixed DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER making_percent,
  ADD COLUMN notes VARCHAR(255) NULL,
  ADD KEY idx_sale_item(item_id);
