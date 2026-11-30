import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../shared/errors';
import type { OrganizationDocumentRepository } from './organization-document.repository';
import { GSTIN_TAKEN_MESSAGE, OrganizationDocumentService } from './organization-document.service';

const GSTIN = '27AAPFU0939F1ZV';

function setup(holder: unknown) {
  const repository = {
    findActiveGstinHolder: vi.fn().mockResolvedValue(holder),
    upsert: vi.fn().mockResolvedValue([]),
  };
  const service = new OrganizationDocumentService(
    repository as unknown as OrganizationDocumentRepository,
  );
  return { service, repository };
}

describe('GSTIN at shipper onboarding', () => {
  it("refuses a GSTIN another company's GST document holds, and saves nothing", async () => {
    const { service, repository } = setup({ id: 'doc-b', organizationId: 'org-b' });
    await expect(
      service.upsertDocuments('org-a', 'user-1', [
        { documentType: 'gst_certificate', documentNumber: GSTIN, documentUrls: [] },
      ]),
    ).rejects.toThrow(new ConflictError(GSTIN_TAKEN_MESSAGE));
    expect(repository.findActiveGstinHolder).toHaveBeenCalledWith(GSTIN, 'org-a', undefined);
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it('lets a company save its own GSTIN again', async () => {
    const { service, repository } = setup(null);
    await service.upsertDocuments('org-a', 'user-1', [
      { documentType: 'gst_certificate', documentNumber: GSTIN.toLowerCase(), documentUrls: [] },
    ]);
    expect(repository.upsert).toHaveBeenCalled();
  });

  it('does not look up other document types', async () => {
    const { service, repository } = setup({ id: 'doc-b' });
    await service.upsertDocuments('org-a', 'user-1', [
      { documentType: 'udyam', documentNumber: 'UDYAM-MH-01-0000001', documentUrls: [] },
      { documentType: 'shopboard_premises_photo', documentUrl: 'k' },
    ]);
    expect(repository.findActiveGstinHolder).not.toHaveBeenCalled();
    expect(repository.upsert).toHaveBeenCalled();
  });
});
