import { JobsOptions } from 'bullmq';
import { DlVerificationClient, SarathiDrivingLicenceResult } from '../../adapters/sarathi.client';
import { UlipError } from '../../adapters/ulip.client';
import { JobQueue } from '../../jobs/queue-registry';
import { AuditService } from '../audit/audit.service';
import { DriverRepository } from './driver.repository';
import { DataSource } from 'typeorm';

/** Background SARATHI (ULIP) licence checks of bulk-imported drivers. */
export const SARATHI_VERIFICATION_QUEUE = 'sarathi-verification';
const JOB_NAME = 'verify-driver-licence';

// Retries are for ULIP hiccups only (timeout, network, upstream error) — a registry answer is
// final. Backoff starts at the 2-minute window since the IP lane would hold the job anyway.
const JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 120_000 },
  removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
  removeOnFail: { count: 5000 },
};

const TRANSIENT_ULIP_ERRORS = new Set<UlipError['code']>([
  'TIMEOUT',
  'NETWORK_ERROR',
  'UPSTREAM_ERROR',
]);

export interface SarathiVerificationJobPayload {
  tenantId: string;
  /** The driver whose `pending` sarathi_dl verification this job resolves. */
  recordId: string;
  actorId: string;
  /** The importer's IP — its lane in the rate gate. */
  clientIp?: string;
}

export type SarathiVerificationJobResult =
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'verified' | 'manual_review'; error: string | null };

/** Thrown to make BullMQ retry the job with backoff (transient ULIP error, attempts left). */
export class RetryableSarathiVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableSarathiVerificationError';
  }
}

export class DriverSarathiVerificationService {
  constructor(
    private readonly drivers: DriverRepository,
    private readonly dataSource: DataSource,
    private readonly dlClient: DlVerificationClient,
    private readonly audit: AuditService,
    private readonly jobQueue: JobQueue,
  ) {}

  /** Fire-and-forget: a queue outage must never fail the import. The licence stays 'pending'. */
  async enqueue(payload: SarathiVerificationJobPayload): Promise<boolean> {
    try {
      await this.jobQueue.enqueue(JOB_NAME, payload, { ...JOB_OPTIONS, jobId: payload.recordId });
      return true;
    } catch (error) {
      console.error(`Failed to enqueue Sarathi verification for driver ${payload.recordId}`, error);
      return false;
    }
  }

  /** One job run; `attempt` is 1-based. Throws RetryableSarathiVerificationError only to retry. */
  async process(
    payload: SarathiVerificationJobPayload,
    attempt: number,
    maxAttempts: number,
  ): Promise<SarathiVerificationJobResult> {
    const { tenantId, recordId: driverId, actorId } = payload;
    const driver = await this.drivers.findById(driverId);
    if (!driver) return this.skip(driverId, 'driver deleted');
    const verification = await this.drivers.findPendingLicenceVerification(driverId);
    // Re-checked by hand (or already resolved) while the job waited.
    if (!verification) return this.skip(driverId, 'no pending licence check');

    if (!driver.licenseNumber || !driver.dateOfBirth) {
      return this.finish(
        { tenantId, actorId, driverId, verificationId: verification.id },
        { status: 'manual_review' },
        'Licence number or date of birth is missing — check manually',
      );
    }

    let result: SarathiDrivingLicenceResult;
    try {
      result = await this.dlClient.lookupDrivingLicence(driver.licenseNumber, driver.dateOfBirth);
    } catch (error) {
      if (!(error instanceof UlipError)) throw error;
      if (TRANSIENT_ULIP_ERRORS.has(error.code) && attempt < maxAttempts) {
        console.warn(
          `[sarathi-verification] driver=${driverId} attempt=${attempt}/${maxAttempts} transient ${error.code}: ${error.message}`,
        );
        throw new RetryableSarathiVerificationError(error.message);
      }
      const reason =
        error.code === 'NOT_CONFIGURED'
          ? 'Licence lookup is not configured'
          : `Licence lookup failed (${error.code}) — check manually`;
      return this.finish(
        { tenantId, actorId, driverId, verificationId: verification.id },
        { status: 'manual_review' },
        reason,
      );
    }

    return this.finish(
      { tenantId, actorId, driverId, verificationId: verification.id },
      result,
      result.status === 'verified' ? null : 'Licence is not Active on Sarathi — check manually',
    );
  }

  private skip(driverId: string, reason: string): SarathiVerificationJobResult {
    console.info(`[sarathi-verification] driver=${driverId} skipped: ${reason}`);
    return { outcome: 'skipped', reason };
  }

  private async finish(
    ids: { tenantId: string; actorId: string; driverId: string; verificationId: string },
    result: SarathiDrivingLicenceResult,
    error: string | null,
  ): Promise<SarathiVerificationJobResult> {
    const { tenantId, actorId, driverId, verificationId } = ids;
    const verified = result.status === 'verified';
    await this.dataSource.transaction(async (manager) => {
      await this.drivers.updateVerification(
        verificationId,
        {
          verificationStatus: result.status,
          holderName: result.holderName ?? null,
          validUntil: result.validUntil ?? null,
          licenseClass: result.licenseClass ?? null,
          licenseStatus: result.licenseStatus ?? null,
          rawResponse: result.rawResponse ?? null,
          verifiedAt: verified ? new Date() : null,
        },
        manager,
      );
      // A successful check sets the shared licence fields, same as a check recorded at onboarding.
      if (verified) {
        await this.drivers.update(
          driverId,
          {
            licenseVerified: true,
            licenseExpiry: result.validUntil ?? undefined,
            updatedBy: actorId,
          },
          manager,
        );
      }
    });
    console.info(
      `[sarathi-verification] driver=${driverId} outcome=${result.status}${error ? ` error="${error}"` : ''}`,
    );
    await this.audit.log({
      tenantId,
      userId: actorId,
      action: 'DRIVER_SARATHI_VERIFICATION_COMPLETED',
      resourceType: 'driver',
      newData: { id: driverId, licenceVerificationStatus: result.status, error },
    });
    return { outcome: result.status, error };
  }
}
