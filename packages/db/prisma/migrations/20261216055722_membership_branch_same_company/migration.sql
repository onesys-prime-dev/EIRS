-- DropForeignKey
ALTER TABLE `user_memberships` DROP FOREIGN KEY `user_memberships_branch_id_fkey`;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_company_id_branch_id_fkey` FOREIGN KEY (`company_id`, `branch_id`) REFERENCES `branches`(`company_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
