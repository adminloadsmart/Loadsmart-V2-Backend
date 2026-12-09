import { env } from '../config/env';
import { isMsg91SkippedNumber, toIndianMsisdn } from '../shared/utils/phone-number';

interface Msg91Response {
  type?: string; // 'success' | 'error'
  message?: string;
}

/** The WhatsApp API's answer — `status`/`hasError` like the Email API, not the SMS APIs' `type`.
 *  The rest (request id, `errors`) is passed back to the caller as-is. */
interface Msg91WhatsappResponse {
  status?: string; // 'success' | 'fail'
  hasError?: boolean;
  [key: string]: unknown;
}

/** A WhatsApp template's `components`, keyed by MSG91's slot name (`body_var_1`, `button_1`...). */
/** A component slot's value: text, or `{}` for a WhatsApp Flow button (MSG91's sample shape). */
type Msg91WhatsappComponents = Record<string, Record<string, string | Record<string, never>>>;

/** MSG91's raw answer to a WhatsApp send, for callers that classify failures themselves
 *  (modules/messaging's MSG91 adapter) instead of getting an exception. */
export interface Msg91WhatsappSendOutcome {
  httpStatus: number;
  body: Msg91WhatsappResponse | null;
  /** True when the number is a skipped test number (MSG91_SKIP_TEST_NUMBERS) — nothing was sent. */
  skipped: boolean;
}

/** Our templates use named variables {{var_1}}, {{var_2}}… in a fixed order; MSG91 takes them as
 *  `body_var_N` with a matching `parameter_name` (the dashboard's Code (JSON) sample). */
export function namedTemplateComponents(variables: string[]): Msg91WhatsappComponents {
  return templateBodyComponents(
    variables,
    variables.map((_value, index) => `var_${index + 1}`),
  );
}

/** Body slots for a template whose placeholders have these names, in variable order: MSG91 keys
 *  each slot `body_<name>` with `parameter_name: <name>` ({{var1}} → body_var1, {{from_area}} →
 *  body_from_area — the panel's Code (JSON) sample). A name Meta doesn't find fails the send. */
export function templateBodyComponents(
  variables: string[],
  parameterNames: string[],
): Msg91WhatsappComponents {
  if (parameterNames.length !== variables.length) {
    throw new Error(
      `Template has ${parameterNames.length} parameter names for ${variables.length} values`,
    );
  }
  return Object.fromEntries(
    variables.map((value, index) => [
      `body_${parameterNames[index]}`,
      { type: 'text', value, parameter_name: parameterNames[index] },
    ]),
  );
}

/** An image header's link. */
export interface Msg91HeaderImage {
  link: string;
}

/** What a template carries beyond its body variables. */
export interface Msg91TemplateExtras {
  /** The approved template's placeholder names, in variable order. Unset = {{var_1}}, {{var_2}}… */
  bodyParameterNames?: string[];
  /** A document header (payment proof): a link MSG91/Meta can fetch, and the name it shows. */
  headerDocument?: { link: string; filename: string };
  /** An image header (a payment screenshot — LS_N_0126's _img version): a link MSG91/Meta can
   *  fetch. */
  headerImage?: Msg91HeaderImage;
  /** The dynamic part of URL buttons: `position` is the button's 1-based place in the template. */
  urlButtons?: { position: number; value: string }[];
  /** WhatsApp Flow buttons (a form opened from the message), by 1-based place in the template.
   *  `flowToken` is returned by the form in `response_json.flow_token` (Meta's default is "unused"). */
  flowButtons?: { position: number; flowToken?: string; flowActionData?: Record<string, string> }[];
}

/**
 * Header and URL-button slots, keyed like the body's. The URL button uses the same
 * `{ subtype: 'url', type: 'text', value }` slot the OTP copy button already sends in production
 * (sendWhatsappAuthCode). ⚠️ The document header slot (`header_1` with `type: 'document'`,
 * `value` = link, `filename`) follows MSG91's panel "Code (JSON)" sample shape and must be checked
 * against it for a template with a document header before going live.
 */
export function templateExtraComponents(extras: Msg91TemplateExtras): Msg91WhatsappComponents {
  return {
    ...(extras.headerDocument
      ? {
          header_1: {
            type: 'document',
            value: extras.headerDocument.link,
            filename: extras.headerDocument.filename,
          },
        }
      : {}),
    // ⚠️ Same shape as the document header, `type: 'image'` and no filename — check it against
    // MSG91's panel "Code (JSON)" sample for the _img template before going live.
    ...(extras.headerImage ? { header_1: { type: 'image', value: extras.headerImage.link } } : {}),
    ...Object.fromEntries(
      (extras.urlButtons ?? []).map((button) => [
        `button_${button.position}`,
        { subtype: 'url', type: 'text', value: button.value },
      ]),
    ),
    // MSG91's sample for a template with a Flow button (ls_n_0105_rate_request_lane): the form is
    // fixed in the approved template, so the slot carries no form. Our `flow_token` (the message's
    // own id) rides in `value` — Meta's template payload takes it under the button's `action`;
    // MSG91 doesn't document this slot, so check a form answer returns it (else it stays "unused").
    ...Object.fromEntries(
      (extras.flowButtons ?? []).map((button) => [
        `button_${button.position}`,
        {
          subtype: 'flow',
          type: 'action',
          // `flow_action_data` hands values to the form when it opens (BID-T5's max_allowed).
          value: {
            ...(button.flowToken ? { flow_token: button.flowToken } : {}),
            ...(button.flowActionData ? { flow_action_data: button.flowActionData } : {}),
          },
        },
      ]),
    ),
  };
}

/**
 * Every phone number goes out as 91XXXXXXXXXX (toIndianMsisdn) — Loadsmart only sends to Indian
 * numbers, and they're stored without the country code.
 *
 * Login/signup OTPs don't use MSG91's OTP API: OtpService sends them as a normal Flow SMS via
 * sendTransactional (MSG91_SMS_TEMPLATE_OTP) and verifies the code itself.
 *
 * sendTransactional/sendWhatsapp never reach a test number (isMsg91SkippedNumber) — they resolve
 * without calling MSG91. That includes the login/signup OTP SMS above.
 *
 * This class assumes real credentials are present and always calls MSG91 — the dev-only bypass
 * that skips MSG91 entirely (see auth.constants.ts's DEV_BYPASS_OTP / useDevOtpBypass) is handled
 * by OtpService, keeping this a pure MSG91 wrapper.
 */
export class Msg91Client {
  /**
   * Generic transactional/notification SMS via MSG91's Flow API — used by the notifications
   * module's SmsChannel and OtpService (login/signup OTP, with MSG91_SMS_TEMPLATE_OTP). Requires
   * a DLT-approved Flow template
   * (MSG91_NOTIFICATION_TEMPLATE_ID in notifications.notification_templates) to be provisioned on the MSG91 dashboard first; the exact
   * variable names it expects are template-defined, so `variables`' keys here (currently `title`/
   * `body`) are provisional until a real template exists to verify against.
   */
  async sendTransactional(
    phoneNumber: string,
    variables: Record<string, string>,
    templateId: string | undefined,
  ): Promise<void> {
    if (isMsg91SkippedNumber(phoneNumber)) return;
    if (!env.msg91AuthKey || !templateId) {
      throw new Error(
        'MSG91_AUTH_KEY / MSG91_NOTIFICATION_TEMPLATE_ID not configured — cannot send SMS',
      );
    }

    const response = await fetch(`${env.msg91BaseUrl}/api/v5/flow/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authkey: env.msg91AuthKey },
      body: JSON.stringify({
        template_id: templateId,
        recipients: [{ mobiles: toIndianMsisdn(phoneNumber), ...variables }],
      }),
    });
    const body = (await response.json().catch(() => null)) as Msg91Response | null;

    if (body?.type !== 'success') {
      throw new Error(`MSG91 send SMS failed: ${body?.message ?? response.status}`);
    }
  }

  /**
   * WhatsApp Business template message via MSG91's WhatsApp API — used by the notifications
   * module's WhatsappChannel. Unlike sendTransactional above, the message copy itself is never
   * composed here: WhatsApp Business requires every template pre-approved by Meta, so the actual
   * text lives on the MSG91/WhatsApp Business dashboard (MSG91_WHATSAPP_TEMPLATE_NAME in notifications.notification_templates); this
   * method only forwards the caller's variables, in template placeholder order ({{var_1}},
   * {{var_2}}, ...), as that template's body components.
   *
   * Unlike sendTransactional above, this hits `env.msg91WhatsappBaseUrl`
   * (`api.msg91.com` by default), not `env.msg91BaseUrl` (`control.msg91.com`) — MSG91's WhatsApp
   * send API lives on a different host from the rest of their v5 API, confirmed against
   * https://msg91.com/help/whatsapp/send-whatsapp.
   */
  async sendWhatsapp(
    phoneNumber: string,
    variables: string[],
    templateName: string | undefined,
  ): Promise<Msg91WhatsappResponse | undefined> {
    return this.sendWhatsappTemplate(phoneNumber, templateName, namedTemplateComponents(variables));
  }

  /**
   * A one-time code through a Meta Authentication-category template (LS_N_0008). Those aren't
   * built like our other templates: there is no named {{var_1}} — the body is Meta's fixed
   * "{{1}} is your verification code" and the template carries a Copy code button, and both take
   * the code. Sending sendWhatsapp's `body_var_1`/`parameter_name` shape left both empty, so Meta
   * rejected every OTP copy while utility templates (e.g. LS_N_0001) went through.
   */
  async sendWhatsappAuthCode(
    phoneNumber: string,
    code: string,
    templateName: string | undefined,
  ): Promise<Msg91WhatsappResponse | undefined> {
    return this.sendWhatsappTemplate(phoneNumber, templateName, {
      body_1: { type: 'text', value: code },
      button_1: { subtype: 'url', type: 'text', value: code },
    });
  }

  private async sendWhatsappTemplate(
    phoneNumber: string,
    templateName: string | undefined,
    components: Msg91WhatsappComponents,
  ): Promise<Msg91WhatsappResponse | undefined> {
    if (isMsg91SkippedNumber(phoneNumber)) return undefined;
    if (!env.msg91AuthKey || !env.msg91WhatsappIntegratedNumber || !templateName) {
      throw new Error(
        'MSG91_AUTH_KEY / MSG91_WHATSAPP_INTEGRATED_NUMBER / MSG91_WHATSAPP_TEMPLATE_NAME not configured — cannot send WhatsApp message',
      );
    }

    const response = await fetch(
      `${env.msg91WhatsappBaseUrl}/api/v5/whatsapp/whatsapp-outbound-message/bulk/`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authkey: env.msg91AuthKey },
        body: JSON.stringify({
          integrated_number: env.msg91WhatsappIntegratedNumber,
          content_type: 'template',
          payload: {
            messaging_product: 'whatsapp',
            type: 'template',
            template: {
              name: templateName,
              language: { code: 'en', policy: 'deterministic' },
              namespace: env.msg91WhatsappNamespace,
              to_and_components: [{ to: [toIndianMsisdn(phoneNumber)], components }],
            },
          },
        }),
      },
    );
    // Like the Email API below, this endpoint answers with `status`/`hasError`, not the `type`
    // field the SMS/OTP APIs use. Checking `type` here rejected every accepted message, so BullMQ
    // retried it and the recipient got the same WhatsApp three times.
    const body = (await response.json().catch(() => null)) as Msg91WhatsappResponse | null;

    if (!response.ok || body?.hasError || body?.status !== 'success') {
      // The whole body, not just `message` — MSG91 often puts the actual reason under `errors`.
      throw new Error(
        `MSG91 send WhatsApp message failed (HTTP ${response.status}): ${body ? JSON.stringify(body) : 'no JSON body'}`,
      );
    }
    // Accepted is not delivered — Meta can still reject it afterwards (e.g. a template parameter
    // mismatch), which only shows in the MSG91 dashboard's WhatsApp reports. Returned so callers
    // can log MSG91's request id to search there.
    return body;
  }

  /**
   * One template to one number (never several brokers in one request, so MSG91's request id maps
   * to exactly one recipient — plan note 17), same bulk endpoint and body as sendWhatsapp, but the
   * outcome is returned instead of thrown so the caller can tell a rate limit from a bad template.
   */
  async postWhatsappTemplate(
    phoneNumber: string,
    templateName: string,
    variables: string[],
    languageCode: string,
    extras: Msg91TemplateExtras = {},
  ): Promise<Msg91WhatsappSendOutcome> {
    if (isMsg91SkippedNumber(phoneNumber)) return { httpStatus: 0, body: null, skipped: true };
    this.assertWhatsappConfigured();
    return this.postWhatsapp('/api/v5/whatsapp/whatsapp-outbound-message/bulk/', {
      integrated_number: env.msg91WhatsappIntegratedNumber,
      content_type: 'template',
      payload: {
        messaging_product: 'whatsapp',
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode, policy: 'deterministic' },
          namespace: env.msg91WhatsappNamespace,
          to_and_components: [
            {
              to: [toIndianMsisdn(phoneNumber)],
              components: {
                ...(extras.bodyParameterNames
                  ? templateBodyComponents(variables, extras.bodyParameterNames)
                  : namedTemplateComponents(variables)),
                ...templateExtraComponents(extras),
              },
            },
          ],
        },
      },
    });
  }

  /**
   * A session (non-template) message inside the 24-hour window: free text, reply buttons or a
   * list. MSG91's "Send Message (once Session Started)" / "Interactive WA with Buttons / List"
   * APIs. ⚠️ Their request bodies are not on MSG91's public docs (plan note 16); this shape —
   * `integrated_number`, `recipient_number`, `content_type` and the Meta-format `text` /
   * `interactive` object — must be checked against the panel's Code (JSON) sample and a real send.
   */
  async postWhatsappSession(
    phoneNumber: string,
    content:
      | { contentType: 'text'; text: string }
      | { contentType: 'interactive'; interactive: Record<string, unknown> },
  ): Promise<Msg91WhatsappSendOutcome> {
    if (isMsg91SkippedNumber(phoneNumber)) return { httpStatus: 0, body: null, skipped: true };
    this.assertWhatsappConfigured();
    return this.postWhatsapp('/api/v5/whatsapp/whatsapp-outbound-message/', {
      integrated_number: env.msg91WhatsappIntegratedNumber,
      recipient_number: toIndianMsisdn(phoneNumber),
      content_type: content.contentType,
      ...(content.contentType === 'text'
        ? { text: content.text }
        : { interactive: content.interactive }),
    });
  }

  private assertWhatsappConfigured(): void {
    if (!env.msg91AuthKey || !env.msg91WhatsappIntegratedNumber) {
      throw new Error(
        'MSG91_AUTH_KEY / MSG91_WHATSAPP_INTEGRATED_NUMBER not configured — cannot send WhatsApp message',
      );
    }
  }

  private async postWhatsapp(path: string, body: unknown): Promise<Msg91WhatsappSendOutcome> {
    const response = await fetch(`${env.msg91WhatsappBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authkey: env.msg91AuthKey! },
      body: JSON.stringify(body),
    });
    const parsed = (await response.json().catch(() => null)) as Msg91WhatsappResponse | null;
    return { httpStatus: response.status, body: parsed, skipped: false };
  }

  /**
   * Transactional email via MSG91's Email API — used by the notifications module's EmailChannel.
   * Same "template lives on the MSG91 dashboard" model as sendWhatsapp: the subject and body are
   * authored there (against a domain verified on the dashboard); this only forwards the
   * template's variables. Request/response shape per MSG91's v5 email/send API — the response
   * carries `status`/`hasError`, not the `type` field the SMS/OTP APIs use.
   */
  async sendEmail(
    to: { email: string; name?: string | null },
    variables: Record<string, string>,
    templateId: string | undefined,
    /** Files attached to the email, each fetched by MSG91 from `filePath` (a signed link). */
    attachments: { filePath: string; fileName: string }[] = [],
  ): Promise<void> {
    if (!env.msg91AuthKey || !env.msg91EmailDomain || !env.msg91EmailFrom || !templateId) {
      throw new Error(
        'MSG91_AUTH_KEY / MSG91_EMAIL_DOMAIN / MSG91_EMAIL_FROM / email template id not configured — cannot send email',
      );
    }

    const response = await fetch(`${env.msg91BaseUrl}/api/v5/email/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        authkey: env.msg91AuthKey,
      },
      body: JSON.stringify({
        recipients: [
          {
            to: [{ email: to.email, ...(to.name ? { name: to.name } : {}) }],
            variables,
          },
        ],
        from: { email: env.msg91EmailFrom, name: env.msg91EmailFromName },
        // Only when configured — otherwise the request body is exactly as before.
        ...(env.msg91EmailReplyTo ? { reply_to: [{ email: env.msg91EmailReplyTo }] } : {}),
        domain: env.msg91EmailDomain,
        template_id: templateId,
        // Only when there are files — otherwise the request body is exactly as before.
        ...(attachments.length ? { attachments } : {}),
      }),
    });
    const body = (await response.json().catch(() => null)) as {
      status?: string;
      hasError?: boolean;
      message?: string;
    } | null;

    if (!response.ok || body?.hasError || body?.status !== 'success') {
      throw new Error(`MSG91 send email failed: ${body?.message ?? response.status}`);
    }
  }
}
