/** Which master a trip end is saved under — the tracking service's two place kinds. */
export type TripPlaceKind = 'loading_point' | 'customer_address';

/** A trip end found in a master by its exact name. */
export interface TripImportMasterPlace {
  kind: TripPlaceKind;
  match: 'master';
  id: string;
  name: string;
  address: string;
  city: string | null;
  lat: number | null;
  lng: number | null;
}

/** A trip end found on Google, saved to the master only when the import runs. */
export interface TripImportNewPlace {
  kind: TripPlaceKind;
  match: 'new';
  /** The name as typed in the sheet — the new master's title / location. */
  name: string;
  /** Google's formatted address. */
  address: string;
  city: string;
  state: string;
  pinCode: string;
  lat: number;
  lng: number;
  googlePlaceId: string | null;
}

export type TripImportPlace = TripImportMasterPlace | TripImportNewPlace;

export type TripVahanStatus =
  'verified' | 'non_compliant' | 'not_found' | 'manual_review' | 'unavailable';
export type TripLicenceStatus = 'verified' | 'manual_review' | 'not_found' | 'unavailable';

/** One row ready to import: the Create trip payload (POST /trips on tracking), with each place
 *  either a master or a Google result still to be saved. */
export interface TripImportTrip {
  customerId?: string;
  customerName?: string;
  source: TripImportPlace;
  destination: TripImportPlace;
  vehicleNumber: string;
  driverPhone: string;
  lrNumber?: string;
  vahanStatus?: TripVahanStatus;
  /** The truck's RC photo (storage key, masters/vehicle/<tenant>/…), uploaded on the review
   *  screen when VAHAN couldn't verify the truck — the trip then goes for a manual check, as
   *  from Create trip. */
  rcKey?: string;
  loading?: { reportingAt?: string };
  delivery?:
    | { mode: 'reporting'; reportingAt?: string }
    | { mode: 'appointment'; appointmentId?: string; slotFrom?: string; slotTo?: string };
  driver?: {
    licenceNumber?: string;
    dateOfBirth?: string;
    name?: string;
    licenceStatus?: TripLicenceStatus;
  };
  transporter?: { name?: string; phone?: string };
  ewayBill?: { number: string; validTill?: string };
}

export interface TripImportIssue {
  /** The sheet header the issue is about, when it is one cell. */
  column?: string;
  message: string;
}

export interface TripImportPreviewRow {
  /** The sheet's own row number. */
  row: number;
  /** ready: imports as is; warning: imports, with something to know (or once its RC is
   *  uploaded, see needsRc); invalid: won't import. */
  status: 'ready' | 'warning' | 'invalid';
  /** VAHAN couldn't verify the truck: the row imports only with its RC photo (`trip.rcKey`). */
  needsRc: boolean;
  errors: TripImportIssue[];
  warnings: TripImportIssue[];
  vehicleNumber: string | null;
  driverPhone: string | null;
  /** The resolved trip; null on an invalid row. */
  trip: TripImportTrip | null;
}

export interface TripImportPreview {
  total: number;
  readyRows: number;
  warningRows: number;
  invalidRows: number;
  columnMapping: Record<string, string>;
  ignoredColumns: string[];
  rows: TripImportPreviewRow[];
}

export interface TripImportResult {
  /** Position in the request's `trips`. */
  index: number;
  vehicleNumber: string;
  status: 'created' | 'failed';
  tripId?: string | null;
  tripCode?: string | null;
  message?: string;
}

export interface TripImportReport {
  total: number;
  created: number;
  failed: number;
  /** Places added to the masters by this import. */
  newLoadingPoints: number;
  newDeliveryPoints: number;
  results: TripImportResult[];
}
