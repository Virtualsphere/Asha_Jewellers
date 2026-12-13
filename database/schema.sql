CREATE DATABASE IF NOT EXISTS asha_jewellers_rfid CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE asha_jewellers_rfid;
CREATE TABLE IF NOT EXISTS items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, epc VARCHAR(128) NOT NULL,
 item_code VARCHAR(64) NOT NULL, category VARCHAR(80) NOT NULL,
 purity VARCHAR(12) NOT NULL DEFAULT '22K', -- 24K, 22K, 18K, 14K, 9K, Silver, Other
 weight_g DECIMAL(12,3) NOT NULL DEFAULT 0, pcs INT UNSIGNED NOT NULL DEFAULT 1,
 making_percent DECIMAL(8,3) NOT NULL DEFAULT 0, making_fixed DECIMAL(12,2) NOT NULL DEFAULT 0,
 remarks VARCHAR(500),
 status ENUM('IN_STOCK','SOLD') NOT NULL DEFAULT 'IN_STOCK',
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 KEY idx_epc(epc), KEY idx_status(status), KEY idx_category(category)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS sales(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, item_id BIGINT UNSIGNED,
 epc VARCHAR(128) NOT NULL, item_code VARCHAR(64) NOT NULL, bill_number VARCHAR(80) NOT NULL,
 sale_date DATE NOT NULL, customer_name VARCHAR(160), customer_mobile VARCHAR(30),
 category VARCHAR(80) NOT NULL, purity VARCHAR(12) NOT NULL, purity_factor DECIMAL(6,3) NOT NULL DEFAULT 0,
 weight_g DECIMAL(12,3) NOT NULL,
 pcs INT UNSIGNED NOT NULL, gold_rate_24k_per_10g DECIMAL(12,2) NOT NULL,
 making_percent DECIMAL(8,3) NOT NULL, making_fixed DECIMAL(12,2) NOT NULL DEFAULT 0, huid_rate_per_pc DECIMAL(10,2) NOT NULL,
 additional_charge DECIMAL(12,2) NOT NULL, gst_percent DECIMAL(6,3) NOT NULL,
 gold_value DECIMAL(12,2) NOT NULL, making_amount DECIMAL(12,2) NOT NULL,
 huid_amount DECIMAL(12,2) NOT NULL, subtotal DECIMAL(12,2) NOT NULL,
 gst_amount DECIMAL(12,2) NOT NULL, total_amount DECIMAL(12,2) NOT NULL,
 notes VARCHAR(255) NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, KEY idx_sale_date(sale_date), KEY idx_sale_epc(epc), KEY idx_sale_item(item_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_settings(setting_key VARCHAR(80) PRIMARY KEY, setting_value VARCHAR(255) NOT NULL);
INSERT INTO app_settings VALUES
('gold_rate_24k_per_10g',''),('factor_22','92'),('factor_18','76'),('huid_rate_per_pc','88.50'),('gst_percent','3')
ON DUPLICATE KEY UPDATE setting_key=VALUES(setting_key);

-- ---- v3: workers, worker audit reports, free-tag rewrites, door security gate ----
CREATE TABLE IF NOT EXISTS users(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 username VARCHAR(60) NOT NULL UNIQUE,
 full_name VARCHAR(120) NOT NULL,
 password_hash VARCHAR(200) NOT NULL,             -- scrypt: salt$hash (hex)
 role ENUM('ADMIN','WORKER') NOT NULL DEFAULT 'WORKER',
 active TINYINT(1) NOT NULL DEFAULT 1,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS api_tokens(
 token_hash CHAR(64) PRIMARY KEY,                  -- sha256 of the bearer token; the token itself is never stored
 user_id BIGINT UNSIGNED NOT NULL,
 device_id VARCHAR(120),
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 expires_at DATETIME NOT NULL,
 KEY idx_token_user(user_id)
) ENGINE=InnoDB;

-- Stock-check reports: sent by the mobile app (MOBILE) or saved from the website audit (WEBSITE).
CREATE TABLE IF NOT EXISTS audit_reports(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 source ENUM('MOBILE','WEBSITE') NOT NULL,
 user_id BIGINT UNSIGNED NULL,
 performed_by VARCHAR(120) NOT NULL,
 device_id VARCHAR(120),
 scanned_at DATETIME NOT NULL,                     -- when the scan happened (sent by the device)
 duration_seconds INT UNSIGNED NULL,
 notes VARCHAR(500),
 expected_count INT UNSIGNED NOT NULL DEFAULT 0,
 scanned_count INT UNSIGNED NOT NULL DEFAULT 0,
 found_count INT UNSIGNED NOT NULL DEFAULT 0,
 missing_count INT UNSIGNED NOT NULL DEFAULT 0,
 sold_count INT UNSIGNED NOT NULL DEFAULT 0,
 unknown_count INT UNSIGNED NOT NULL DEFAULT 0,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 KEY idx_report_scanned(scanned_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_report_items(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 report_id BIGINT UNSIGNED NOT NULL,
 epc VARCHAR(128) NOT NULL,
 result ENUM('FOUND','MISSING','SOLD','UNKNOWN') NOT NULL,
 item_id BIGINT UNSIGNED NULL,
 item_code VARCHAR(64), category VARCHAR(80), purity VARCHAR(12), weight_g DECIMAL(12,3), pcs INT UNSIGNED,
 KEY idx_rep_item_report(report_id),
 CONSTRAINT fk_rep_item_report FOREIGN KEY (report_id) REFERENCES audit_reports(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Free Tag: a sold item's tag rewritten with a new EPC so it can go on a new item.
CREATE TABLE IF NOT EXISTS tag_rewrites(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 old_epc VARCHAR(128) NOT NULL,
 new_epc VARCHAR(128) NOT NULL UNIQUE,
 old_item_id BIGINT UNSIGNED NULL,
 old_item_code VARCHAR(64),
 notes VARCHAR(255),
 written_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 KEY idx_rewrite_old(old_epc)
) ENGINE=InnoDB;

-- Door security gate readers and what they saw.
CREATE TABLE IF NOT EXISTS gate_readers(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(80) NOT NULL,
 reader_key CHAR(32) NOT NULL UNIQUE,              -- secret in the upload URL
 cooldown_seconds INT UNSIGNED NOT NULL DEFAULT 10, -- same tag is not reported again within this time
 active TINYINT(1) NOT NULL DEFAULT 1,
 last_seen_at DATETIME NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS gate_events(
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 reader_id BIGINT UNSIGNED NOT NULL,
 epc VARCHAR(128) NOT NULL,
 result ENUM('ALERT','SOLD','UNKNOWN') NOT NULL,   -- ALERT = item still in stock went through the door
 item_id BIGINT UNSIGNED NULL,
 item_code VARCHAR(64), category VARCHAR(80), purity VARCHAR(12), weight_g DECIMAL(12,3),
 created_at DATETIME NOT NULL,
 acknowledged_at DATETIME NULL,
 acknowledged_by VARCHAR(120),
 KEY idx_gate_created(created_at), KEY idx_gate_open(result,acknowledged_at), KEY idx_gate_epc(epc)
) ENGINE=InnoDB;

INSERT INTO app_settings VALUES ('epc_prefix','A5A1') ON DUPLICATE KEY UPDATE setting_key=setting_key;
