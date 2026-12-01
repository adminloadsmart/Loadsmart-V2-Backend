import { DataSource, In, IsNull } from 'typeorm';
import {
  DlVerificationClient,
  SarathiDrivingLicenceResult,
} from '../../../adapters/sarathi.client';
import { ageFromDateOfBirth } from '../../../shared/utils/date';
import { DriverEntity } from '../../driver/entities/driver.entity';
import { DriverVerificationEntity } from '../../driver/entities/driver-verification.entity';
import { SARATHI_DL_PREFIX_LENGTH } from './verification.constants';

/**
 * The load's driver check, the way My Drivers checks a licence (DriverService.verifyDrivingLicence):
 * a licence already verified on a driver in our records is answered from that record — its
 * stored SARATHI result — with no paid registry call. Anything else goes to the registry
 * (SARATHI through ULIP).
 */
export class OnRecordFirstDlClient implements DlVerificationClient {
  constructor(
    private readonly dataSource: DataSource,
    private readonly registry: DlVerificationClient,
  ) {}

  async lookupDrivingLicence(
    licenceNumber: string,
    dateOfBirth: string,
  ): Promise<SarathiDrivingLicenceResult> {
    return (
      (await this.onRecord(licenceNumber, dateOfBirth)) ??
      this.registry.lookupDrivingLicence(licenceNumber, dateOfBirth)
    );
  }

  private async onRecord(
    licenceNumber: string,
    dateOfBirth: string,
  ): Promise<SarathiDrivingLicenceResult | null> {
    const driver = await this.dataSource.getRepository(DriverEntity).findOne({
      where: {
        licenseNumber: In(storedLicenceForms(licenceNumber)),
        licenseVerified: true,
        deletedAt: IsNull(),
      },
    });
    if (!driver) return null;
    const verification = await this.dataSource.getRepository(DriverVerificationEntity).findOne({
      where: {
        driverId: driver.id,
        verificationType: 'sarathi_dl',
        verificationStatus: 'verified',
      },
      order: { createdAt: 'DESC' },
    });
    return {
      status: 'verified',
      holderName: verification?.holderName ?? driver.fullName ?? undefined,
      validUntil: verification?.validUntil ?? driver.licenseExpiry ?? undefined,
      licenseClass: verification?.licenseClass ?? undefined,
      licenseStatus: verification?.licenseStatus ?? undefined,
      age: ageFromDateOfBirth(dateOfBirth),
    };
  }
}

/** The ways a licence number is stored: as typed compact ("HR3120210000616") or as printed,
 *  with a space or a hyphen after the state and RTO code. */
function storedLicenceForms(licenceNumber: string): string[] {
  const compact = licenceNumber.replace(/[\s-]+/g, '').toUpperCase();
  const head = compact.slice(0, SARATHI_DL_PREFIX_LENGTH);
  const tail = compact.slice(SARATHI_DL_PREFIX_LENGTH);
  return tail ? [compact, `${head} ${tail}`, `${head}-${tail}`] : [compact];
}
