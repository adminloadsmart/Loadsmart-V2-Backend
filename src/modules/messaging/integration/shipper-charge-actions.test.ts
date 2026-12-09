import { describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../../shared/errors';
import { WhatsappInboundEntity } from '../entities/whatsapp-inbound.entity';
import { RecipientLoadContext } from '../router/reply-router.ports';
import { ShipperLoadStore } from './load-notices.interface';
import { ShipperReplyActions } from './shipper-reply-actions';

const context: RecipientLoadContext = {
  tenantId: 't1',
  loadId: 'load-1',
  loadRef: 'LOAD-0042',
  recipientKind: 'shipper_user',
  recipientRefId: 'u1',
  messageLogId: 'log-1',
};
const inbound = {} as WhatsappInboundEntity;

function actionsWith(decideCharge = vi.fn().mockResolvedValue(undefined)) {
  const store = {
    findUser: async () => ({ id: 'u1', tenantId: 't1' }),
    findLoad: async () => ({
      tenantId: 't1',
      loadId: 'load-1',
      loadCode: 'LOAD-0042',
      vehicleNumber: null,
      driverName: null,
    }),
    templateKeyOfMessage: async () => 'LS_N_0078',
    chargeOfMessage: async () => 'charge-1',
    chargeBeingQueried: async () => 'charge-1',
  } as unknown as ShipperLoadStore;
  return {
    decideCharge,
    actions: new ShipperReplyActions(store, {} as never, {} as never, undefined, undefined, {
      decideCharge,
    }),
  };
}

describe('LS_N_0078 on WhatsApp', () => {
  it('Approve charge approves the charge for the tapping user', async () => {
    const { actions, decideCharge } = actionsWith();
    const outcome = await actions.applyOfferAction(context, 'accept', inbound);
    expect(decideCharge).toHaveBeenCalledWith('t1', 'u1', 'load-1', 'charge-1', {
      decision: 'approved',
    });
    expect(outcome).toMatchObject({
      resolution: 'accepted',
      confirmationText: 'Approved. Thank you.',
    });
  });

  it('Raise query asks for the question and decides nothing yet', async () => {
    const { actions, decideCharge } = actionsWith();
    const outcome = await actions.applyOfferAction(context, 'raise_query', inbound);
    expect(outcome).toMatchObject({ confirmationText: 'Type your question', asksFor: 'question' });
    expect(decideCharge).not.toHaveBeenCalled();
  });

  it('the typed question queries the charge', async () => {
    const { actions, decideCharge } = actionsWith();
    const outcome = await actions.applyQuestion(context, 'Why 1500?', inbound);
    expect(decideCharge).toHaveBeenCalledWith('t1', 'u1', 'load-1', 'charge-1', {
      decision: 'queried',
      reason: 'Why 1500?',
    });
    expect(outcome).toMatchObject({
      resolution: 'accepted',
      confirmationText: 'Got it. Our team will call you.',
    });
  });

  it('asks again for a question over 500 characters, without querying', async () => {
    const { actions, decideCharge } = actionsWith();
    const outcome = await actions.applyQuestion(context, 'x'.repeat(501), inbound);
    expect(outcome).toMatchObject({ resolution: 'validation_failed', asksFor: 'question' });
    expect(decideCharge).not.toHaveBeenCalled();
  });

  it('a charge that already moved on comes back as late, not an error', async () => {
    const { actions } = actionsWith(
      vi.fn().mockRejectedValue(new ConflictError('This charge is already approved')),
    );
    const outcome = await actions.applyQuestion(context, 'Why?', inbound);
    expect(outcome.resolution).toBe('late');
  });
});
