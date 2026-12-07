interface CityState {
  city?: string | null;
  state?: string | null;
}

/** Same city and state, ignoring case and stray spaces. */
export function sameCity(a: CityState, b: CityState): boolean {
  const norm = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();
  return norm(a.city) === norm(b.city) && norm(a.state) === norm(b.state);
}

/** The refusal for a place outside the posted city. `side`: "a loading point" / "an unloading point". */
export function cityLockedMessage(posted: CityState, side: string): string {
  return `The city can't change — pick ${side} in ${[posted.city, posted.state].filter(Boolean).join(', ')}`;
}
