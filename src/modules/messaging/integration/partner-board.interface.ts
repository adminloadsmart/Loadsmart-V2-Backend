import type { TemplateKey } from '../templates/template-registry';

/** The requirement one broker gets for a Loadsmart load (partner-board-notifier.ts): the
 *  template, its catalog variables, and the same text for a session message. */
export interface RequirementMessage {
  templateKey: Extract<
    TemplateKey,
    'LS_N_0105' | 'LS_N_0105_V2' | 'LS_N_0105_RATE_OFFER' | 'BROKER_LOAD_REQUEST'
  >;
  variables: Record<string, string>;
  sessionBodyText: string;
}
