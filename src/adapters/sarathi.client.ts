/**
 * Provider-agnostic driving-licence verification contract. `UlipClient` (SARATHI through ULIP)
 * implements it; call sites depend only on this shape.
 */
export interface DlVerificationClient {
  lookupDrivingLicence(
    licenseNumber: string,
    dateOfBirth: string,
  ): Promise<SarathiDrivingLicenceResult>;
}

/**
 * Result of a driving-licence lookup against the Sarathi registry. `manual_review` means the
 * registry did not confirm an Active licence; a registry that could not be reached throws instead.
 */
export interface SarathiDrivingLicenceResult {
  status: 'verified' | 'manual_review';
  holderName?: string;
  validUntil?: string;
  /** Every class of vehicle on the licence, e.g. "MCWG, LMV, HGMV". */
  licenseClass?: string;
  /** Only the transport (commercial) classes, e.g. "HGMV, HPMV" — absent for a non-transport DL. */
  transportClass?: string;
  /** Holder's age in whole years, from the date of birth sent with the lookup — always set, even
   * on the fallback paths where the registry returned nothing. */
  age?: number;
  licenseStatus?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  pinCode?: string;
  rawResponse?: Record<string, unknown>;
}
