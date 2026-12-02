import { DataSource, In, Not } from 'typeorm';
import { LoadEntity } from '../../loads/entities/load.entity';
import { MessageLogEntity } from '../entities/message-log.entity';
import { storedPhoneVariantsOf } from '../integration/phone-variants';
import { DRIVER_PHOTO_CLOSED_STATUSES } from '../messaging.constants';
import { DriverPhoneLoad, DriverPhotoStore } from './driver-photo.interface';

/** TypeORM reads for a driver's photo reply (no raw SQL). */
export class TypeormDriverPhotoStore implements DriverPhotoStore {
  constructor(private readonly dataSource: DataSource) {}

  async findLoadsForPhone(phone: string): Promise<DriverPhoneLoad[]> {
    const variants = storedPhoneVariantsOf(phone);
    const open = Not(In([...DRIVER_PHOTO_CLOSED_STATUSES]));
    const loads = await this.dataSource.getRepository(LoadEntity).find({
      where: [
        { driverNumber: In(variants), status: open },
        { driver: { phoneNumber: In(variants) }, status: open },
      ],
      relations: { driver: true },
    });
    return loads.map((load) => ({
      tenantId: load.tenantId,
      loadId: load.id,
      loadCode: load.code,
      recipientRefId: load.driverId ?? load.driverNumber ?? phone,
      laneLabel: load.code,
    }));
  }

  async findMessageVariables(messageLogId: string): Promise<Record<string, unknown> | null> {
    const message = await this.dataSource
      .getRepository(MessageLogEntity)
      .findOne({ where: { id: messageLogId }, select: { id: true, variables: true } });
    return message?.variables ?? null;
  }
}
