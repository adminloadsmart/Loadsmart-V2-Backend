import { DataSource, EntityManager, Repository } from 'typeorm';
import { LoadPaymentEntity } from '../entities/load-payment.entity';
import { LoadPaymentType } from '../utils/loads.types';
import { PaymentHeads, PaymentMode } from '../money/money-rules';

export interface CreateLoadPaymentData {
  tenantId: string;
  loadId: string;
  transporterId: string | null;
  paymentType: LoadPaymentType;
  amount: string;
  utrReference: string | null;
  transactionId?: string | null;
  proofFileKey?: string | null;
  paymentMode?: PaymentMode | null;
  account?: string | null;
  paidBy?: string | null;
  heads?: PaymentHeads | null;
  deductionAmount?: string | null;
  /** `pending`: a Loadsmart shipper's reported payment, until Receivables matches it. */
  verificationStatus?: 'pending' | 'verified' | null;
  verifiedBy?: string | null;
  verifiedAt?: Date | null;
  paymentDate: string;
  dueDate?: string | null;
  recordedBy: string | null;
}

export class LoadPaymentRepository {
  private readonly payments: Repository<LoadPaymentEntity>;

  constructor(dataSource: DataSource) {
    this.payments = dataSource.getRepository(LoadPaymentEntity);
  }

  create(data: CreateLoadPaymentData, manager?: EntityManager): Promise<LoadPaymentEntity> {
    const repo = manager?.getRepository(LoadPaymentEntity) ?? this.payments;
    const payment = repo.create({
      ...data,
      dueDate: data.dueDate ?? null,
    });
    return repo.save(payment);
  }

  findByLoadAndType(
    tenantId: string,
    loadId: string,
    paymentType: LoadPaymentType,
  ): Promise<LoadPaymentEntity | null> {
    return this.payments.findOneBy({ tenantId, loadId, paymentType });
  }

  findById(tenantId: string, loadId: string, id: string): Promise<LoadPaymentEntity | null> {
    return this.payments.findOneBy({ tenantId, loadId, id });
  }

  /** A correction from the ledger (U94). */
  async update(
    tenantId: string,
    id: string,
    fields: Partial<
      Pick<
        LoadPaymentEntity,
        | 'paymentDate'
        | 'paymentMode'
        | 'utrReference'
        | 'transactionId'
        | 'account'
        | 'paidBy'
        | 'proofFileKey'
        | 'amount'
      >
    >,
  ): Promise<LoadPaymentEntity | null> {
    await this.payments.update({ tenantId, id }, fields);
    return this.payments.findOneBy({ tenantId, id });
  }

  /** The shipper sends a payment again after Receivables rejected the first — a load holds one
   *  balance payment (a unique row per load and type), so the rejected one is reused, back to
   *  pending with the new UTR and proof. */
  async resubmit(
    tenantId: string,
    id: string,
    fields: {
      utrReference: string | null;
      proofFileKey: string | null;
      paymentMode: PaymentMode | null;
      account: string | null;
      paidBy?: string | null;
      paymentDate: string;
      recordedBy: string | null;
    },
  ): Promise<LoadPaymentEntity | null> {
    const result = await this.payments.update(
      { tenantId, id, verificationStatus: 'rejected' },
      {
        ...fields,
        verificationStatus: 'pending',
        verifiedBy: null,
        verifiedAt: null,
        rejectionReason: null,
      },
    );
    return result.affected ? this.payments.findOneBy({ tenantId, id }) : null;
  }

  /** Receivables records the money itself on a row it had rejected — a load holds one payment
   *  per type, so that row takes the new receipt, already verified. */
  async recordOverRejected(
    tenantId: string,
    id: string,
    fields: {
      amount: string;
      utrReference: string;
      proofFileKey: string | null;
      paymentDate: string;
      recordedBy: string;
      verifiedAt: Date;
    },
  ): Promise<boolean> {
    const result = await this.payments.update(
      { tenantId, id, verificationStatus: 'rejected' },
      {
        ...fields,
        verificationStatus: 'verified',
        verifiedBy: fields.recordedBy,
        rejectionReason: null,
      },
    );
    return !!result.affected;
  }

  /** Loadsmart's Receivables matched the shipper's reported payment against the bank. */
  async markVerified(
    tenantId: string,
    id: string,
    verifiedBy: string,
    verifiedAt: Date,
  ): Promise<boolean> {
    const result = await this.payments.update(
      { tenantId, id, verificationStatus: 'pending' },
      { verificationStatus: 'verified', verifiedBy, verifiedAt },
    );
    return !!result.affected;
  }

  /** Verifies a payment the shipper recorded that nobody has checked yet (no status, or pending)
   *  — Receivables confirming a shipper's advance on a Loadsmart load. */
  async markReportedVerified(
    tenantId: string,
    id: string,
    verifiedBy: string,
    verifiedAt: Date,
  ): Promise<boolean> {
    const result = await this.payments
      .createQueryBuilder()
      .update()
      .set({ verificationStatus: 'verified', verifiedBy, verifiedAt })
      .where('tenant_id = :tenantId AND id = :id', { tenantId, id })
      .andWhere("(verification_status IS NULL OR verification_status = 'pending')")
      .execute();
    return !!result.affected;
  }

  /** The load's advance row as a Receivables advance ticket keeps it: verified, with the
   *  ticket's running total. Takes over a reported or rejected row, since a load holds one. */
  async saveFromTicket(
    existingId: string | null,
    data: {
      tenantId: string;
      loadId: string;
      arTicketId: string;
      amount: string;
      utrReference: string | null;
      proofFileKey: string | null;
      paymentDate: string;
      recordedBy: string | null;
      verifiedAt: Date;
    },
  ): Promise<string> {
    const verified = {
      arTicketId: data.arTicketId,
      amount: data.amount,
      utrReference: data.utrReference,
      paymentDate: data.paymentDate,
      verificationStatus: 'verified' as const,
      verifiedBy: data.recordedBy,
      verifiedAt: data.verifiedAt,
      rejectionReason: null,
    };
    if (existingId) {
      await this.payments.update(
        { tenantId: data.tenantId, id: existingId },
        // The shipper's own proof stays unless Receivables attached one.
        { ...verified, ...(data.proofFileKey ? { proofFileKey: data.proofFileKey } : {}) },
      );
      return existingId;
    }
    const saved = await this.payments.save(
      this.payments.create({
        ...verified,
        tenantId: data.tenantId,
        loadId: data.loadId,
        transporterId: null,
        paymentType: 'advance',
        proofFileKey: data.proofFileKey,
        recordedBy: data.recordedBy,
        dueDate: null,
      }),
    );
    return saved.id;
  }

  /** Marks an old advance row as now kept by its Receivables ticket. */
  async linkToTicket(tenantId: string, id: string, arTicketId: string): Promise<void> {
    await this.payments.update({ tenantId, id }, { arTicketId });
  }

  listByLoad(tenantId: string, loadId: string): Promise<LoadPaymentEntity[]> {
    return this.payments.find({ where: { tenantId, loadId }, order: { createdAt: 'ASC' } });
  }

  /** Keeps a future transporter-payables view queryable by transporterId without a join
   *  through loads — see LoadPaymentEntity's doc comment on the denormalized transporterId. */
  async listByTransporter(
    tenantId: string,
    transporterId: string,
    filters: { page: number; limit: number },
  ): Promise<[LoadPaymentEntity[], number]> {
    return this.payments.findAndCount({
      where: { tenantId, transporterId },
      order: { createdAt: 'DESC' },
      skip: (filters.page - 1) * filters.limit,
      take: filters.limit,
    });
  }
}
