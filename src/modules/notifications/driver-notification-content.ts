import { formatDate } from '../../shared/i18n/format';
import { Locale } from '../../shared/i18n/locales';
import { isMessageKey, t } from '../../shared/i18n/translate';
import { DRIVER_MESSAGE_PARAMS_KEY } from './notifications.constants';
import {
  DriverLoadAssignedMessageParams,
  DriverMessage,
  DriverMessageRenderers,
  DriverMessageText,
} from './notifications.types';

/** LS_N_0128 "New trip" (one load): title `New trip: {origin} to {destination}`, body `Report at
 *  {loading_point} by {reporting_time}. Contact {loading_contact}.` — a part that isn't known is
 *  left out. */
function newTripText(params: DriverLoadAssignedMessageParams, locale: Locale): DriverMessageText {
  const title =
    params.from && params.to
      ? t(locale, 'driverNotifications.loadAssigned.newTripTitle', {
          from: params.from,
          to: params.to,
        })
      : t(locale, 'driverNotifications.loadAssigned.newTripTitleNoRoute');
  const reportingTime = params.pickupAt
    ? formatDate(params.pickupAt, locale, {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
    : params.pickupDate;
  const loadingPoint = params.loadingPoint ?? null;
  let report: string;
  if (loadingPoint && reportingTime) {
    report = t(locale, 'driverNotifications.loadAssigned.reportAtBy', {
      loadingPoint,
      reportingTime,
    });
  } else if (loadingPoint) {
    report = t(locale, 'driverNotifications.loadAssigned.reportAt', { loadingPoint });
  } else if (reportingTime) {
    report = t(locale, 'driverNotifications.loadAssigned.reportBy', { reportingTime });
  } else {
    report = t(locale, 'driverNotifications.loadAssigned.newTripBody', {
      loadCode: params.loadCode ?? '',
    });
  }
  const contact = params.loadingContact
    ? t(locale, 'driverNotifications.loadAssigned.contact', {
        loadingContact: params.loadingContact,
      })
    : null;
  return { title, body: [report, contact].filter(Boolean).join(' ') };
}

function loadAssignedText(
  params: DriverLoadAssignedMessageParams,
  locale: Locale,
): DriverMessageText {
  if (params.loadCount === 1 && params.loadCode) return newTripText(params, locale);
  const message = t(locale, 'driverNotifications.loadAssigned.bodyMany', {
    count: params.loadCount,
  });

  const body = params.fleetOwnerPhone
    ? t(locale, 'driverNotifications.loadAssigned.withFleetOwner', {
        message,
        fleetOwner: t(locale, 'driverNotifications.loadAssigned.fleetOwner', {
          name:
            params.fleetOwnerName ??
            t(locale, 'driverNotifications.loadAssigned.fleetOwnerFallbackName'),
          phoneNumber: params.fleetOwnerPhone,
        }),
      })
    : message;
  return { title: t(locale, 'driverNotifications.loadAssigned.title'), body };
}

/** A load document's name in the driver's language ("POD", "signed LR"); the raw type when it
 *  has no name. */
function documentNameOf(docType: string, locale: Locale): string {
  const key = `driverNotifications.documentNames.${docType}`;
  return isMessageKey(key) ? t(locale, key) : docType;
}

const RENDERERS: DriverMessageRenderers = {
  // LS_N_0129 — title `Send the {{doc_type}} again`, body `The photo wasn't accepted:
  // {{reject_reason}}.`; the app's Upload again opens the document on the load.
  'driver.trip.document_rejected': (params, locale) => ({
    title: t(locale, 'driverNotifications.documentRejected.title', {
      docType: documentNameOf(params.docType, locale),
    }),
    body: t(locale, 'driverNotifications.documentRejected.body', {
      rejectReason: params.rejectReason,
    }),
  }),
  // LS_N_0130 — title `Papers approved`, body `You can leave for {{destination}}.`; Get directions
  // in the app opens the unloading location.
  'driver.trip.papers_approved': (params, locale) => ({
    title: t(locale, 'driverNotifications.papersApproved.title'),
    body: t(locale, 'driverNotifications.papersApproved.body', {
      destination:
        params.destination ?? t(locale, 'driverNotifications.deliveryPoint.theUnloadingPoint'),
    }),
  }),
  // LS_N_0131 — title `Deliver at {{unloading_point}}`, body `Receiver {{receiver_name}},
  // {{receiver_phone}}. Slot {{slot}}.` (each part only when known); Get directions in the app.
  'driver.trip.delivery_point': (params, locale) => {
    const receiver = [params.receiverName, params.receiverPhone].filter(Boolean).join(', ');
    return {
      title: t(locale, 'driverNotifications.deliveryPoint.title', {
        unloadingPoint:
          params.unloadingPoint ?? t(locale, 'driverNotifications.deliveryPoint.theUnloadingPoint'),
      }),
      body: [
        receiver ? t(locale, 'driverNotifications.deliveryPoint.receiver', { receiver }) : '',
        params.slot
          ? t(locale, 'driverNotifications.deliveryPoint.slot', { slot: params.slot })
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    };
  },
  // LS_N_0133 — title `Trip cancelled`, body `Don't go to {{loading_point}}. Truck
  // {{vehicle_no}} is no longer needed.`; the app's See my trips opens the trip list.
  'driver.trip.cancelled': (params, locale) => ({
    title: t(locale, 'driverNotifications.tripCancelled.title'),
    body: t(locale, 'driverNotifications.tripCancelled.body', {
      loadingPoint:
        params.loadingPoint ?? t(locale, 'driverNotifications.tripCancelled.theLoadingPoint'),
      vehicleNumber: params.vehicleNumber ?? params.loadCode,
    }),
  }),
  'driver.account.invited': (params, locale) => ({
    title: t(locale, 'driverNotifications.invited.title'),
    body: t(locale, 'driverNotifications.invited.body', { ...params }),
  }),
  'driver.account.join_approved': (params, locale) => ({
    title: t(locale, 'driverNotifications.joinApproved.title'),
    body: t(locale, 'driverNotifications.joinApproved.body', { ...params }),
  }),
  'driver.account.join_rejected': (params, locale) => ({
    title: t(locale, 'driverNotifications.joinRejected.title'),
    body: t(locale, 'driverNotifications.joinRejected.body', { ...params }),
  }),
  // LS_N_0132 — title `Send the POD`, body `After unloading, take photos of the POD, front and
  // back.`; the app's Upload POD opens the load's POD upload.
  'driver.trip.pod_reminder': (_params, locale) => ({
    title: t(locale, 'driverNotifications.podReminder.title'),
    body: t(locale, 'driverNotifications.podReminder.body'),
  }),
  'load.assigned': loadAssignedText,
  'load.loading_contact_changed': (params, locale) => ({
    title: t(locale, 'driverNotifications.loadingContactChanged.title'),
    body: t(locale, 'driverNotifications.loadingContactChanged.body', { ...params }),
  }),
  'load.loading_point_changed': (params, locale) => ({
    title: t(locale, 'driverNotifications.loadingPointChanged.title'),
    body: t(locale, 'driverNotifications.loadingPointChanged.body', { ...params }),
  }),
};

/** A driver notification's title/body in `locale` — for push (the device session's language)
 *  and for the in-app list (the request's Accept-Language). */
export function renderDriverMessage(message: DriverMessage, locale: Locale): DriverMessageText {
  const render = RENDERERS[message.type] as (
    params: DriverMessage['params'],
    locale: Locale,
  ) => DriverMessageText;
  return render(message.params, locale);
}

/** The stored notification re-rendered in `locale`, or null when it predates translation (no
 *  saved params) or isn't a driver message type — those keep their stored text. */
export function renderStoredDriverMessage(
  type: string,
  metadata: Record<string, unknown> | null,
  locale: Locale,
): DriverMessageText | null {
  const params = metadata?.[DRIVER_MESSAGE_PARAMS_KEY];
  if (!(type in RENDERERS) || !params || typeof params !== 'object') return null;
  return renderDriverMessage({ type, params } as DriverMessage, locale);
}
