import { randomUUID } from 'crypto';
import { ConflictError, NotFoundError, ValidationError, rethrow } from '../../shared/errors';
import { PLATFORM_ADMIN_ROLE, PLATFORM_SCOPE_ROLES } from '../../shared/constants/roles';
import { S3Adapter } from '../../adapters/s3.adapter';
import { StorageRepository } from './storage.repository';
import { sanitizeFileName } from './utils/sanitize-filename';
import {
  DOWNLOAD_URL_EXPIRY_SECONDS,
  PRESIGNED_POST_EXPIRY_SECONDS,
  STALE_PENDING_MINUTES,
  STAFF_CROSS_TENANT_READS,
  UPLOAD_POLICIES,
  UploadPurpose,
} from './storage.constants';
import {
  FileAccessActor,
  FileWithUrlResult,
  GenerateUploadUrlInput,
  UploadUrlResult,
} from './storage.types';
import { FileEntity } from './entities/file.entity';

/** The staff branch of get/getByKey: platform_admin reads any file; other staff read the file
 *  purposes their permissions cover (STAFF_CROSS_TENANT_READS), plus whatever they uploaded
 *  themselves. Anything else is answered as a miss (null → NotFoundError). */
export function staffMayRead(actor: FileAccessActor, file: FileEntity | null): FileEntity | null {
  if (!file) return null;
  if (actor.role === PLATFORM_ADMIN_ROLE) return file;
  const permissions = actor.permissions ?? [];
  const coveredByRole = STAFF_CROSS_TENANT_READS.some(
    (rule) =>
      rule.purposes.includes(file.purpose) &&
      rule.permissions.some((permission) => permissions.includes(permission)),
  );
  if (coveredByRole) return file;
  return actor.userId && file.uploadedBy === actor.userId ? file : null;
}

export class StorageService {
  constructor(
    private readonly repository: StorageRepository,
    private readonly s3: S3Adapter,
  ) {}

  /** Loadsmart staff attach a file to a shipper's load (a charge proof, a request to post). Staff
   *  upload without a tenant, so the file moves into the shipper's files — the shipper can then
   *  read it, and staff still can (STAFF_CROSS_TENANT_READS). Only the uploader's own confirmed
   *  file, for the expected purpose; a file already in that tenant is fine as it is. */
  async attachStaffUpload(
    staffUserId: string,
    key: string,
    purpose: UploadPurpose,
    tenantId: string,
  ): Promise<void> {
    try {
      const file = await this.repository.findByKeyAny(key);
      if (!file || file.purpose !== purpose || file.status !== 'confirmed') {
        throw new ValidationError(`File ${key} is not a confirmed ${purpose} upload`);
      }
      if (file.tenantId === tenantId) return;
      if (file.tenantId !== null || file.uploadedBy !== staffUserId) {
        throw new ValidationError(`File ${key} was not uploaded by you`);
      }
      if (!(await this.repository.adoptIntoTenant(file.id, tenantId))) {
        throw new ValidationError(`File ${key} could not be attached`);
      }
    } catch (error) {
      rethrow(error, 'Failed to attach the file');
    }
  }

  async generateUploadUrl(
    tenantId: string | null,
    actorId: string,
    input: GenerateUploadUrlInput,
  ): Promise<UploadUrlResult> {
    try {
      const policy = UPLOAD_POLICIES[input.purpose];
      if (!policy.allowedMimeTypes.includes(input.mimeType)) {
        throw new ValidationError(
          `File type ${input.mimeType} is not allowed for purpose ${input.purpose}`,
        );
      }
      if (input.sizeBytes > policy.maxSizeBytes) {
        throw new ValidationError(
          `File exceeds the ${policy.maxSizeBytes}-byte limit for purpose ${input.purpose}`,
        );
      }

      // A tenant-less caller (platform-scope role, or a pre-org-creation org_admin) has no real
      // tenantId to segment the key by — 'platform' keeps the S3 path readable and collision-free
      // with any real tenant UUID, instead of interpolating the literal string "null".
      const tenantSegment = tenantId ?? 'platform';
      const key = `${policy.keyPrefix}/${tenantSegment}/${randomUUID()}-${sanitizeFileName(input.fileName)}`;
      const file = await this.repository.create(
        tenantId,
        actorId,
        input.purpose,
        key,
        input.fileName,
        input.mimeType,
        input.sizeBytes,
      );
      const { url, fields } = await this.s3.createPresignedPost({
        key,
        contentType: input.mimeType,
        maxSizeBytes: policy.maxSizeBytes,
        expiresInSeconds: PRESIGNED_POST_EXPIRY_SECONDS,
      });
      return { file, uploadUrl: url, uploadFields: fields };
    } catch (error) {
      rethrow(error, 'Failed to generate upload URL');
    }
  }

  async confirmUpload(tenantId: string | null, fileId: string): Promise<FileEntity> {
    try {
      const file = tenantId
        ? await this.repository.findById(tenantId, fileId)
        : await this.repository.findByNullTenant(fileId);
      if (!file) throw new NotFoundError(`File ${fileId} not found`);
      if (file.status === 'confirmed') return file; // idempotent — already confirmed

      const head = await this.s3.headObject(file.key);
      if (!head) {
        // Left as 'pending' rather than flipped to 'failed' — the browser may still finish the
        // upload after this, and a later confirm call should be able to succeed without needing
        // a separate "retry from failed" path.
        throw new ConflictError(
          `Upload for file ${fileId} was never completed in S3 — try uploading again before confirming`,
        );
      }

      const confirmed = tenantId
        ? await this.repository.markConfirmed(tenantId, fileId, head.contentLength)
        : await this.repository.markConfirmedByNullTenant(fileId, head.contentLength);
      if (!confirmed) throw new ConflictError(`File ${fileId} could not be confirmed`);
      return confirmed;
    } catch (error) {
      rethrow(error, 'Failed to confirm upload');
    }
  }

  // For a caller linked to several tenants (a driver) that only has the file id: the upload
  // belongs to whichever of their tenants it was requested under.
  async confirmUploadForTenants(tenantIds: string[], fileId: string): Promise<FileEntity> {
    for (const tenantId of tenantIds) {
      if (await this.repository.findById(tenantId, fileId)) {
        return this.confirmUpload(tenantId, fileId);
      }
    }
    throw new NotFoundError(`File ${fileId} not found`);
  }

  // Driver-app confirm: a tenant-less file is confirmed only for the driver who requested it
  // (profile photo); anything else falls back to the driver's own tenants.
  async confirmUploadForDriver(
    driverId: string,
    tenantIds: string[],
    fileId: string,
  ): Promise<FileEntity> {
    const tenantless = await this.repository.findByNullTenant(fileId);
    if (tenantless?.uploadedBy === driverId) return this.confirmUpload(null, fileId);
    return this.confirmUploadForTenants(tenantIds, fileId);
  }

  // Server-side upload counterpart to generateUploadUrl/confirmUpload. Use this when the client
  // submits the binary to our API rather than uploading directly through a presigned S3 POST.
  async uploadTenantFile(
    tenantId: string,
    actorId: string,
    input: GenerateUploadUrlInput,
    body: Uint8Array,
  ): Promise<FileEntity> {
    try {
      if (input.sizeBytes === 0) {
        throw new ValidationError('File must not be empty');
      }
      const policy = UPLOAD_POLICIES[input.purpose];
      if (!policy.allowedMimeTypes.includes(input.mimeType)) {
        throw new ValidationError(
          `File type ${input.mimeType} is not allowed for purpose ${input.purpose}`,
        );
      }
      if (input.sizeBytes > policy.maxSizeBytes) {
        throw new ValidationError(
          `File exceeds the ${policy.maxSizeBytes}-byte limit for purpose ${input.purpose}`,
        );
      }

      const key = `${policy.keyPrefix}/${tenantId}/${randomUUID()}-${sanitizeFileName(input.fileName)}`;
      const file = await this.repository.create(
        tenantId,
        actorId,
        input.purpose,
        key,
        input.fileName,
        input.mimeType,
        input.sizeBytes,
      );
      await this.s3.putObject(key, body, input.mimeType);
      const confirmed = await this.repository.markConfirmed(tenantId, file.id, input.sizeBytes);
      if (!confirmed) throw new ConflictError(`File ${file.id} could not be confirmed`);
      return confirmed;
    } catch (error) {
      rethrow(error, 'Failed to upload file');
    }
  }

  // Shared tail for get()/getByKey() — a confirmed file gets a fresh presigned download URL,
  // anything else (pending/failed) gets null rather than a URL to an object that may not exist.
  private async withDownloadUrl(file: FileEntity): Promise<FileWithUrlResult> {
    const downloadUrl =
      file.status === 'confirmed'
        ? await this.s3.getPresignedDownloadUrl(file.key, DOWNLOAD_URL_EXPIRY_SECONDS)
        : null;
    return { file, downloadUrl };
  }

  // Signs a key straight against S3, with no storage.files lookup — for keys the caller read from
  // its own already-authorized record (e.g. a load's driver's driver_documents.file_url), some of
  // which have no files row to look up. Never pass a client-supplied key here.
  async getPresignedDownloadUrlForKey(
    key: string,
    expiresInSeconds: number = DOWNLOAD_URL_EXPIRY_SECONDS,
  ): Promise<string> {
    try {
      return await this.s3.getPresignedDownloadUrl(key, expiresInSeconds);
    } catch (error) {
      rethrow(error, 'Failed to create download URL');
    }
  }

  // The bytes of a key the caller read from its own already-authorized record (like
  // getPresignedDownloadUrlForKey). Never pass a client-supplied key here.
  async readBytesForKey(key: string): Promise<Uint8Array> {
    try {
      return await this.s3.getObjectBytes(key);
    } catch (error) {
      rethrow(error, 'Failed to read file');
    }
  }

  // The one method with two lookup paths: a tenant-scoped caller is always scoped to their own
  // tenant in SQL; a platform-scope caller (PLATFORM_SCOPE_ROLES), which has no tenant of its own,
  // may read another tenant's file only as STAFF_CROSS_TENANT_READS allows (see staffMayRead). Any other tenant-less caller is denied, same
  // as a genuine miss. See storage.routes.ts for why this route isn't gated by requireTenant.
  async get(actor: FileAccessActor, fileId: string): Promise<FileWithUrlResult> {
    try {
      const file = actor.tenantId
        ? await this.repository.findById(actor.tenantId, fileId)
        : PLATFORM_SCOPE_ROLES.includes(actor.role)
          ? staffMayRead(actor, await this.repository.findByIdAny(fileId))
          : null;
      if (!file) throw new NotFoundError(`File ${fileId} not found`);
      return await this.withDownloadUrl(file);
    } catch (error) {
      rethrow(error, 'Failed to fetch file');
    }
  }

  // Same shape/security model as get(), but resolved by the S3 object key instead of the file's
  // own id — for a caller that only has a stored `key` reference (e.g. a future
  // organization_documents.file_key integration), not the file's id.
  async getByKey(actor: FileAccessActor, key: string): Promise<FileWithUrlResult> {
    try {
      const file = actor.tenantId
        ? await this.repository.findByKey(actor.tenantId, key)
        : PLATFORM_SCOPE_ROLES.includes(actor.role)
          ? staffMayRead(actor, await this.repository.findByKeyAny(key))
          : null;
      if (!file) throw new NotFoundError(`File with key ${key} not found`);
      return await this.withDownloadUrl(file);
    } catch (error) {
      rethrow(error, 'Failed to fetch file');
    }
  }

  // Tenant-less counterpart to getByKey, for driver self-registration (driver-identity.service.ts)
  // — a driver with no tenant yet uploads license photos via generateUploadUrl(null, ...), so
  // there is no FileAccessActor role to check against PLATFORM_SCOPE_ROLES here. Matches
  // tenant_id IS NULL specifically, same "can never surface a real tenant's file" guarantee as
  // getByKey's platform-scope branch.
  async getByKeyNullTenant(key: string): Promise<FileWithUrlResult> {
    try {
      const file = await this.repository.findByKeyNullTenant(key);
      if (!file) throw new NotFoundError(`File with key ${key} not found`);
      return await this.withDownloadUrl(file);
    } catch (error) {
      rethrow(error, 'Failed to fetch file');
    }
  }

  async remove(tenantId: string, fileId: string): Promise<{ success: true }> {
    try {
      const file = await this.repository.findById(tenantId, fileId);
      if (!file) throw new NotFoundError(`File ${fileId} not found`);

      await this.s3.deleteObject(file.key);
      const deleted = await this.repository.softDelete(tenantId, fileId);
      if (!deleted) throw new ConflictError(`File ${fileId} could not be deleted`);
      return { success: true };
    } catch (error) {
      rethrow(error, 'Failed to delete file');
    }
  }

  // Plain, manually-callable cleanup — no cron/BullMQ wiring yet (src/jobs/queue-registry.ts is
  // still a no-op placeholder). Stale pending rows accumulate until this is invoked by hand or a
  // real scheduler eventually calls it.
  async purgeStalePending(
    olderThanMinutes: number = STALE_PENDING_MINUTES,
  ): Promise<{ purgedCount: number }> {
    try {
      const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
      const stale = await this.repository.findStalePending(cutoff);
      for (const file of stale) {
        try {
          await this.s3.deleteObject(file.key);
        } catch {
          // Best-effort — a stale pending row may never have had a real object behind it; one
          // failed delete shouldn't block the rest of the batch.
        }
        await this.repository.hardDelete(file.id);
      }
      return { purgedCount: stale.length };
    } catch (error) {
      rethrow(error, 'Failed to purge stale pending uploads');
    }
  }
}
