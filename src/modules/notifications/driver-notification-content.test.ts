import { describe, expect, it } from 'vitest';
import { renderDriverMessage, renderStoredDriverMessage } from './driver-notification-content';
import { DRIVER_MESSAGE_PARAMS_KEY } from './notifications.constants';
import { DriverLoadAssignedMessageParams } from './notifications.types';

const oneLoad: DriverLoadAssignedMessageParams = {
  loadCount: 1,
  loadCode: 'LOAD-0552',
  from: 'Jaipur',
  to: 'Delhi',
  pickupAt: '2026-11-03T05:30:00.000Z',
  pickupDate: '2026-11-03',
  vehicleNumber: 'RJ14 AB 1234',
  fleetOwnerName: 'Sharma Logistics',
  fleetOwnerPhone: '9876543210',
};

describe('renderDriverMessage', () => {
  it('renders the invite in English and Hindi', () => {
    const message = {
      type: 'driver.account.invited' as const,
      params: { tenantName: 'Sharma Logistics' },
    };
    expect(renderDriverMessage(message, 'en')).toEqual({
      title: "You've been invited",
      body: 'Sharma Logistics has invited you to join their fleet. Open the app to accept or decline.',
    });
    expect(renderDriverMessage(message, 'hi')).toEqual({
      title: 'आपको आमंत्रण मिला है',
      body: 'Sharma Logistics ने आपको अपने फ्लीट से जुड़ने के लिए आमंत्रित किया है। स्वीकार या अस्वीकार करने के लिए ऐप खोलें।',
    });
  });

  it('renders one load as LS_N_0128 "New trip" in English', () => {
    expect(
      renderDriverMessage(
        {
          type: 'load.assigned',
          params: {
            ...oneLoad,
            loadingPoint: 'Plant 2, Jaipur',
            loadingContact: 'Ramesh, 9812345678',
          },
        },
        'en',
      ),
    ).toEqual({
      title: 'New trip: Jaipur to Delhi',
      body: 'Report at Plant 2, Jaipur by 3 Nov, 11:00 am. Contact Ramesh, 9812345678.',
    });
  });

  it('renders "New trip" in Hindi, with the reporting time in hi-IN', () => {
    const { title, body } = renderDriverMessage(
      {
        type: 'load.assigned',
        params: {
          ...oneLoad,
          loadingPoint: 'Plant 2, Jaipur',
          loadingContact: 'Ramesh, 9812345678',
        },
      },
      'hi',
    );
    expect(title).toBe('नई ट्रिप: Jaipur से Delhi');
    expect(body).toMatch(/^.+ तक Plant 2, Jaipur पर पहुँचें। संपर्क: Ramesh, 9812345678।$/);
  });

  it('drops missing "New trip" parts and counts several loads', () => {
    const bare = {
      ...oneLoad,
      from: null,
      pickupAt: null,
      pickupDate: null,
      vehicleNumber: null,
      fleetOwnerPhone: null,
    };
    expect(renderDriverMessage({ type: 'load.assigned', params: bare }, 'en')).toEqual({
      title: 'New trip',
      body: 'Load LOAD-0552 has been assigned to you.',
    });
    expect(
      renderDriverMessage(
        { type: 'load.assigned', params: { ...bare, loadingPoint: 'Plant 2, Jaipur' } },
        'en',
      ).body,
    ).toBe('Report at Plant 2, Jaipur.');
    const many = {
      ...bare,
      loadCount: 3,
      loadCode: null,
      fleetOwnerName: null,
      fleetOwnerPhone: '9876543210',
    };
    expect(renderDriverMessage({ type: 'load.assigned', params: many }, 'en').body).toBe(
      '3 loads have been assigned to you. Fleet owner: Fleet owner (9876543210)',
    );
    expect(renderDriverMessage({ type: 'load.assigned', params: many }, 'hi').body).toBe(
      '3 लोड आपको असाइन किए गए हैं। फ्लीट मालिक: फ्लीट मालिक (9876543210)',
    );
  });

  it('renders the POD reminder with and without a vehicle number', () => {
    expect(
      renderDriverMessage(
        {
          type: 'driver.trip.pod_reminder',
          params: { loadId: 'load-id-1', loadCode: 'LOAD-1', vehicleNumber: null },
        },
        'en',
      ).body,
    ).toBe(
      'Load LOAD-1 is at the unloading point. Upload the POD front and back once unloading is done.',
    );
    expect(
      renderDriverMessage(
        {
          type: 'driver.trip.pod_reminder',
          params: { loadId: 'load-id-1', loadCode: 'LOAD-1', vehicleNumber: 'RJ14' },
        },
        'hi',
      ).body,
    ).toBe(
      'लोड LOAD-1 (RJ14) अनलोडिंग पॉइंट पर है। अनलोडिंग पूरी होने के बाद POD के आगे और पीछे की फोटो अपलोड करें।',
    );
  });
});

describe('renderStoredDriverMessage', () => {
  it('re-renders a stored card from its messageParams', () => {
    const metadata = {
      loadIds: ['l1'],
      [DRIVER_MESSAGE_PARAMS_KEY]: { loadCode: 'LOAD-1', pointTitle: 'Gate 2', city: 'Pune' },
    };
    expect(renderStoredDriverMessage('load.loading_point_changed', metadata, 'hi')).toEqual({
      title: 'लोडिंग पॉइंट बदला गया',
      body: 'LOAD-1 का लोडिंग पॉइंट बदलकर Gate 2, Pune कर दिया गया है',
    });
  });

  it('leaves older cards and other types alone', () => {
    expect(renderStoredDriverMessage('load.assigned', { loadIds: ['l1'] }, 'hi')).toBeNull();
    expect(renderStoredDriverMessage('load.assigned', null, 'hi')).toBeNull();
    expect(
      renderStoredDriverMessage('vehicle.compliance_expired', { messageParams: {} }, 'hi'),
    ).toBeNull();
  });
});
