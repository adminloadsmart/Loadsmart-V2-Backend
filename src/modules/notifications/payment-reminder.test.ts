import { describe, expect, it } from 'vitest';
import { NOTIFICATION_CATALOG } from './catalog/notification-catalog';
import { TEMPLATE_REGISTRY } from '../messaging/templates/template-registry';

const context = {
  loadId: 'load-1',
  loadCode: 'LOAD-0042',
  invoiceId: 'inv-1',
  invoiceNumber: 'LSI-10042',
  amount: '₹1,25,000',
  dueDate: '2026-12-30',
  daysOverdue: 0,
  remindedAt: 1000,
  createdBy: 'user-1',
};

describe('LS_N_0091 — payment reminder', () => {
  it('is P2 normally and P1 once overdue, in app only, to the account and the poster', () => {
    const due = NOTIFICATION_CATALOG['load.payment_reminder'];
    const overdue = NOTIFICATION_CATALOG['load.payment_overdue_reminder'];
    expect(due.severity).toBe('p2_action');
    expect(overdue.severity).toBe('p1_critical');
    expect(due.channels).toEqual([]);
    expect(due.alsoNotifyUserId?.(context)).toBe('user-1');
  });

  it('sends one card per tap, not one per invoice', () => {
    const definition = NOTIFICATION_CATALOG['load.payment_reminder'];
    expect(definition.dedupeKey(context)).not.toBe(
      definition.dedupeKey({ ...context, remindedAt: 2000 }),
    );
  });

  it('reads "amount due on date" before the due date, with Record payment', () => {
    const content = NOTIFICATION_CATALOG['load.payment_reminder'].buildContent(context);
    expect(content.title).toBe('₹1,25,000 due on 30 Dec');
    expect(content.body).toContain('Already paid? Record it so we can match it.');
    expect(content.metadata).toMatchObject({
      cta_label: 'Record payment',
      cta_action: 'record_payment',
      cta_path: '/loads/load-1',
    });
  });

  it('titles an overdue invoice with the days overdue', () => {
    const overdue = NOTIFICATION_CATALOG['load.payment_overdue_reminder'];
    expect(overdue.buildContent({ ...context, daysOverdue: 3 }).title).toBe(
      'Invoice LSI-10042 is 3 days overdue',
    );
    expect(overdue.buildContent({ ...context, daysOverdue: 1 }).title).toBe(
      'Invoice LSI-10042 is 1 day overdue',
    );
  });

  it('has a WhatsApp template with the PDF header and a Record payment Flow button', () => {
    const template = TEMPLATE_REGISTRY.LS_N_0091;
    expect(template.headerDocument).toBe(true);
    expect(template.variables).toEqual(['lr_no', 'invoice_no', 'amount', 'due_date']);
    expect(template.buttons).toEqual([{ title: 'Record payment', flow: true }]);
  });
});
