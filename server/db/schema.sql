-- Vaasal MySQL / MariaDB schema (generated from backend/models.py by server/tools/gen_schema.py)
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `app_settings` (
  `section` VARCHAR(191) NOT NULL,
  `data` JSON NULL,
  `secrets` MEDIUMTEXT NULL DEFAULT (''),
  `enabled` TINYINT(1) NULL DEFAULT 0,
  `updated_at` VARCHAR(255) NULL DEFAULT '',
  `updated_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`section`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `actor_id` INT NULL,
  `actor_email` VARCHAR(255) NULL DEFAULT '',
  `actor_role` VARCHAR(255) NULL DEFAULT '',
  `action` VARCHAR(191) NOT NULL,
  `entity` VARCHAR(255) NULL DEFAULT '',
  `entity_id` VARCHAR(255) NULL DEFAULT '',
  `detail` JSON NULL,
  `ip` VARCHAR(255) NULL DEFAULT '',
  `created_at` VARCHAR(191) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_audit_logs_actor_id` (`actor_id`),
  KEY `ix_audit_logs_action` (`action`),
  KEY `ix_audit_logs_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `categories` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `ta` VARCHAR(255) NULL DEFAULT '',
  `emoji` VARCHAR(255) NULL DEFAULT '🛒',
  `sort_order` INT NULL DEFAULT 0,
  `active` TINYINT(1) NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_categories_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `commission_rate_changes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `scope` VARCHAR(255) NOT NULL,
  `ref_id` VARCHAR(191) NOT NULL,
  `old_pct` DOUBLE NULL,
  `new_pct` DOUBLE NULL,
  `changed_by` VARCHAR(255) NULL DEFAULT '',
  `changed_at` VARCHAR(191) NULL DEFAULT '',
  `note` TEXT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  KEY `ix_commission_rate_changes_ref_id` (`ref_id`),
  KEY `ix_commission_rate_changes_changed_at` (`changed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `job_runs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `job` VARCHAR(191) NOT NULL,
  `run_key` VARCHAR(191) NOT NULL,
  `started_at` VARCHAR(255) NULL DEFAULT '',
  `finished_at` VARCHAR(255) NULL DEFAULT '',
  `status` VARCHAR(255) NULL DEFAULT 'running',
  `detail` TEXT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_job_runs_run_key` (`run_key`),
  KEY `ix_job_runs_job` (`job`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `notification_log` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `channel` VARCHAR(191) NULL,
  `event` VARCHAR(255) NULL DEFAULT '',
  `recipient` VARCHAR(255) NULL DEFAULT '',
  `status` VARCHAR(255) NULL DEFAULT '',
  `detail` TEXT NULL DEFAULT (''),
  `created_at` VARCHAR(191) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_notification_log_channel` (`channel`),
  KEY `ix_notification_log_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_sequences` (
  `merchant_id` VARCHAR(191) NOT NULL,
  `date_key` VARCHAR(191) NOT NULL,
  `last_seq` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`merchant_id`, `date_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_status_history` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `order_id` VARCHAR(191) NOT NULL,
  `order_no` VARCHAR(255) NULL DEFAULT '',
  `from_status` VARCHAR(255) NULL DEFAULT '',
  `to_status` VARCHAR(255) NOT NULL,
  `kind` VARCHAR(255) NULL DEFAULT 'status',
  `changed_by_id` INT NULL,
  `changed_by_email` VARCHAR(255) NULL DEFAULT '',
  `changed_by_name` VARCHAR(255) NULL DEFAULT '',
  `changed_by_role` VARCHAR(255) NULL DEFAULT '',
  `reason` TEXT NULL DEFAULT (''),
  `changed_at` VARCHAR(255) NULL DEFAULT '',
  `ip` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_order_status_history_order_id` (`order_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `otp_codes` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `phone` VARCHAR(191) NOT NULL,
  `code` VARCHAR(255) NOT NULL,
  `expires_at` INT NOT NULL,
  `used` TINYINT(1) NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `ix_otp_codes_phone` (`phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payment_methods` (
  `code` VARCHAR(191) NOT NULL,
  `label` VARCHAR(255) NOT NULL,
  `kind` VARCHAR(255) NULL DEFAULT 'offline',
  `logo` VARCHAR(255) NULL DEFAULT '',
  `description` TEXT NULL DEFAULT (''),
  `enabled` TINYINT(1) NULL DEFAULT 1,
  `sort_order` INT NULL DEFAULT 0,
  PRIMARY KEY (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `pincodes` (
  `pincode` VARCHAR(191) NOT NULL,
  `area` VARCHAR(255) NULL DEFAULT '',
  `city` VARCHAR(255) NULL DEFAULT '',
  `state` VARCHAR(255) NULL DEFAULT '',
  `lat` DOUBLE NULL,
  `lng` DOUBLE NULL,
  PRIMARY KEY (`pincode`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `plan_versions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `plan_id` VARCHAR(191) NOT NULL,
  `version` INT NOT NULL,
  `snapshot` JSON NULL,
  `note` TEXT NULL DEFAULT (''),
  `changed_by` VARCHAR(255) NULL DEFAULT '',
  `changed_at` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_plan_version` (`plan_id`, `version`),
  KEY `ix_plan_versions_plan_id` (`plan_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `plans` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `price` INT NOT NULL,
  `cycle` VARCHAR(255) NULL DEFAULT 'month',
  `featured` TINYINT(1) NULL DEFAULT 0,
  `tagline` TEXT NULL DEFAULT (''),
  `limits` JSON NULL,
  `features` JSON NULL,
  `duration_days` INT NULL DEFAULT 30,
  `permissions` JSON NULL,
  `limitations` JSON NULL,
  `sort_order` INT NULL DEFAULT 0,
  `monthly_base` DOUBLE NULL DEFAULT 0.0,
  `discount_pct` DOUBLE NULL DEFAULT 10.0,
  `gst_pct` DOUBLE NULL DEFAULT 18.0,
  `version` INT NULL DEFAULT 1,
  `updated_at` VARCHAR(255) NULL DEFAULT '',
  `commission_pct` DOUBLE NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_settings` (
  `key` VARCHAR(191) NOT NULL,
  `value` MEDIUMTEXT NULL DEFAULT (''),
  `updated_at` VARCHAR(255) NULL DEFAULT '',
  `updated_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `retention_runs` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `run_at` VARCHAR(191) NULL DEFAULT '',
  `trigger` VARCHAR(255) NULL DEFAULT 'scheduler',
  `archive_after_months` INT NULL,
  `delete_enabled` TINYINT(1) NULL DEFAULT 0,
  `delete_after_months` INT NULL,
  `archived_count` INT NULL DEFAULT 0,
  `purged_count` INT NULL DEFAULT 0,
  `details` JSON NULL,
  `by_user` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_retention_runs_run_at` (`run_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `role_permissions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `role` VARCHAR(191) NOT NULL,
  `permission` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_role_perm` (`role`, `permission`),
  KEY `ix_role_permissions_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `service_areas` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `owner_type` VARCHAR(191) NOT NULL,
  `owner_id` VARCHAR(191) NOT NULL,
  `pincode` VARCHAR(191) NOT NULL,
  `active` TINYINT(1) NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_service_area` (`owner_type`, `owner_id`, `pincode`),
  KEY `ix_service_areas_pincode` (`pincode`),
  KEY `ix_service_owner` (`owner_type`, `owner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `settings_history` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `section` VARCHAR(191) NOT NULL,
  `field` VARCHAR(255) NULL DEFAULT '',
  `old_value` TEXT NULL DEFAULT (''),
  `new_value` TEXT NULL DEFAULT (''),
  `is_secret` TINYINT(1) NULL DEFAULT 0,
  `changed_by` VARCHAR(255) NULL DEFAULT '',
  `changed_at` VARCHAR(191) NULL DEFAULT '',
  `ip` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_settings_history_section` (`section`),
  KEY `ix_settings_history_changed_at` (`changed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `terms` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `version` VARCHAR(191) NOT NULL,
  `title` VARCHAR(255) NULL DEFAULT '',
  `body` MEDIUMTEXT NULL DEFAULT (''),
  `published_at` VARCHAR(255) NULL DEFAULT '',
  `published_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_terms_version` (`version`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `terms_acceptances` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `merchant_id` VARCHAR(191) NOT NULL,
  `user_id` INT NULL,
  `user_email` VARCHAR(255) NULL DEFAULT '',
  `version` VARCHAR(255) NOT NULL,
  `context` VARCHAR(255) NULL DEFAULT '',
  `accepted_at` VARCHAR(255) NULL DEFAULT '',
  `ip` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_terms_acceptances_merchant_id` (`merchant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `users` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `email` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `role` VARCHAR(191) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `merchant_id` VARCHAR(191) NULL,
  `rider_id` VARCHAR(255) NULL,
  `address` VARCHAR(255) NULL DEFAULT '',
  `area` VARCHAR(255) NULL DEFAULT '',
  `phone` VARCHAR(255) NULL DEFAULT '',
  `favorite_shop` VARCHAR(255) NULL,
  `pincode` VARCHAR(191) NULL,
  `lat` DOUBLE NULL,
  `lng` DOUBLE NULL,
  `created_at` DATETIME NULL DEFAULT CURRENT_TIMESTAMP,
  `status` VARCHAR(255) NULL DEFAULT 'active',
  `created_by_id` INT NULL,
  `last_login` VARCHAR(255) NULL DEFAULT '',
  `token_version` INT NULL DEFAULT 0,
  `phone_norm` VARCHAR(191) NULL,
  `username` VARCHAR(191) NULL,
  `perm_override` TINYINT(1) NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_users_email` (`email`),
  KEY `ix_users_pincode` (`pincode`),
  KEY `ix_users_phone_norm` (`phone_norm`),
  UNIQUE KEY `ux_users_username` (`username`),
  KEY `ix_users_role_merchant` (`role`, `merchant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `addresses` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `label` VARCHAR(255) NULL DEFAULT 'Home',
  `name` VARCHAR(255) NULL DEFAULT '',
  `phone` VARCHAR(255) NULL DEFAULT '',
  `line1` VARCHAR(255) NULL DEFAULT '',
  `area` VARCHAR(255) NULL DEFAULT '',
  `city` VARCHAR(255) NULL DEFAULT '',
  `pincode` VARCHAR(191) NULL,
  `lat` DOUBLE NULL,
  `lng` DOUBLE NULL,
  `is_default` TINYINT(1) NULL DEFAULT 0,
  `state` VARCHAR(255) NULL DEFAULT '',
  `landmark` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_addresses_user_id` (`user_id`),
  KEY `ix_addresses_pincode` (`pincode`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `merchants` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `owner` VARCHAR(255) NOT NULL,
  `area` VARCHAR(255) NULL DEFAULT '',
  `phone` VARCHAR(255) NULL DEFAULT '',
  `rating` DOUBLE NULL DEFAULT 5.0,
  `plan_id` VARCHAR(191) NULL,
  `status` VARCHAR(255) NULL DEFAULT 'trial',
  `joined` VARCHAR(255) NULL DEFAULT '',
  `login_email` VARCHAR(255) NULL,
  `short_code` VARCHAR(191) NULL,
  `address` VARCHAR(255) NULL DEFAULT '',
  `email` VARCHAR(255) NULL DEFAULT '',
  `gstin` VARCHAR(255) NULL DEFAULT '',
  `logo_url` VARCHAR(255) NULL DEFAULT '',
  `upi_id` VARCHAR(255) NULL DEFAULT '',
  `upi_qr_url` VARCHAR(255) NULL DEFAULT '',
  `upi_note` TEXT NULL DEFAULT (''),
  `pincode` VARCHAR(191) NULL,
  `lat` DOUBLE NULL,
  `lng` DOUBLE NULL,
  `service_radius_km` DOUBLE NULL DEFAULT 10.0,
  `accepting_orders` TINYINT(1) NULL DEFAULT 1,
  `delivery_fee` INT NULL DEFAULT 29,
  `free_delivery_above` INT NULL DEFAULT 499,
  `convenience_fee` INT NULL DEFAULT 0,
  `payment_methods` JSON NULL,
  `preferred_discount_pct` DOUBLE NULL DEFAULT 0.0,
  `commission_override_pct` DOUBLE NULL,
  `delivery_eta` VARCHAR(255) NULL DEFAULT '',
  `plan_start` VARCHAR(255) NULL,
  `plan_expiry` VARCHAR(255) NULL,
  `quota_start` VARCHAR(255) NULL,
  `expiry_reason` VARCHAR(255) NULL DEFAULT '',
  `pickup_enabled` TINYINT(1) NULL DEFAULT 1,
  `state` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_merchants_short_code` (`short_code`),
  KEY `ix_merchants_pincode` (`pincode`),
  UNIQUE KEY `ux_merchants_short_code` (`short_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `notifications` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `order_id` VARCHAR(255) NULL,
  `title` VARCHAR(255) NULL DEFAULT '',
  `body` TEXT NULL DEFAULT (''),
  `read` TINYINT(1) NULL DEFAULT 0,
  `created_at` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_notifications_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `subcategories` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `category_id` INT NOT NULL,
  `code` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `active` TINYINT(1) NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_subcategory` (`category_id`, `code`),
  KEY `ix_subcategories_category_id` (`category_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_permissions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `user_id` INT NOT NULL,
  `permission` VARCHAR(191) NOT NULL,
  `granted_by` INT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_perm` (`user_id`, `permission`),
  KEY `ix_user_permissions_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `master_products` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `sku` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `ta` VARCHAR(255) NULL DEFAULT '',
  `brand` VARCHAR(255) NULL DEFAULT '',
  `description` MEDIUMTEXT NULL DEFAULT (''),
  `category_id` INT NULL,
  `subcategory_id` INT NULL,
  `unit` VARCHAR(255) NULL DEFAULT '',
  `tax_pct` DOUBLE NULL DEFAULT 0.0,
  `image_url` VARCHAR(255) NULL DEFAULT '',
  `emoji` VARCHAR(255) NULL DEFAULT '🛒',
  `keywords` TEXT NULL DEFAULT (''),
  `suggested_price` INT NULL,
  `active` TINYINT(1) NULL DEFAULT 1,
  `created_by` INT NULL,
  `created_at` VARCHAR(255) NULL DEFAULT '',
  `updated_at` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_master_products_sku` (`sku`),
  KEY `ix_master_products_category_id` (`category_id`),
  KEY `ix_master_products_subcategory_id` (`subcategory_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `merchant_points` (
  `merchant_id` VARCHAR(191) NOT NULL,
  `balance_paise` INT NOT NULL DEFAULT 0,
  `credited_paise` INT NULL DEFAULT 0,
  `commission_paise` INT NULL DEFAULT 0,
  `shortfall_paise` INT NOT NULL DEFAULT 0,
  `zero_notified` TINYINT(1) NULL DEFAULT 0,
  `updated_at` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`merchant_id`),
  CONSTRAINT `ck_points_shortfall_nonneg` CHECK (shortfall_paise >= 0),
  CONSTRAINT `ck_points_balance_nonneg` CHECK (balance_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `monthly_reports` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `report_key` VARCHAR(191) NOT NULL,
  `scope` VARCHAR(191) NOT NULL,
  `merchant_id` VARCHAR(191) NULL,
  `month` VARCHAR(191) NOT NULL,
  `timezone` VARCHAR(255) NULL DEFAULT 'Asia/Kolkata',
  `data` JSON NULL,
  `version` INT NULL DEFAULT 1,
  `generated_at` VARCHAR(255) NULL DEFAULT '',
  `generated_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_monthly_reports_report_key` (`report_key`),
  KEY `ix_monthly_reports_merchant_id` (`merchant_id`),
  KEY `ix_monthly_reports_scope_month` (`scope`, `month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `point_ledger` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `merchant_id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(255) NOT NULL,
  `points_paise` INT NOT NULL,
  `balance_after_paise` INT NOT NULL,
  `ref_type` VARCHAR(255) NULL DEFAULT '',
  `ref_id` VARCHAR(255) NULL DEFAULT '',
  `idem_key` VARCHAR(191) NOT NULL,
  `note` TEXT NULL DEFAULT (''),
  `created_at` VARCHAR(191) NULL DEFAULT '',
  `created_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  CONSTRAINT `ck_ledger_balance_nonneg` CHECK (balance_after_paise >= 0),
  UNIQUE KEY `ux_point_ledger_idem_key` (`idem_key`),
  KEY `ix_point_ledger_created_at` (`created_at`),
  KEY `ix_point_ledger_merchant` (`merchant_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `preferred_customers` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `merchant_id` VARCHAR(191) NOT NULL,
  `customer_id` INT NOT NULL,
  `note` TEXT NULL DEFAULT (''),
  `created_at` VARCHAR(255) NULL DEFAULT '',
  `created_by_id` INT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_preferred_merchant_customer` (`merchant_id`, `customer_id`),
  KEY `ix_preferred_customers_merchant_id` (`merchant_id`),
  KEY `ix_preferred_customers_customer_id` (`customer_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `riders` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `phone` VARCHAR(255) NULL DEFAULT '',
  `vehicle` VARCHAR(255) NULL DEFAULT '',
  `zone` VARCHAR(255) NULL DEFAULT '',
  `rating` DOUBLE NULL DEFAULT 5.0,
  `online` TINYINT(1) NULL DEFAULT 1,
  `pincode` VARCHAR(191) NULL,
  `lat` DOUBLE NULL,
  `lng` DOUBLE NULL,
  `created_by_merchant_id` VARCHAR(191) NULL,
  PRIMARY KEY (`id`),
  KEY `ix_riders_pincode` (`pincode`),
  KEY `ix_riders_created_by_merchant_id` (`created_by_merchant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `subscription_payments` (
  `id` VARCHAR(191) NOT NULL,
  `merchant_id` VARCHAR(191) NOT NULL,
  `plan_id` VARCHAR(191) NOT NULL,
  `amount` INT NULL DEFAULT 0,
  `status` VARCHAR(255) NULL DEFAULT 'pending',
  `method` VARCHAR(255) NULL DEFAULT '',
  `txn_ref` VARCHAR(255) NULL DEFAULT '',
  `start_date` VARCHAR(255) NULL,
  `end_date` VARCHAR(255) NULL,
  `created_at` VARCHAR(255) NULL DEFAULT '',
  `paid_at` VARCHAR(255) NULL,
  `failure_reason` TEXT NULL DEFAULT (''),
  `billing_cycle` VARCHAR(255) NULL DEFAULT 'monthly',
  `months` INT NULL DEFAULT 1,
  `gross_amount` DOUBLE NULL,
  `discount_pct` DOUBLE NULL,
  `discount_amount` DOUBLE NULL,
  `base_amount` DOUBLE NULL,
  `gst_pct` DOUBLE NULL,
  `gst_amount` DOUBLE NULL,
  `rounding_adjustment` DOUBLE NULL,
  `final_amount` DOUBLE NULL,
  `plan_version` INT NULL,
  `plan_name` VARCHAR(255) NULL DEFAULT '',
  `terms_version` VARCHAR(255) NULL DEFAULT '',
  `invoice_no` VARCHAR(255) NULL DEFAULT '',
  `tax_type` VARCHAR(255) NULL DEFAULT '',
  `place_of_supply` VARCHAR(255) NULL DEFAULT '',
  `supplier_state` VARCHAR(255) NULL DEFAULT '',
  `cgst_pct` DOUBLE NULL,
  `cgst_amount` DOUBLE NULL,
  `sgst_pct` DOUBLE NULL,
  `sgst_amount` DOUBLE NULL,
  `igst_pct` DOUBLE NULL,
  `igst_amount` DOUBLE NULL,
  PRIMARY KEY (`id`),
  KEY `ix_subscription_payments_merchant_id` (`merchant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `unsubscribe_requests` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `merchant_id` VARCHAR(191) NOT NULL,
  `requested_by_id` INT NULL,
  `requested_by` TEXT NULL DEFAULT (''),
  `reason` TEXT NULL DEFAULT (''),
  `status` VARCHAR(191) NULL DEFAULT 'submitted',
  `previous_status` VARCHAR(255) NULL DEFAULT '',
  `plan_id` VARCHAR(255) NULL DEFAULT '',
  `created_at` VARCHAR(191) NULL DEFAULT '',
  `processed_at` VARCHAR(255) NULL DEFAULT '',
  `processed_by` TEXT NULL DEFAULT (''),
  `admin_note` TEXT NULL DEFAULT (''),
  PRIMARY KEY (`id`),
  KEY `ix_unsubscribe_requests_merchant_id` (`merchant_id`),
  KEY `ix_unsubscribe_requests_status` (`status`),
  KEY `ix_unsubscribe_requests_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `orders` (
  `id` VARCHAR(191) NOT NULL,
  `merchant_id` VARCHAR(191) NULL,
  `customer` VARCHAR(255) NULL DEFAULT '',
  `customer_email` VARCHAR(191) NULL,
  `area` VARCHAR(255) NULL DEFAULT '',
  `address` VARCHAR(255) NULL DEFAULT '',
  `phone` VARCHAR(255) NULL DEFAULT '',
  `payment` VARCHAR(255) NULL DEFAULT 'Cash on Delivery',
  `items` INT NULL DEFAULT 0,
  `subtotal` INT NULL DEFAULT 0,
  `delivery` INT NULL DEFAULT 0,
  `discount` INT NULL DEFAULT 0,
  `coupon` VARCHAR(255) NULL DEFAULT '',
  `total` INT NULL DEFAULT 0,
  `status` VARCHAR(191) NULL DEFAULT 'placed',
  `stage` INT NULL DEFAULT 0,
  `assigned_to` VARCHAR(191) NULL,
  `placed_at` VARCHAR(191) NULL DEFAULT '',
  `lines` JSON NULL,
  `order_no` VARCHAR(191) NULL,
  `pincode` VARCHAR(191) NULL,
  `tax` INT NULL DEFAULT 0,
  `staff_id` INT NULL,
  `staff_name` VARCHAR(255) NULL DEFAULT '',
  `convenience_fee` INT NULL DEFAULT 0,
  `preferred_pct` DOUBLE NULL DEFAULT 0.0,
  `preferred_discount` INT NULL DEFAULT 0,
  `commission_pct` DOUBLE NULL,
  `archived` TINYINT(1) NULL DEFAULT 0,
  `archived_at` VARCHAR(255) NULL DEFAULT '',
  `purged` TINYINT(1) NULL DEFAULT 0,
  `payment_method` VARCHAR(255) NULL DEFAULT 'cod',
  `payment_status` VARCHAR(255) NULL DEFAULT 'pending',
  `payment_ref` VARCHAR(255) NULL DEFAULT '',
  `idempotency_key` VARCHAR(191) NULL,
  `cancel_reason` TEXT NULL DEFAULT (''),
  `delivery_method` VARCHAR(255) NULL DEFAULT 'delivery',
  `placed_exact` VARCHAR(191) NULL,
  `customer_id` INT NULL,
  `customer_phone` VARCHAR(255) NULL DEFAULT '',
  `city` VARCHAR(255) NULL DEFAULT '',
  `state` VARCHAR(255) NULL DEFAULT '',
  `landmark` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `ix_orders_merchant_id` (`merchant_id`),
  KEY `ix_orders_customer_email` (`customer_email`),
  KEY `ix_orders_status` (`status`),
  KEY `ix_orders_assigned_to` (`assigned_to`),
  KEY `ix_orders_order_no` (`order_no`),
  KEY `ix_orders_pincode` (`pincode`),
  KEY `ix_orders_archived` (`archived`),
  KEY `ix_orders_placed_exact` (`placed_exact`),
  KEY `ix_orders_customer_id` (`customer_id`),
  UNIQUE KEY `ux_orders_order_no` (`order_no`),
  UNIQUE KEY `ux_orders_idem` (`idempotency_key`),
  KEY `ix_orders_placed_at` (`placed_at`),
  KEY `ix_orders_archived_placed` (`archived`, `placed_at`),
  KEY `ix_orders_merchant_archived` (`merchant_id`, `archived`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `products` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(191) NOT NULL,
  `ta` VARCHAR(255) NULL DEFAULT '',
  `category` VARCHAR(191) NULL,
  `price` INT NOT NULL,
  `was` INT NULL,
  `unit` VARCHAR(255) NULL DEFAULT '',
  `emoji` VARCHAR(255) NULL DEFAULT '🛒',
  `merchant_id` VARCHAR(191) NULL,
  `stock` INT NULL DEFAULT 0,
  `tags` JSON NULL,
  `sizes` JSON NULL,
  `keywords` TEXT NULL DEFAULT (''),
  `image_url` VARCHAR(255) NULL DEFAULT '',
  `tax_pct` DOUBLE NULL DEFAULT 0.0,
  `master_id` INT NULL,
  `sku` VARCHAR(255) NULL DEFAULT '',
  `brand` VARCHAR(191) NULL DEFAULT '',
  `description` MEDIUMTEXT NULL DEFAULT (''),
  `subcategory` VARCHAR(255) NULL DEFAULT '',
  `purchase_price` INT NULL,
  `merchant_sku` VARCHAR(255) NULL DEFAULT '',
  `created_at` VARCHAR(191) NULL,
  `list_price` INT NULL,
  PRIMARY KEY (`id`),
  KEY `ix_products_category` (`category`),
  KEY `ix_products_merchant_id` (`merchant_id`),
  KEY `ix_products_master_id` (`master_id`),
  KEY `ix_products_created_at` (`created_at`),
  KEY `ix_products_list_price` (`list_price`),
  UNIQUE KEY `ux_products_master` (`merchant_id`, `master_id`),
  KEY `ix_products_merchant_cat` (`merchant_id`, `category`),
  KEY `ix_products_brand` (`brand`),
  KEY `ix_products_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `commission_transactions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `order_id` VARCHAR(191) NOT NULL,
  `order_no` VARCHAR(255) NULL DEFAULT '',
  `merchant_id` VARCHAR(191) NOT NULL,
  `kind` VARCHAR(255) NOT NULL,
  `base_paise` INT NULL DEFAULT 0,
  `pct` DOUBLE NULL DEFAULT 0.0,
  `amount_paise` INT NULL DEFAULT 0,
  `deducted_paise` INT NULL DEFAULT 0,
  `shortfall_paise` INT NULL DEFAULT 0,
  `idem_key` VARCHAR(191) NOT NULL,
  `created_at` VARCHAR(191) NULL DEFAULT '',
  `created_by` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_commission_transactions_idem_key` (`idem_key`),
  KEY `ix_commission_transactions_order_id` (`order_id`),
  KEY `ix_commission_transactions_merchant_id` (`merchant_id`),
  KEY `ix_commission_merchant_created` (`merchant_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `product_imports` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `merchant_id` VARCHAR(191) NOT NULL,
  `master_id` INT NOT NULL,
  `product_id` VARCHAR(191) NULL,
  `imported_by` INT NULL,
  `batch_id` VARCHAR(255) NULL DEFAULT '',
  `imported_at` VARCHAR(255) NULL DEFAULT '',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_product_import` (`merchant_id`, `master_id`),
  KEY `ix_product_imports_merchant_id` (`merchant_id`),
  KEY `ix_product_imports_master_id` (`master_id`),
  KEY `ix_product_imports_product_id` (`product_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

