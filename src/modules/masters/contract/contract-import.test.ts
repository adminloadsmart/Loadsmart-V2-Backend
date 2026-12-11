import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { AuditService } from '../../audit/audit.service';
import type { ImportSource } from '../../../shared/import/upload';
import type { ContractService } from './contract.service';
import { ContractImportService } from './contract-import.service';

const TENANT = 'tenant-1';
const SHARED_GSTIN = '03AAACP1234Q1Z5';
const ANANTRA = { id: 't-anantra', code: 'TRP-1001', name: 'Anantra Pvt Ltd', gstin: SHARED_GSTIN };
const PARKASH = { id: 't-parkash', code: 'TRP-1002', name: 'PARKASH CHAND', gstin: SHARED_GSTIN };
const SOLO = { id: 't-solo', code: 'TRP-1003', name: 'Solo Roadways', gstin: '07AAACS1111A1Z1' };
const TRANSPORTERS = [ANANTRA, PARKASH, SOLO];

/** A repository fake answering the resolver's three lookups: by code, by GSTIN, by exact name. */
function dataSource(): DataSource {
  const find = vi.fn(async ({ where }: { where: { code?: string; gstin?: string } }) =>
    TRANSPORTERS.filter((t) =>
      where.code !== undefined ? t.code === where.code : t.gstin === where.gstin,
    ),
  );
  const createQueryBuilder = () => {
    let name = '';
    const qb = {
      select: () => qb,
      where: () => qb,
      andWhere: (_sql: string, params?: { name?: string }) => {
        if (params?.name) name = params.name;
        return qb;
      },
      orderBy: () => qb,
      take: () => qb,
      getMany: async () =>
        TRANSPORTERS.filter((t) => t.name.trim().toLowerCase() === name.toLowerCase()),
    };
    return qb;
  };
  return { getRepository: () => ({ find, createQueryBuilder }) } as unknown as DataSource;
}

function importOf(transporterCells: Record<string, string>) {
  const create = vi.fn().mockResolvedValue({ id: 'c-1' });
  const svc = new ContractImportService(
    dataSource(),
    { create } as unknown as ContractService,
    { log: vi.fn() } as unknown as AuditService,
  );
  vi.spyOn(svc as unknown as { parse: () => unknown }, 'parse').mockResolvedValue({
    rows: [
      {
        row: 2,
        slots: {},
        input: {
          ...transporterCells,
          sourceCity: 'Mohali',
          sourceState: 'Punjab',
          destinationCity: 'Delhi',
          destinationState: 'Delhi',
          truckBody: 'multi_axle',
          truckCapacityTons: 18,
          truckLengthFt: '32',
          agreedRate: 30000,
          billingUnit: 'per_truck',
          validFrom: '2026-12-01',
          validTo: '2027-11-30',
          priority: 1,
        },
      },
    ],
    mapping: {},
    ignoredColumns: [],
  });
  const run = () => svc.import(TENANT, 'actor', {} as ImportSource);
  return { run, create };
}

describe('contract bulk upload — which transporter a row means', () => {
  it('rejects a GSTIN that is on two transporters and asks for the code', async () => {
    const { run, create } = importOf({ transporterGstin: SHARED_GSTIN });

    const report = await run();

    expect(create).not.toHaveBeenCalled();
    expect(report.created).toBe(0);
    expect(report.errors).toEqual([
      {
        row: 2,
        field: 'Transporter',
        message:
          `GSTIN "${SHARED_GSTIN}" matches 2 transporters (TRP-1001 · Anantra Pvt Ltd, ` +
          'TRP-1002 · PARKASH CHAND) — enter the transporter code (e.g. TRP-1001) or exact name ' +
          'to choose one',
      },
    ]);
  });

  it('uses the name given next to a shared GSTIN to pick the transporter', async () => {
    const { run, create } = importOf({
      transporterGstin: SHARED_GSTIN,
      transporterName: 'Parkash Chand',
    });

    expect((await run()).created).toBe(1);
    expect(create.mock.calls[0][2]).toMatchObject({ transporterId: PARKASH.id });
  });

  it('uses the transporter code', async () => {
    const { run, create } = importOf({ transporter: 'TRP-1002 · PARKASH CHAND' });

    expect((await run()).created).toBe(1);
    expect(create.mock.calls[0][2]).toMatchObject({ transporterId: PARKASH.id });
  });

  it('resolves a GSTIN held by one transporter as before', async () => {
    const { run, create } = importOf({ transporterGstin: SOLO.gstin });

    expect((await run()).created).toBe(1);
    expect(create.mock.calls[0][2]).toMatchObject({ transporterId: SOLO.id });
  });

  it('reports a reference that matches nobody — or cells that disagree', async () => {
    expect((await importOf({ transporterGstin: '29AAACZ9999Z1Z9' }).run()).errors[0]).toMatchObject(
      { field: 'Transporter', message: 'Transporter not found' },
    );
    expect(
      (await importOf({ transporterGstin: SOLO.gstin, transporterName: 'PARKASH CHAND' }).run())
        .errors[0],
    ).toMatchObject({ message: 'Transporter not found' });
  });
});
