ALTER TABLE `shop_settings` ADD `require_invitation` integer NOT NULL DEFAULT 0 CHECK (`require_invitation` IN (0,1));
