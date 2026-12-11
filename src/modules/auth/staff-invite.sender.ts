import { TemplatesRepository } from '../notifications/templates/templates.repository';
import { Msg91Client } from '../../adapters/msg91.client';
import { appUrl } from '../notifications/utils/app-url';
import { FRONTEND_PATHS } from '../notifications/notifications.constants';
import { env } from '../../config/env';
import { useDevOtpBypass } from './auth.constants';

export interface StaffInvite {
  phoneNumber: string;
  email: string | null;
  fullName: string | null;
  inviterName: string;
  // Plain-language list of what the team can do (RoleService.describePermissions), never the role.
  capabilitySummary: string;
  /** The password email already told them they were added — only the SMS goes. */
  skipEmail?: boolean;
}

export interface StaffCredentials {
  email: string;
  fullName: string | null;
  phoneNumber: string;
  password: string;
  /** Added by the admin, or the password was reset by the admin. */
  reason: 'created' | 'reset';
  /** The Super Admin who added them or reset the password (the templates name them). */
  actorName: string;
}

const CREDENTIALS_TEMPLATE_KEYS = {
  created: 'MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_INVITE',
  reset: 'MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_PASSWORD_RESET',
} as const;

/** "11 Dec 2026, 3:45 pm IST" — the time the reset email prints. */
function formatResetAt(date: Date): string {
  const text = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${text.replace(/\b(am|pm)\b/i, (m) => m.toLowerCase())} IST`;
}

// The org name the shared team-invite templates print — staff join Loadsmart itself.
const LOADSMART_ORG_NAME = 'Loadsmart';

/**
 * Tells a new team member they've been added and should sign in with their mobile number (OTP —
 * staff have no password). Sent straight through MSG91 rather than the notifications module: that
 * pipeline is tenant-scoped (recipients, preferences and quiet hours are all keyed by tenant) and
 * staff have no tenant.
 *
 * Reuses the org teammate-invite templates (MSG91_SMS_TEMPLATE_TEAM_INVITE /
 * MSG91_EMAIL_TEMPLATE_TEAM_INVITE) with org_name "Loadsmart" — Indian SMS needs a DLT-approved
 * template, so a new one would block release. Best-effort: each channel is skipped when its
 * template isn't configured and a failure is logged, never thrown — the hire must stand either way.
 */
export class StaffInviteSender {
  constructor(
    private readonly msg91Client: Msg91Client,
    private readonly templateIds: TemplatesRepository,
  ) {}

  async send(invite: StaffInvite): Promise<void> {
    const sends: Promise<void>[] = [];
    const [smsTemplateId, emailTemplateId] = await Promise.all([
      this.templateIds.getTemplateId('MSG91_SMS_TEMPLATE_TEAM_INVITE'),
      this.templateIds.getTemplateId('MSG91_EMAIL_TEMPLATE_TEAM_INVITE'),
    ]);
    if (smsTemplateId) {
      sends.push(
        this.msg91Client.sendTransactional(
          invite.phoneNumber,
          { var1: LOADSMART_ORG_NAME },
          smsTemplateId,
        ),
      );
    }
    if (invite.email && emailTemplateId && !invite.skipEmail) {
      sends.push(
        this.msg91Client.sendEmail(
          { email: invite.email, name: invite.fullName },
          {
            first_name: (invite.fullName ?? '').trim().split(/\s+/)[0] || 'there',
            inviter_name: invite.inviterName,
            org_name: LOADSMART_ORG_NAME,
            capability_summary: invite.capabilitySummary,
            cta_url: appUrl(FRONTEND_PATHS.login),
          },
          emailTemplateId,
        ),
      );
    }
    const results = await Promise.allSettled(sends);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.warn('Failed to send a team-member invite', result.reason);
      }
    }
  }

  /**
   * Emails a team member their password: `team_member_invite` for a new hire,
   * `team_member_password_reset` for an admin's reset. Both carry the login link, the work email
   * and the password. Unlike the invite this THROWS when the email can't go — the caller must not
   * leave a member whose password nobody received. Template ids: MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_INVITE
   * and MSG91_EMAIL_TEMPLATE_TEAM_MEMBER_PASSWORD_RESET (notification_templates). Variables:
   * user_name, org_name, email, password, login_url, plus inviter_name (invite) or admin_name and
   * reset_at (reset). With the dev OTP bypass (no MSG91 key) nothing is sent: the password is
   * logged instead.
   */
  async sendCredentials(credentials: StaffCredentials): Promise<void> {
    if (useDevOtpBypass()) {
      console.warn(
        `[dev] team member password for ${credentials.email} (${credentials.phoneNumber}): ${credentials.password}`,
      );
      return;
    }
    const templateId = await this.templateIds.getTemplateId(
      CREDENTIALS_TEMPLATE_KEYS[credentials.reason],
    );
    const baseUrl = env.adminConsoleBaseUrl ?? env.frontendBaseUrl;
    const common = {
      user_name: (credentials.fullName ?? '').trim() || 'there',
      org_name: LOADSMART_ORG_NAME,
      email: credentials.email,
      password: credentials.password,
      login_url: baseUrl ? `${baseUrl}${FRONTEND_PATHS.login}` : '',
    };
    const variables =
      credentials.reason === 'created'
        ? { ...common, inviter_name: credentials.actorName }
        : { ...common, admin_name: credentials.actorName, reset_at: formatResetAt(new Date()) };
    await this.msg91Client.sendEmail(
      { email: credentials.email, name: credentials.fullName },
      variables,
      templateId,
    );
  }
}
