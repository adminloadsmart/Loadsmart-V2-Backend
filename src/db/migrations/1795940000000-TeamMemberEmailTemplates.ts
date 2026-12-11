import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The two MSG91 email templates for the Super Admin's Team members screen: `team_member_invite`
 * (a new team member, with their login) and `team_member_password_reset` (the admin reset their
 * password). They replace the unprovisioned MSG91_EMAIL_TEMPLATE_STAFF_CREDENTIALS.
 */
const TEMPLATES: [key: string, templateId: string][] = [
  ['MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_INVITE', 'team_member_invite'],
  ['MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_PASSWORD_RESET', 'team_member_password_reset'],
];

export class TeamMemberEmailTemplates1795940000000 implements MigrationInterface {
  name = 'TeamMemberEmailTemplates1795940000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [key, templateId] of TEMPLATES) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
        [key, templateId],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key] of TEMPLATES) {
      await queryRunner.query(
        `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1`,
        [key],
      );
    }
  }
}
