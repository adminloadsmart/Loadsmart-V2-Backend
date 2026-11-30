/**
 * Human-readable display codes — `REQ-nnnn` (requisition) and `LOAD-nnnn` (load, one per truck)
 * — layered on top of the UUID primary keys everything else in this module still uses for FKs/
 * lookups. Requisition codes are a per-tenant counter; load codes are one platform-wide counter
 * (scope LOAD_CODE_SEQUENCE_SCOPE) so no two companies are ever handed the same LOAD-nnnn — they
 * travel to brokers on WhatsApp and show up side by side in the ops and super-admin views. A
 * load's code carries no relationship to its parent requisition's code, by design.
 */

/** `scopeId` of the single, platform-wide `entity: 'load'` counter in loads.code_sequences. */
export const LOAD_CODE_SEQUENCE_SCOPE = '00000000-0000-0000-0000-000000000000';

const REQUISITION_CODE_OFFSET = 1000;
const LOAD_CODE_OFFSET = 1000;

export function formatRequisitionCode(sequenceValue: number): string {
  return `REQ-${REQUISITION_CODE_OFFSET + sequenceValue}`;
}

export function formatLoadCode(sequenceValue: number): string {
  return `LOAD-${LOAD_CODE_OFFSET + sequenceValue}`;
}

/** Orders codes by number, not text: codes aren't zero-padded, so a plain text sort (SQL
 *  `ORDER BY code`) puts LOAD-10000 before LOAD-9999. A shorter code is a smaller number. */
export function compareLoadCodes(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Sorts loads by their LOAD-nnnn code, in number order. Returns the same array. */
export function sortByLoadCode<T extends { code: string }>(loads: T[]): T[] {
  return loads.sort((a, b) => compareLoadCodes(a.code, b.code));
}

const CUSTOMER_CODE_OFFSET = 1000;

/** `CUS-nnnn` — tenant-wide customer display code, same offset scheme as REQ/LOAD. */
export function formatCustomerCode(sequenceValue: number): string {
  return `CUS-${CUSTOMER_CODE_OFFSET + sequenceValue}`;
}

const TRANSPORTER_CODE_OFFSET = 1000;

/** `TRP-nnnn` — tenant-wide transporter display code, same offset scheme as CUS. */
export function formatTransporterCode(sequenceValue: number): string {
  return `TRP-${TRANSPORTER_CODE_OFFSET + sequenceValue}`;
}

const LR_CODE_OFFSET = 1000;

/** `LR-nnnn` — tenant-wide e-LR number (loads/elr/). LR numbers are statutory and never repeat
 *  (C-04), which a per-tenant sequence guarantees. */
export function formatLrNumber(sequenceValue: number): string {
  return `LR-${LR_CODE_OFFSET + sequenceValue}`;
}
