import { ArchivedFilter } from '../../../shared/archive/archive-filter';
import { PaginationInput } from '../../../shared/utils/pagination';
import { LoadingPointStatus } from './loading-point.types';
import { LocationSource } from '../../../shared/constants/location-source';
import type { LoadingPointContact, LoadingPointContactInput } from './loading-point-contacts';

/** Settings redesign fields shared by create/update input. */
interface LoadingPointSiteFields {
  googlePlaceId?: string | null;
  geofenceRadiusM?: number | null;
  /** 'HH:mm' (24:00 allowed). */
  gateOpensAt?: string | null;
  gateClosesAt?: string | null;
  /** Loading time the plant commits to, in hours (Shipper Analytics). */
  declaredTurnaroundHours?: number | null;
  notes?: string | null;
}

export interface CreateLoadingPointInput extends LoadingPointSiteFields {
  title: string;
  addressLine1?: string;
  addressLine2?: string;
  landmark?: string;
  areaLocality?: string;
  city: string;
  state: string;
  pinCode: string;
  latitude?: number;
  longitude?: number;
  contactPersonName?: string;
  contactPersonNumber?: string;
  contactPersonEmail?: string;
  contacts?: LoadingPointContactInput[];
}

export interface UpdateLoadingPointInput extends LoadingPointSiteFields {
  title?: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  landmark?: string | null;
  areaLocality?: string | null;
  city?: string;
  state?: string;
  pinCode?: string;
  latitude?: number | null;
  longitude?: number | null;
  contactPersonName?: string | null;
  contactPersonNumber?: string | null;
  contactPersonEmail?: string | null;
  contacts?: LoadingPointContactInput[];
  status?: 'active' | 'inactive';
}

export interface ListLoadingPointsInput extends PaginationInput {
  search?: string;
  city?: string;
  status?: LoadingPointStatus;
  archived?: ArchivedFilter;
}

export interface ListLoadingPointCitiesInput {
  status?: LoadingPointStatus;
}

export interface ListLoadingPointsQuery {
  page?: string | number;
  limit?: string | number;
  search?: string;
  city?: string;
  status?: string;
}

export interface CreateLoadingPointData {
  tenantId: string;
  title: string;
  addressLine1: string | null;
  googlePlaceId: string | null;
  locationSource: LocationSource;
  geofenceRadiusM: number;
  gateOpensAt: string | null;
  gateClosesAt: string | null;
  declaredTurnaroundHours: string | null;
  notes: string | null;
  addressLine2: string | null;
  landmark: string | null;
  areaLocality: string | null;
  city: string;
  state: string;
  pinCode: string;
  latitude: string | null;
  longitude: string | null;
  contactPersonName: string | null;
  contactPersonNumber: string | null;
  contactPersonEmail: string | null;
  contacts: LoadingPointContact[];
  status: LoadingPointStatus;
  approvedBy: string | null;
  approvedAt: Date | null;
  rejectionReason: string | null;
  createdBy: string | null;
}

export interface UpdateLoadingPointData {
  title?: string;
  addressLine1?: string | null;
  googlePlaceId?: string | null;
  locationSource?: LocationSource;
  geofenceRadiusM?: number;
  gateOpensAt?: string | null;
  gateClosesAt?: string | null;
  declaredTurnaroundHours?: string | null;
  notes?: string | null;
  addressLine2?: string | null;
  landmark?: string | null;
  areaLocality?: string | null;
  city?: string;
  state?: string;
  pinCode?: string;
  latitude?: string | null;
  longitude?: string | null;
  contactPersonName?: string | null;
  contactPersonNumber?: string | null;
  contactPersonEmail?: string | null;
  contacts?: LoadingPointContact[];
  status?: 'active' | 'inactive';
  updatedBy?: string | null;
}

export interface ListLoadingPointsFilters {
  page: number;
  limit: number;
  search?: string;
  city?: string;
  status?: LoadingPointStatus;
  archived?: ArchivedFilter;
}

export interface LoadingPointParams {
  loadingPointId: string;
}
