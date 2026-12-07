import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * U74 — one truck type format everywhere. A broker's trucks were free text from the seed data
 * ("Open Body 17–19 ft", "Single Axle"), with no tonnes; they are now picked like a transporter's,
 * as body · tonnes · length (`truck_types` jsonb, `[{bodyType, capacityTons, lengthFt}]`), and
 * shown with the common label ("Open · 6 T · 19 ft").
 *
 * Each old text becomes the closest pick the truck type list offers: the longest length of a
 * range, at the smallest tonnage that body comes in at that length. Texts with no matching body
 * ("Container Body", "Trailer 40 ft") are dropped. Frozen here, not read from the code.
 */
const PICKS: [text: string, bodyType: string, capacityTons: number, lengthFt: string][] = [
  ['Open Body 20–24 ft', 'open', 6, '24'],
  ['Open Body 14–22 ft', 'open', 6, '22'],
  ['Open Body 22 ft', 'open', 6, '22'],
  ['Open Body 17–19 ft', 'open', 6, '19'],
  ['Closed Body 19 ft', 'closed', 6, '19'],
  ['Single Axle', 'single_axle', 7, '32'],
  ['Container 32 ft', 'single_axle', 7, '32'],
  ['Multi Axle', 'multi_axle', 14.5, '32'],
  ['Multi Axle 32 ft', 'multi_axle', 14.5, '32'],
  ['Triple Axle', 'triple_axle', 19, '32'],
];

const BODY_LABELS: Record<string, string> = {
  open: 'Open',
  closed: 'Closed',
  single_axle: 'Single axle',
  multi_axle: 'Multi axle',
  triple_axle: 'Triple axle',
};

export class BrokerTruckTypes1795760000000 implements MigrationInterface {
  name = 'BrokerTruckTypes1795760000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "brokers"."brokers" ADD COLUMN "truck_types" jsonb NOT NULL DEFAULT '[]'`,
    );
    const values = PICKS.map(
      (_, index) =>
        `($${index * 4 + 1}::text, $${index * 4 + 2}::text, $${index * 4 + 3}::numeric, $${index * 4 + 4}::text)`,
    ).join(', ');
    await queryRunner.query(
      `WITH map(text, body_type, capacity_tons, length_ft) AS (VALUES ${values}),
            picks AS (
              SELECT b.id, m.body_type, m.capacity_tons, m.length_ft,
                     min(s.ord) AS first_at
                FROM "brokers"."brokers" b
                CROSS JOIN LATERAL unnest(b.truck_sources) WITH ORDINALITY AS s(text, ord)
                JOIN map m ON m.text = s.text
               GROUP BY b.id, m.body_type, m.capacity_tons, m.length_ft
            )
       UPDATE "brokers"."brokers" b
          SET "truck_types" = p.list
         FROM (SELECT id,
                      jsonb_agg(
                        jsonb_build_object(
                          'bodyType', body_type,
                          'capacityTons', capacity_tons,
                          'lengthFt', length_ft
                        ) ORDER BY first_at
                      ) AS list
                 FROM picks GROUP BY id) p
        WHERE p.id = b.id`,
      PICKS.flat(),
    );
    await queryRunner.query(`ALTER TABLE "brokers"."brokers" DROP COLUMN "truck_sources"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "brokers"."brokers" ADD COLUMN "truck_sources" text[] NOT NULL DEFAULT '{}'`,
    );
    // Back to text, as the common labels (the old free text isn't kept).
    const labels = Object.entries(BODY_LABELS)
      .map(([body, label]) => `WHEN '${body}' THEN '${label}'`)
      .join(' ');
    await queryRunner.query(
      `UPDATE "brokers"."brokers" b
          SET "truck_sources" = COALESCE(
            (SELECT array_agg(
                      (CASE t->>'bodyType' ${labels} ELSE t->>'bodyType' END)
                      || ' · ' || (t->>'capacityTons') || ' T · ' || (t->>'lengthFt') || ' ft'
                      ORDER BY ord)
               FROM jsonb_array_elements(b."truck_types") WITH ORDINALITY AS e(t, ord)),
            '{}')`,
    );
    await queryRunner.query(`ALTER TABLE "brokers"."brokers" DROP COLUMN "truck_types"`);
  }
}
