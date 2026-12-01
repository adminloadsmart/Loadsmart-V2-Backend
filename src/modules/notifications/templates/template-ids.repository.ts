import { DataSource, Like, Repository } from 'typeorm';
import { NotificationTemplateIdEntity } from './template-id.entity';

/** The load-flow WhatsApp families (docs/load-flow-notifications-spec.md) whose registry key is
 *  the part after MSG91_WHATSAPP_TEMPLATE_, e.g. LS_N_0105 or MEMO_02. */
const LOAD_TEMPLATE_PREFIX = 'MSG91_WHATSAPP_TEMPLATE_';
const LOAD_TEMPLATE_FAMILIES = ['LS_N_', 'MEMO_', 'BID_', 'PLC_', 'NEG_', 'LSB_', 'IND_'];

/**
 * Notification template ids/names (MSG91 SMS Flow ids, email template ids, WhatsApp template
 * names) in notifications.template_ids, keyed by their old env var names (e.g.
 * MSG91_SMS_TEMPLATE_OTP). A key with no row (or an empty value) means that template isn't
 * provisioned yet — callers fail that delivery loudly, skip it or log it as suppressed.
 */
export class TemplateIdsRepository {
  private readonly repo: Repository<NotificationTemplateIdEntity>;

  constructor(dataSource: DataSource) {
    this.repo = dataSource.getRepository(NotificationTemplateIdEntity);
  }

  /** The template id/name stored under `key`, or undefined when it isn't provisioned. */
  async get(key: string): Promise<string | undefined> {
    const row = await this.repo.findOneBy({ key });
    return row?.value?.trim() || undefined;
  }

  /** Approved load-flow WhatsApp template names by registry key, e.g. { LS_N_0105: 'ls_n_0105_…' }. */
  async loadTemplateNames(): Promise<Record<string, string>> {
    const rows = await this.repo.find({ where: { key: Like(`${LOAD_TEMPLATE_PREFIX}%`) } });
    const names: Record<string, string> = {};
    for (const row of rows) {
      const registryKey = row.key.slice(LOAD_TEMPLATE_PREFIX.length);
      const value = row.value?.trim();
      if (value && LOAD_TEMPLATE_FAMILIES.some((family) => registryKey.startsWith(family))) {
        names[registryKey] = value;
      }
    }
    return names;
  }
}
