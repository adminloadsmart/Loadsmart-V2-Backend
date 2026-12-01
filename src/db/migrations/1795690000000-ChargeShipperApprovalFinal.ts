import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A charge Loadsmart raises is already approved on Loadsmart's side, so the shipper's approval is
 * final: there is no Super Admin step after it any more. Charges still waiting for Super Admin
 * (`pending_admin`) were approved by the shipper (or pre-approved), so they become `approved`.
 * Their `decided_at` (the shipper's decision) is what decides advance vs balance.
 *
 * The `pending_admin` enum value and the admin_decided_* columns stay, so nothing is dropped.
 */
export class ChargeShipperApprovalFinal1795690000000 implements MigrationInterface {
  name = 'ChargeShipperApprovalFinal1795690000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "loads"."load_charges"
       SET "status" = 'approved', "decided_at" = COALESCE("decided_at", "created_at")
       WHERE "status" = 'pending_admin'`,
    );
  }

  public async down(): Promise<void> {
    // Not reversible: which rows were pending_admin is not recorded.
  }
}
