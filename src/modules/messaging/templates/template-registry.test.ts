import { describe, expect, it } from 'vitest';
import {
  TEMPLATE_REGISTRY,
  TemplateKey,
  actionOfButtonTitle,
  flowButtonsOf,
  msg91BodyOf,
  offerActionsOf,
  renderTemplateBody,
} from './template-registry';

const keys = Object.keys(TEMPLATE_REGISTRY) as TemplateKey[];

describe('load-flow WhatsApp templates (catalog LS_N_…)', () => {
  it.each(keys)(
    '%s: tokens in body = variables in order; Meta / MSG91 body and button rules',
    (key) => {
      const definition = TEMPLATE_REGISTRY[key];
      const tokens = [...definition.body.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]);
      expect(tokens).toEqual([...definition.variables]);
      // A body must not start or end with a variable (MSG91 template help / Meta).
      expect(definition.body.trim()).not.toMatch(/^\{\{/);
      expect(definition.body.trim()).not.toMatch(/\}\}[.\s]*$/);
      expect(definition.body.length).toBeLessThanOrEqual(1024);
      // MSG91: at most 3 buttons, each up to 20 characters.
      const buttons = 'buttons' in definition ? definition.buttons : [];
      expect(buttons.length).toBeLessThanOrEqual(3);
      for (const button of buttons) expect(button.title.length).toBeLessThanOrEqual(20);
    },
  );

  it('gives the body to create in MSG91 with {{var_N}} in variable order', () => {
    expect(msg91BodyOf('LS_N_0120')).toBe(
      'New indent from {{var_1}}: {{var_2}} to {{var_3}}, {{var_4}}, reporting {{var_5}}. Contract rate ₹{{var_6}}. Will you take it?',
    );
  });

  it('renders the sent text for the log, and maps a tapped button title to its action', () => {
    const rateRequest = {
      from_address: 'Plot 12, Sector 34, Gurugram, Haryana 122004',
      to_address: 'Focal Point, Ludhiana, Punjab 141010',
      truck_type: '24 ft open body, 10 wheel, 18 t',
      reporting_time: '15 Nov, 10:00 am',
      close_time: '15 Nov, 9:00 am',
    };
    expect(renderTemplateBody('LS_N_0105', rateRequest)).toBe(
      '📋 *Rate request for your lane*\n\n' +
        'As per your lane preferences with Loadsmart, here are the load details:\n\n' +
        '📍 From: Plot 12, Sector 34, Gurugram, Haryana 122004\n' +
        '🟢 To: Focal Point, Ludhiana, Punjab 141010\n' +
        '🚛 Truck: 24 ft open body, 10 wheel, 18 t\n' +
        '🗓️ Reporting: 15 Nov, 10:00 am\n' +
        '⏳ Bidding closes: *15 Nov, 9:00 am*\n\n' +
        'Tap Give rate to send your rate.',
    );
    // ls_n_0105_rate_request_lane is created with named parameters, as in MSG91's sample.
    expect(msg91BodyOf('LS_N_0105')).toContain('{{from_address}}');
    expect(msg91BodyOf('LS_N_0105')).toContain('*{{close_time}}*');
    // Give rate is the template's Flow button (button_1); Reject a quick reply.
    expect(flowButtonsOf('LS_N_0105')).toEqual([{ position: 1 }]);
    expect(offerActionsOf('LS_N_0105')).toEqual(['give_rate', 'reject']);
    expect(actionOfButtonTitle('LS_N_0105', 'Reject')).toBe('reject');
    // The target-price rate offer is unchanged under its new key.
    expect(offerActionsOf('LS_N_0105_RATE_OFFER')).toEqual(['accept', 'negotiate', 'reject']);
    expect(flowButtonsOf('LS_N_0105_RATE_OFFER')).toEqual([]);
    // A rate offer logged as LS_N_0105 before the rename still resolves its taps.
    expect(actionOfButtonTitle('LS_N_0105', 'negotiate')).toBe('negotiate');
    expect(actionOfButtonTitle('LS_N_0069', 'Accept memo')).toBe('accept');
    expect(actionOfButtonTitle('LS_N_0069', 'View memo')).toBeNull();
    expect(actionOfButtonTitle('LS_N_0115', 'Sent by courier')).toBeNull();
  });
});
