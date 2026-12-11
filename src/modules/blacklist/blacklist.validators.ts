import { z } from 'zod';
import { BLACKLIST_CANDIDATE_TYPES, BLACKLIST_PARTY_TYPES } from './blacklist.types';

const reason = z.string().trim().min(1, 'Say what happened').max(500);

export const blacklistValidators = {
  candidates: z.object({ query: z.object({ type: z.enum(BLACKLIST_CANDIDATE_TYPES) }) }),
  truck: z.object({ query: z.object({ number: z.string().trim().min(1).max(20) }) }),
  create: z.object({
    body: z
      .object({
        partyType: z.enum(BLACKLIST_PARTY_TYPES),
        partyId: z.string().uuid().nullish(),
        truckNumber: z.string().trim().max(20).nullish(),
        reasonCode: z.string().trim().min(1, 'Pick a reason').max(100),
        reason,
      })
      .strict()
      .superRefine((value, ctx) => {
        const field = value.partyType === 'truck' ? 'truckNumber' : 'partyId';
        if (!value[field]) {
          ctx.addIssue({ code: 'custom', path: [field], message: 'Pick who to blacklist' });
        }
      }),
  }),
  lift: z.object({
    params: z.object({ entryId: z.string().uuid() }),
    body: z.object({ reason }).strict(),
  }),
};
