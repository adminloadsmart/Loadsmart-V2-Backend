import { MigrationInterface, QueryRunner } from 'typeorm';

/** The env var names that held template ids/names before they moved to the database. */
const TEMPLATE_ENV_KEY = /^(MSG91_(SMS|EMAIL|WHATSAPP)_TEMPLATE_|META_WA_TEMPLATE_)/;
const TEMPLATE_ENV_EXACT = ['MSG91_NOTIFICATION_TEMPLATE_ID', 'MSG91_TEMPLATE_ID'];

/** The template ids/names provisioned on MSG91 as of 1 Dec 2026 — seeded into every environment. */
const SEED: [string, string][] = [
  ['MSG91_TEMPLATE_ID', '6a8a732c11ce70cb230b2be2'],
  ['MSG91_SMS_TEMPLATE_SIGNUP_RECEIVED', '6aca1d58415d99c49a05fa92'],
  ['MSG91_SMS_TEMPLATE_DOCUMENT_PENDING', '6aca1cd9c65d98f2bf09ea65'],
  ['MSG91_SMS_TEMPLATE_TEAM_INVITE', '6aca2c28af1c30f40c02f205'],
  ['MSG91_SMS_TEMPLATE_DOC_EXPIRING', '6aca2a4f310cb381d402b8c3'],
  ['MSG91_SMS_TEMPLATE_DOC_EXPIRED', '6aca18aae95e9d4bef0bd6f4'],
  ['MSG91_SMS_TEMPLATE_DL_EXPIRED', '6aca1843d533e48b4606b3d2'],
  ['MSG91_SMS_TEMPLATE_BREAKDOWN', '6aca29f7bd7872151e0a3d84'],
  ['MSG91_SMS_TEMPLATE_SERVICE_DUE', '6aca29babc067918bb0f3f43'],
  ['MSG91_SMS_TEMPLATE_SERVICE_OVERDUE', '6aca1ea1159ed919040fb733'],
  ['MSG91_SMS_TEMPLATE_TYRE_ATTENTION', '6aca1dd534ecf9543d0988a4'],
  ['MSG91_SMS_TEMPLATE_OTP', '6aca1ca279548c71e10c92d3'],
  ['MSG91_SMS_TEMPLATE_ORG_APPROVED', '6ad601c5126f50945806e122'],
  ['MSG91_WHATSAPP_TEMPLATE_ORG_APPROVED', 'ls_n_0001'],
  ['MSG91_WHATSAPP_TEMPLATE_OTP', 'ls_n_0008'],
  ['MSG91_WHATSAPP_TEMPLATE_ASSIGNMENT_COMPLIANCE', 'ls_n_0017'],
  ['MSG91_WHATSAPP_TEMPLATE_NOT_REPORTED', 'ls_n_0021'],
  ['MSG91_WHATSAPP_TEMPLATE_DETENTION_LOADING', 'ls_n_0023'],
  ['MSG91_WHATSAPP_TEMPLATE_EWAY_BILL_EXPIRY', 'ls_n_0025'],
  ['MSG91_WHATSAPP_TEMPLATE_TRACKING_SIGNAL_LOST', 'ls_n_0029'],
  ['MSG91_WHATSAPP_TEMPLATE_DELIVERY_LATE', 'ls_n_0030'],
  ['MSG91_WHATSAPP_TEMPLATE_DETENTION_UNLOADING', 'ls_n_0032'],
  ['MSG91_WHATSAPP_TEMPLATE_DRIVER_PROBLEM', 'ls_n_0037'],
  ['MSG91_WHATSAPP_TEMPLATE_POD_PENDING', 'ls_n_0039'],
  ['MSG91_WHATSAPP_TEMPLATE_BREAKDOWN', 'ls_n_0054'],
  ['MSG91_WHATSAPP_TEMPLATE_DAILY_BRIEF', 'ls_n_0060'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0105_RATE_OFFER', 'ls_n_0105'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0069', 'ls_n_0069_load_memo'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0107', 'ls_n_0107'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0121', 'ls_n_0121_rate_accepted_transporter'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0110', 'ls_n_0110'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0123', 'ls_n_0123'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0130', 'ls_n_0130'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0112', 'ls_n_0112'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0126', 'ls_n_0126'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0115', 'ls_n_0115'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0116', 'ls_n_0116'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0117', 'ls_n_0117'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0124', 'ls_n_0124'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0114', 'ls_n_0114'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0067', 'ls_n_0067'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0103', 'ls_n_0103'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0122', 'ls_n_0122'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0109', 'ls_n_0109'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0108', 'ls_n_0108_truck_check_failed'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0119_QUOTE', 'ls_n_0138'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0105', 'ls_n_0105_rate_request_lane'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0106', 'ls_n_0106'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0119', 'ls_n_0119'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0120', 'ls_n_0120_truck_needed_agreed'],
  ['MSG91_EMAIL_TEMPLATE_ORG_APPROVED', 'ls_n_0001'],
  ['MSG91_EMAIL_TEMPLATE_SIGNUP_RECEIVED', 'ls_n_0002'],
  ['MSG91_EMAIL_TEMPLATE_DOCUMENT_PENDING', 'ls_n_0003'],
  ['MSG91_EMAIL_TEMPLATE_ORG_NOT_APPROVED', 'ls_n_0004'],
  ['MSG91_EMAIL_TEMPLATE_TEAM_INVITE', 'ls_n_0005'],
  ['MSG91_EMAIL_TEMPLATE_ACCESS_CHANGED', 'ls_n_0006'],
  ['MSG91_EMAIL_TEMPLATE_SHORTAGE_RECORDED', 'ls_n_0034'],
  ['MSG91_EMAIL_TEMPLATE_POD_UPLOADED', 'ls_n_0038'],
  ['MSG91_EMAIL_TEMPLATE_DOC_ROLLUP', 'ls_n_0047'],
  ['MSG91_EMAIL_TEMPLATE_DOC_EXPIRED', 'ls_n_0048'],
  ['MSG91_EMAIL_TEMPLATE_DAILY_BRIEF', 'ls_n_0060'],
  ['MSG91_SMS_TEMPLATE_VEHICLE_ASSIGNED', '6aca1c4df4c7314c0b0f49f3'],
  ['MSG91_SMS_TEMPLATE_ASSIGNMENT_COMPLIANCE', '6aca1bd9be135a7fee04dae2'],
  ['MSG91_SMS_TEMPLATE_NOT_REPORTED', '6aca1adb15b5145ad905a963'],
  ['MSG91_SMS_TEMPLATE_EWAY_BILL_EXPIRY', '6aca2b384218339a560bc404'],
  ['MSG91_SMS_TEMPLATE_DELIVERY_LATE', '6aca1aa6cf785307d3036b84'],
  ['MSG91_SMS_TEMPLATE_REACHED_DROP', '6aca2afcdc9c617c8f00f683'],
  ['MSG91_SMS_TEMPLATE_DRIVER_PROBLEM', '6aca1a45464978c75b0fa937'],
  ['MSG91_SMS_TEMPLATE_POD_UPLOADED', '6aca2abec2b6fc61f2037923'],
  ['MSG91_EMAIL_TEMPLATE_ACCESS_REMOVED', 'ls_n_0007'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0070', 'ls_n_0070_memo_timed_out'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0104', 'ls_n_0104_indent_rejected'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0108B', 'ls_n_0108b_driver_check_failed'],
  ['MSG91_WHATSAPP_TEMPLATE_MEMO_01', 'memo_01_truck_still_available'],
  ['MSG91_WHATSAPP_TEMPLATE_MEMO_02', 'memo_02_load_not_available'],
  ['MSG91_WHATSAPP_TEMPLATE_BID_T9', 'bid_t9_details_pending'],
];

/**
 * Notification template ids/names move from .env into the existing (until now unused)
 * notifications.notification_templates table: a new unique `key` column holds the old env var
 * name (e.g. MSG91_SMS_TEMPLATE_OTP) and `template_id` the MSG91 id/name; `body` becomes optional.
 * Read through modules/notifications/templates/templates.repository.ts.
 *
 * Rows from the interim notifications.template_ids table (local DBs only) are carried over and
 * that table dropped. Then any template var still in THIS environment's .env is copied (so an
 * environment-specific id wins), and SEED fills the rest. Existing keys are never overwritten.
 */
export class NotificationTemplateIds1795680000000 implements MigrationInterface {
  name = 'NotificationTemplateIds1795680000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notifications"."notification_templates" ADD COLUMN IF NOT EXISTS "key" varchar(120)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications"."notification_templates" ALTER COLUMN "body" DROP NOT NULL`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_notification_templates_key" ON "notifications"."notification_templates" ("key")`,
    );

    const [{ exists }]: { exists: boolean }[] = await queryRunner.query(
      `SELECT to_regclass('notifications.template_ids') IS NOT NULL AS "exists"`,
    );
    const interim: { key: string; value: string }[] = exists
      ? await queryRunner.query(`SELECT "key", "value" FROM "notifications"."template_ids"`)
      : [];

    const fromEnv = Object.entries(process.env)
      .filter(
        ([key, value]) =>
          (TEMPLATE_ENV_KEY.test(key) || TEMPLATE_ENV_EXACT.includes(key)) &&
          Boolean(value?.trim()),
      )
      .map(([key, value]): [string, string] => [key, value!.trim()]);
    const rows: [string, string][] = [
      ...interim.map((row): [string, string] => [row.key, row.value]),
      ...fromEnv,
      ...SEED,
    ];
    for (const [key, value] of rows) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO NOTHING`,
        [key, value],
      );
    }
    await queryRunner.query(`DROP TABLE IF EXISTS "notifications"."template_ids"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "notifications"."notification_templates" WHERE "key" IS NOT NULL`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "notifications"."UQ_notification_templates_key"`);
    await queryRunner.query(
      `ALTER TABLE "notifications"."notification_templates" DROP COLUMN IF EXISTS "key"`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications"."notification_templates" ALTER COLUMN "body" SET NOT NULL`,
    );
  }
}
