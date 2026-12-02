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
