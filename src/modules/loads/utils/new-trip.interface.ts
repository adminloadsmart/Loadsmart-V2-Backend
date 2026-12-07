/** LS_N_0128 "New trip" — where and when the driver reports, and who meets the truck there. Read
 *  from a load with its origin relations (LoadRepository.findDetailById). */
export interface NewTripDetails {
  /** "Plant 2, Gurugram": the loading point's name and city, else the posted pickup address. */
  loadingPoint: string | null;
  /** When the truck must report: the posting's pickup time. */
  reportingAt: Date | null;
  /** The requisition's pickup date (YYYY-MM-DD) when there is no reporting time. */
  reportingDate: string | null;
  /** "Ramesh, 9876543210": the load's loading contact, else the loading point master's. */
  loadingContact: string | null;
  /** The loading point for Google Maps, URL-encoded: "lat,lng", else its address — the
   *  WhatsApp Get directions button's {{1}}. */
  directionsDestination: string | null;
  /** The full Google Maps directions link to it (the driver app's Get directions). */
  directionsUrl: string | null;
}

/** LS_N_0131 "Delivery point": where the driver unloads and who receives (push and WhatsApp). */
export interface DeliveryPointDetails {
  /** "Asian Paints DC, Bhiwandi": the delivery point's name and city, else the posted drop. */
  unloadingPoint: string | null;
  receiverName: string | null;
  receiverPhone: string | null;
  /** "5 Dec, 10:00–12:00": the warehouse appointment's date and slot; null without one. */
  slot: string | null;
  /** The drop for Google Maps, URL-encoded ("lat,lng", else its address) — Get directions' {{1}}. */
  directionsDestination: string | null;
  /** The full Google Maps directions link (the driver app's Get directions). */
  directionsUrl: string | null;
}
