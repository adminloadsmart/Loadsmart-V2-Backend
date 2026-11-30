import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Masters are archived (deleted_at), never hard-deleted, so past loads keep the loading point they
 * started from. A load's own loading point FK was ON DELETE SET NULL, so a hard delete would have
 * silently wiped that history; RESTRICT makes such a delete fail instead, like the requisition FK.
 */
export class LoadLoadingPointRestrict1795640000000 implements MigrationInterface {
  name = 'LoadLoadingPointRestrict1795640000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."loads" DROP CONSTRAINT "FK_loads_loading_point"`);
    await queryRunner.query(
      `ALTER TABLE "loads"."loads" ADD CONSTRAINT "FK_loads_loading_point"
        FOREIGN KEY ("loading_point_id") REFERENCES "masters"."loading_points"("id")
        ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "loads"."loads" DROP CONSTRAINT "FK_loads_loading_point"`);
    await queryRunner.query(
      `ALTER TABLE "loads"."loads" ADD CONSTRAINT "FK_loads_loading_point"
        FOREIGN KEY ("loading_point_id") REFERENCES "masters"."loading_points"("id")
        ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }
}
