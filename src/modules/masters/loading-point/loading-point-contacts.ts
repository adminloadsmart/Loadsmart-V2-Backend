/** U50 · a loading point's points of contact. The first is the primary one; it is mirrored onto
 *  the contact_person_* columns, which the load memo, Post a Load and tracking read. */
export interface LoadingPointContact {
  fullName: string | null;
  designation: string | null;
  phone: string | null;
  email: string | null;
}

/** What a client sends for one contact (each field already trimmed by the validator). */
export interface LoadingPointContactInput {
  fullName?: string | null;
  designation?: string | null;
  phone: string;
  email?: string | null;
}

interface FlatContact {
  contactPersonName?: string | null;
  contactPersonNumber?: string | null;
  contactPersonEmail?: string | null;
}

const blankToNull = (value: string | null | undefined) => value?.trim() || null;

export const toContact = (input: LoadingPointContactInput): LoadingPointContact => ({
  fullName: blankToNull(input.fullName),
  designation: blankToNull(input.designation),
  phone: blankToNull(input.phone),
  email: blankToNull(input.email),
});

/** The contact_person_* columns for a list of contacts — its first (primary) one. */
export function primaryContactColumns(contacts: readonly LoadingPointContact[]) {
  const primary = contacts[0];
  return {
    contactPersonName: primary?.fullName ?? null,
    contactPersonNumber: primary?.phone ?? null,
    contactPersonEmail: primary?.email ?? null,
  };
}

/** The single contact the older flat fields describe, or none when they are all empty. */
function flatContact(flat: FlatContact, designation: string | null): LoadingPointContact | null {
  const contact = {
    fullName: blankToNull(flat.contactPersonName),
    designation,
    phone: blankToNull(flat.contactPersonNumber),
    email: blankToNull(flat.contactPersonEmail),
  };
  return contact.fullName || contact.phone || contact.email ? contact : null;
}

/** On create: the contacts sent, else the one the flat fields (bulk upload, older clients) give. */
export function contactsOnCreate(
  contacts: readonly LoadingPointContactInput[] | undefined,
  flat: FlatContact,
) {
  const list = contacts
    ? contacts.map(toContact)
    : [flatContact(flat, null)].filter((contact) => contact !== null);
  return { contacts: list, ...primaryContactColumns(list) };
}

/** On update: a sent list replaces the contacts; flat fields alone edit only the primary one and
 *  keep the others. Nothing sent → no change. */
export function contactsOnUpdate(
  contacts: readonly LoadingPointContactInput[] | undefined,
  flat: FlatContact,
  existing: { contacts: readonly LoadingPointContact[] } & Required<FlatContact>,
) {
  if (contacts !== undefined) {
    const list = contacts.map(toContact);
    return { contacts: list, ...primaryContactColumns(list) };
  }
  const touched =
    flat.contactPersonName !== undefined ||
    flat.contactPersonNumber !== undefined ||
    flat.contactPersonEmail !== undefined;
  if (!touched) return {};
  const primary = flatContact(
    {
      contactPersonName:
        flat.contactPersonName === undefined ? existing.contactPersonName : flat.contactPersonName,
      contactPersonNumber:
        flat.contactPersonNumber === undefined
          ? existing.contactPersonNumber
          : flat.contactPersonNumber,
      contactPersonEmail:
        flat.contactPersonEmail === undefined
          ? existing.contactPersonEmail
          : flat.contactPersonEmail,
    },
    existing.contacts[0]?.designation ?? null,
  );
  const list = [...(primary ? [primary] : []), ...existing.contacts.slice(1)];
  return { contacts: list, ...primaryContactColumns(list) };
}
