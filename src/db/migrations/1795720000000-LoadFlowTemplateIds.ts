import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Load-flow WhatsApp template names from the client artifact (Stage map → Template ID, 2 Dec),
 * checked against the remote notifications.notification_templates rows.
 *
 * CORRECTED — the code is built for the artifact's template, but the row held the old name (an
 * old .env value copied by NotificationTemplateIds ahead of its seed, as LS_N_0120 was — fixed in
 * 1795710000000-LsN0120TemplateId), so these
 * sends went out on the wrong template. Overwritten.
 *
 * ADDED — artifact templates with no row yet. Inserted only when the key is missing; nothing reads
 * most of them until their message is built. Keys follow MSG91_WHATSAPP_TEMPLATE_<ID>; a v2 still
 * awaiting approval gets its own `_V2` key so the approved one keeps going out.
 *
 * Deliberately NOT changed: keys whose code is still built for the old template (LS_N_0067,
 * 0103, 0105_RATE_OFFER, 0106, 0107, 0119) — the
 * new template's variables and buttons differ, so switching the name alone would make every send
 * fail. Each moves when its message is rebuilt. LS_N_0120_V2 stays unset (v1 only until v2 is
 * approved; load-flow spec D-0120e). Dropped (PLC-02, LSB-01) and unsubmitted (PLC-04) templates
 * are left out.
 */
const CORRECTED: [key: string, templateId: string, previous: string][] = [
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0069', 'ls_n_0069_load_memo', 'ls_n_0069'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0121', 'ls_n_0121_rate_accepted_transporter', 'ls_n_0121'],
  // Moved to the new templates with this change (registry + load-party-whatsapp senders, 2 Dec).
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0109', 'ls_n_0109_requirement_closed_broker', 'ls_n_0109'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0110', 'ls_n_0110_confirmed_send_truck_broker', 'ls_n_0110'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0112', 'ls_n_0112_payment_sent_broker', 'ls_n_0112'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0114', 'ls_n_0114_delivery_issue_broker', 'ls_n_0114'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0115', 'ls_n_0115_send_original_pod', 'ls_n_0115'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0116', 'ls_n_0116_pod_late_penalty', 'ls_n_0116'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0117', 'ls_n_0117_original_pod_received', 'ls_n_0117'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0122', 'ls_n_0122_requirement_closed_transporter', 'ls_n_0122'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0124', 'ls_n_0124_pod_received_transporter', 'ls_n_0124'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0130', 'ls_n_0130_papers_approved', 'ls_n_0130'],
];

const ADDED: [key: string, templateId: string][] = [
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0074', 'ls_n_0074_reached_loading'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0076', 'ls_n_0076_elr_ready'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0078', 'ls_n_0078_charge_to_approve'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0079', 'ls_n_0079_advance_due'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0080', 'ls_n_0080_goods_on_the_way'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0081', 'ls_n_0081_add_receiver'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0084', 'ls_n_0084_ewb_expiring'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0090', 'ls_n_0090_invoice_ready'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0091', 'ls_n_0091_payment_reminder'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0092', 'ls_n_0092_original_pod_sent'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0100', 'ls_n_0100_truck_cancelled'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0105_V2', 'ls_n_0105_rate_request_lane_v2'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0111', 'ls_n_0111_send_loading_slip'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0113', 'ls_n_0113_truck_on_the_way'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0118', 'ls_n_0118_load_cancelled_supply'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0125', 'ls_n_0125_issue_settled_transporter'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0131', 'ls_n_0131_delivery_point'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0132', 'ls_n_0132_send_pod_driver'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0133', 'ls_n_0133_trip_cancelled'],
  ['MSG91_WHATSAPP_TEMPLATE_LS_N_0135', 'ls_n_0135_goods_on_the_way_receiver'],
  ['MSG91_WHATSAPP_TEMPLATE_BID_T1_V2', 'bid_t1_rate_request_own_v2'],
  ['MSG91_WHATSAPP_TEMPLATE_BID_T4', 'bid_t4_bid_received'],
  ['MSG91_WHATSAPP_TEMPLATE_BID_T5', 'bid_t5_position_update'],
  ['MSG91_WHATSAPP_TEMPLATE_BID_T8', 'bid_t8_rate_request_open'],
  ['MSG91_WHATSAPP_TEMPLATE_PLC_01', 'plc_01_truck_no_needed'],
  ['MSG91_WHATSAPP_TEMPLATE_NEG_01', 'neg_01_counter_offer'],
  ['MSG91_WHATSAPP_TEMPLATE_NEG_02', 'neg_02_transporter_replied'],
  ['MSG91_WHATSAPP_TEMPLATE_NEG_03', 'neg_03_rate_not_accepted'],
];

export class LoadFlowTemplateIds1795720000000 implements MigrationInterface {
  name = 'LoadFlowTemplateIds1795720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [key, templateId] of CORRECTED) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO UPDATE SET "template_id" = EXCLUDED."template_id"`,
        [key, templateId],
      );
    }
    for (const [key, templateId] of ADDED) {
      await queryRunner.query(
        `INSERT INTO "notifications"."notification_templates" ("key", "template_id") VALUES ($1, $2)
         ON CONFLICT ("key") DO NOTHING`,
        [key, templateId],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [key, , previous] of CORRECTED) {
      await queryRunner.query(
        `UPDATE "notifications"."notification_templates" SET "template_id" = $2 WHERE "key" = $1`,
        [key, previous],
      );
    }
    for (const [key, templateId] of ADDED) {
      await queryRunner.query(
        `DELETE FROM "notifications"."notification_templates" WHERE "key" = $1 AND "template_id" = $2`,
        [key, templateId],
      );
    }
  }
}
