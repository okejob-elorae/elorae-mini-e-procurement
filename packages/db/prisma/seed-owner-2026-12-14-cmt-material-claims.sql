-- Permission for CMT accessory custody debit notes (WO stage custody revamp).
-- Run-once via _seed_runs (deploy). Do NOT extend seed-max-features-permissions.sql.

INSERT INTO `Permission` (`id`, `code`, `module`, `action`, `description`)
SELECT REPLACE(UUID(), '-', ''), 'cmt_material_claims:decide', 'cmt_material_claims', 'decide',
       'Finalize or apply CMT accessory shortfall debit notes on vendor bills (manager decision)'
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `Permission` WHERE `code` = 'cmt_material_claims:decide');

INSERT INTO `RolePermission` (`id`, `roleId`, `permissionId`)
SELECT REPLACE(UUID(), '-', ''), r.`id`, p.`id`
FROM `RoleDefinition` r
CROSS JOIN `Permission` p
WHERE r.`name` = 'ADMIN'
  AND p.`code` = 'cmt_material_claims:decide'
  AND NOT EXISTS (
    SELECT 1 FROM `RolePermission` rp
    WHERE rp.`roleId` = r.`id` AND rp.`permissionId` = p.`id`
  );
