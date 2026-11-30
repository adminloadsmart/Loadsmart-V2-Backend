import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  DocumentVerificationStatus,
  OrganizationDocumentEntity,
  OrganizationDocumentInput,
} from './entities/organization-document.entity';

export class OrganizationDocumentRepository {
  private readonly repo: Repository<OrganizationDocumentEntity>;

  constructor(dataSource: DataSource) {
    this.repo = dataSource.getRepository(OrganizationDocumentEntity);
  }

  async findActiveByOrganization(organizationId: string): Promise<OrganizationDocumentEntity[]> {
    return this.repo.find({
      where: { organizationId, deletedAt: IsNull() },
      order: { createdAt: 'ASC' },
    });
  }

  async findActiveByOrganizations(
    organizationIds: string[],
  ): Promise<OrganizationDocumentEntity[]> {
    if (organizationIds.length === 0) return [];
    return this.repo.find({
      where: { organizationId: In(organizationIds), deletedAt: IsNull() },
      order: { createdAt: 'ASC' },
    });
  }

  async findActiveById(id: string): Promise<OrganizationDocumentEntity | null> {
    return this.repo.findOne({ where: { id, deletedAt: IsNull() } });
  }

  async findActiveByOrganizationAndType(
    organizationId: string,
    documentType: OrganizationDocumentInput['documentType'],
    manager?: EntityManager,
  ): Promise<OrganizationDocumentEntity | null> {
    const repo = manager ? manager.getRepository(OrganizationDocumentEntity) : this.repo;
    return repo.findOne({ where: { organizationId, documentType, deletedAt: IsNull() } });
  }

  /** Another organization's active GST document with this GSTIN (any verification status), or
   *  null. Compared trimmed and upper-cased: onboarding only trims what the user typed. */
  async findActiveGstinHolder(
    gstin: string,
    excludeOrganizationId: string,
    manager?: EntityManager,
  ): Promise<OrganizationDocumentEntity | null> {
    const repo = manager ? manager.getRepository(OrganizationDocumentEntity) : this.repo;
    return repo
      .createQueryBuilder('document')
      .where('document.document_type = :type', { type: 'gst_certificate' })
      .andWhere('document.deleted_at IS NULL')
      .andWhere('UPPER(TRIM(document.document_number)) = :gstin', {
        gstin: gstin.trim().toUpperCase(),
      })
      .andWhere('document.organization_id <> :excludeOrganizationId', { excludeOrganizationId })
      .getOne();
  }

  // Upserts a document type for an organization, preserving a single active row per type.
  // This keeps the API idempotent while avoiding duplicate documents during repeated saves.
  async upsert(
    organizationId: string,
    actingUserId: string,
    documents: OrganizationDocumentInput[],
    manager?: EntityManager,
  ): Promise<OrganizationDocumentEntity[]> {
    const repo = manager ? manager.getRepository(OrganizationDocumentEntity) : this.repo;

    const saved: OrganizationDocumentEntity[] = [];
    for (const document of documents) {
      const documentUrls =
        document.documentUrls ?? (document.documentUrl ? [document.documentUrl] : []);
      const existing = await this.findActiveByOrganizationAndType(
        organizationId,
        document.documentType,
        manager,
      );
      if (existing) {
        // Re-saving an already-verified number with no new files (e.g. the user corrected the
        // registry-fetched address, or attached the premises photo) is not a resubmission —
        // keep the verification and only take the address changes.
        const isSameVerifiedNumber =
          existing.verificationStatus === 'verified' &&
          documentUrls.length === 0 &&
          (document.documentNumber === undefined ||
            document.documentNumber === existing.documentNumber);
        if (isSameVerifiedNumber) {
          existing.addressLine1 =
            document.registeredAddress?.addressLine1 ?? existing.addressLine1 ?? null;
          existing.addressLine2 =
            document.registeredAddress?.addressLine2 ?? existing.addressLine2 ?? null;
          existing.city = document.registeredAddress?.city ?? existing.city ?? null;
          existing.state = document.registeredAddress?.state ?? existing.state ?? null;
          existing.pinCode = document.registeredAddress?.pinCode ?? existing.pinCode ?? null;
          existing.updatedBy = actingUserId;
          saved.push(await repo.save(existing));
          continue;
        }

        // A file-only re-upload may omit the document number. Keep the previously submitted
        // number instead of erasing it during replacement.
        existing.documentNumber = document.documentNumber ?? existing.documentNumber;
        existing.fileKey = documentUrls[0] ?? null;
        existing.fileKeys = documentUrls.length ? documentUrls : null;
        existing.backFileKey = null;
        existing.addressLine1 =
          document.registeredAddress?.addressLine1 ?? existing.addressLine1 ?? null;
        existing.addressLine2 =
          document.registeredAddress?.addressLine2 ?? existing.addressLine2 ?? null;
        existing.city = document.registeredAddress?.city ?? existing.city ?? null;
        existing.state = document.registeredAddress?.state ?? existing.state ?? null;
        existing.pinCode = document.registeredAddress?.pinCode ?? existing.pinCode ?? null;
        existing.verificationStatus = 'pending' as DocumentVerificationStatus;
        existing.verifiedAt = null;
        // Clear any previous automated-verification trail so a resubmit is verified afresh.
        existing.sourceReference = null;
        existing.rawResponse = null;
        existing.rejectionReason = null;
        existing.updatedBy = actingUserId;
        saved.push(await repo.save(existing));
        continue;
      }

      const row = repo.create({
        organizationId,
        documentType: document.documentType,
        documentNumber: document.documentNumber ?? null,
        fileKey: documentUrls[0] ?? null,
        fileKeys: documentUrls.length ? documentUrls : null,
        backFileKey: null,
        addressLine1: document.registeredAddress?.addressLine1 ?? null,
        addressLine2: document.registeredAddress?.addressLine2 ?? null,
        city: document.registeredAddress?.city ?? null,
        state: document.registeredAddress?.state ?? null,
        pinCode: document.registeredAddress?.pinCode ?? null,
        verificationStatus: 'pending' as DocumentVerificationStatus,
        createdBy: actingUserId,
        updatedBy: actingUserId,
      });
      saved.push(await repo.save(row));
    }

    return saved;
  }

  // Soft-deletes every active document for the org — used when the user switches back to
  // a fleet-owned company and documents are no longer required.
  async softDeleteAllActive(
    organizationId: string,
    actingUserId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager ? manager.getRepository(OrganizationDocumentEntity) : this.repo;
    await repo.update(
      { organizationId, deletedAt: IsNull() },
      { deletedAt: new Date(), updatedBy: actingUserId },
    );
  }

  async updateVerificationStatus(
    id: string,
    data: {
      verificationStatus: DocumentVerificationStatus;
      verifiedAt: Date | null;
      rejectionReason: string | null;
      updatedBy: string;
    },
  ): Promise<OrganizationDocumentEntity | null> {
    await this.repo.update({ id }, data);
    return this.findActiveById(id);
  }

  // Partial update used by the automated IDfy verification worker (no acting user).
  async updateById(
    id: string,
    data: Partial<
      Pick<
        OrganizationDocumentEntity,
        | 'verificationStatus'
        | 'verifiedAt'
        | 'sourceReference'
        | 'rawResponse'
        | 'registeredName'
        | 'rejectionReason'
        | 'updatedBy'
      >
    >,
  ): Promise<void> {
    await this.repo.update({ id }, data as QueryDeepPartialEntity<OrganizationDocumentEntity>);
  }

  async softDeleteActiveByType(
    organizationId: string,
    documentType: OrganizationDocumentInput['documentType'],
    actingUserId: string,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager ? manager.getRepository(OrganizationDocumentEntity) : this.repo;
    await repo.update(
      { organizationId, documentType, deletedAt: IsNull() },
      { deletedAt: new Date(), updatedBy: actingUserId },
    );
  }
}
