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
   * Emails a team member their password (new hire, or an admin's reset): the login link, their
   * login details, the password, and a line asking them to change it after the first login.
   * Unlike the invite this THROWS when the email can't go — the caller must not leave a member
   * whose password nobody received. Template: MSG91_EMAIL_TEMPLATE_STAFF_CREDENTIALS, with
   * variables first_name, headline, login_url, login_email, login_mobile, password, change_note.
   * With the dev OTP bypass (no MSG91 key) nothing is sent: the password is logged instead.
   */
  async sendCredentials(credentials: StaffCredentials): Promise<void> {
    if (useDevOtpBypass()) {
      console.warn(
        `[dev] team member password for ${credentials.email} (${credentials.phoneNumber}): ${credentials.password}`,
      );
      return;
    }
    const templateId = await this.templateIds.getTemplateId(
      'MSG91_EMAIL_TEMPLATE_STAFF_CREDENTIALS',
    );
    const baseUrl = env.adminConsoleBaseUrl ?? env.frontendBaseUrl;
    await this.msg91Client.sendEmail(
      { email: credentials.email, name: credentials.fullName },
      {
        first_name: (credentials.fullName ?? '').trim().split(/\s+/)[0] || 'there',
        headline:
          credentials.reason === 'created'
            ? 'Your Loadsmart team account is ready'
            : 'Your Loadsmart password was reset',
        login_url: baseUrl ? `${baseUrl}${FRONTEND_PATHS.login}` : '',
        login_email: credentials.email,
        login_mobile: credentials.phoneNumber,
        password: credentials.password,
        change_note: 'Please change this password after you sign in for the first time.',
      },
      templateId,
    );
  }
}
