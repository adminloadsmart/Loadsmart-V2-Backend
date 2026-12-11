import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  ILike,
  In,
  IsNull,
  MoreThan,
  Not,
  Repository,
} from 'typeorm';
import { UserEntity } from './entities/user.entity';
import { RefreshTokenEntity } from './entities/refresh-token.entity';
import { LoginAttemptEntity } from './entities/login-attempt.entity';
import { RoleEntity } from '../roles/entities/role.entity';
import { UserPermissionEntity } from '../roles/entities/user-permission.entity';
import { normalizePhoneNumber } from '../../shared/utils/phone-number';
import { NotFoundError } from '../../shared/errors';
import { STAFF_ASSIGNABLE_ROLES, type SalesType } from '../../shared/constants/roles';
import { LoginPortal, DevicePlatform, StaffMemberRole } from './auth.types';

export class AuthRepository {
  private readonly users: Repository<UserEntity>;
  private readonly refreshTokens: Repository<RefreshTokenEntity>;
  private readonly loginAttempts: Repository<LoginAttemptEntity>;

  constructor(dataSource: DataSource) {
    this.users = dataSource.getRepository(UserEntity);
    this.refreshTokens = dataSource.getRepository(RefreshTokenEntity);
    this.loginAttempts = dataSource.getRepository(LoginAttemptEntity);
  }

  // relations: { role: true } so callers always get a populated RoleEntity, never just a bare roleId.
  findUserByPhone(phoneNumber: string): Promise<UserEntity | null> {
    return this.users.findOne({
      where: { phoneNumber: normalizePhoneNumber(phoneNumber), deletedAt: IsNull() },
      relations: { role: true },
    });
  }

  findUserByEmail(email: string): Promise<UserEntity | null> {
    return this.users.findOne({ where: { email, deletedAt: IsNull() }, relations: { role: true } });
  }

  findUserById(id: string): Promise<UserEntity | null> {
    return this.users.findOne({ where: { id, deletedAt: IsNull() }, relations: { role: true } });
  }

  /** findUserById, but a removed (soft-deleted) user is found too — only for telling that user
   *  they were removed (LS_N_0007). */
  findUserByIdIncludingRemoved(id: string): Promise<UserEntity | null> {
    return this.users.findOne({ where: { id }, relations: { role: true } });
  }

  /** This tenant's active users holding `permissionKey` — through their role's permissions or a
   *  direct grant — optionally limited to one role. Backs notifications addressed to "whoever can
   *  do X" (e.g. approve a master record, LS_N_0009). */
  listUsersWithPermission(
    tenantId: string,
    permissionKey: string,
    roleName?: string,
  ): Promise<UserEntity[]> {
    const query = this.users
      .createQueryBuilder('user')
      .innerJoinAndSelect('user.role', 'role')
      .where('user.tenant_id = :tenantId', { tenantId })
      .andWhere('user.deleted_at IS NULL');
    const grantedByRole = query
      .subQuery()
      .select('1')
      .from(RoleEntity, 'grantingRole')
      .innerJoin('grantingRole.permissions', 'rolePermission')
      .where('grantingRole.id = user.role_id')
      .andWhere('rolePermission.key = :permissionKey')
      .getQuery();
    const grantedDirectly = query
      .subQuery()
      .select('1')
      .from(UserPermissionEntity, 'directGrant')
      .innerJoin('directGrant.permission', 'grantedPermission')
      .where('directGrant.user_id = user.id')
      .andWhere('grantedPermission.key = :permissionKey')
      .getQuery();
    query.andWhere(`(EXISTS ${grantedByRole} OR EXISTS ${grantedDirectly})`, { permissionKey });
    if (roleName) query.andWhere('role.name = :roleName', { roleName });
    return query.getMany();
  }

  /** Whether this user has ever completed a login (OTP or password) — every successful login
   *  issues a refresh token, and revoked ones are kept, so any row means yes. Backs LS_N_0005's
   *  "remind the invitee only if they haven't started yet". */
  hasEverSignedIn(userId: string): Promise<boolean> {
    return this.refreshTokens.existsBy({ userId });
  }

  // Batched — for resolving many actor ids at once (e.g. a load's audit-trail timeline), not a
  // per-row lookup. Deliberately does NOT filter deletedAt like the finders above: a historical
  // audit-trail row should still show the actor's name even if that staff member has since been
  // offboarded.
  findByIds(ids: string[]): Promise<UserEntity[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.users.find({ where: { id: In(ids) }, relations: { role: true } });
  }

  async createUser(
    data: {
      phoneNumber: string;
      tenantId: string | null;
      roleId: string;
      email?: string | null;
      passwordHash?: string | null;
      fullName?: string | null;
      whatsappOptIn?: boolean | null;
      // Team-member profile (platform staff only) — see UserEntity.
      region?: string | null;
      employeeId?: string | null;
      teamRole?: string | null;
      reportsToUserId?: string | null;
      salesType?: SalesType | null;
      state?: string | null;
      asmUserId?: string | null;
    },
    manager?: EntityManager,
  ): Promise<UserEntity> {
    const users = manager ? manager.getRepository(UserEntity) : this.users;
    const user = users.create({
      phoneNumber: normalizePhoneNumber(data.phoneNumber),
      tenantId: data.tenantId,
      roleId: data.roleId,
      email: data.email ?? null,
      passwordHash: data.passwordHash ?? null,
      fullName: data.fullName ?? null,
      region: data.region ?? null,
      employeeId: data.employeeId ?? null,
      teamRole: data.teamRole ?? null,
      reportsToUserId: data.reportsToUserId ?? null,
      salesType: data.salesType ?? null,
      state: data.state ?? null,
      asmUserId: data.asmUserId ?? null,
      whatsappOptIn: data.whatsappOptIn ?? true,
      deletedAt: null,
    });
    const saved = await users.save(user);
    // save() only populates roleId, not the `role` relation — re-fetch so this return value
    // is consistent with the find methods above.
    return (await users.findOne({ where: { id: saved.id }, relations: { role: true } }))!;
  }

  // Team members specifically — tenant-less users on a STAFF_TEAMS role. Not just "tenantId IS
  // NULL", since an org_admin mid-self-signup also has a null tenantId; and never platform_admin
  // (the owner account isn't a team member row). Shared by listStaffUsers and listAllStaffRoles so
  // the list total and the summary cards always count the same people.
  private staffQuery(alias = 'user') {
    return this.users
      .createQueryBuilder(alias)
      .innerJoinAndSelect(`${alias}.role`, 'role')
      .where(`${alias}.tenant_id IS NULL`)
      .andWhere(`${alias}.deleted_at IS NULL`)
      .andWhere('role.scope = :scope', { scope: 'platform' })
      .andWhere('role.name IN (:...staffRoles)', { staffRoles: [...STAFF_ASSIGNABLE_ROLES] });
  }

  async listStaffUsers(filters: {
    search?: string;
    team?: string;
    teamRole?: string;
    region?: string;
    status?: 'invited' | 'active';
    page: number;
    limit: number;
  }): Promise<{ items: UserEntity[]; total: number }> {
    const { search, team, teamRole, region, status, page, limit } = filters;
    const qb = this.staffQuery()
      .leftJoinAndSelect('user.reportsTo', 'reportsTo')
      .leftJoinAndSelect('user.asm', 'asm')
      .orderBy('user.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (search) {
      qb.andWhere(
        `(user.fullName ILIKE :search OR user.email ILIKE :search
          OR user.phoneNumber ILIKE :search OR user.employeeId ILIKE :search)`,
        { search: `%${search}%` },
      );
    }
    // One team — e.g. the KYC assignment dropdowns ask for ls_approval.
    if (team) qb.andWhere('role.name = :team', { team });
    if (teamRole) qb.andWhere('user.team_role = :teamRole', { teamRole });
    if (region) qb.andWhere('user.region ILIKE :region', { region });
    if (status === 'invited') qb.andWhere('user.last_signed_in_at IS NULL');
    if (status === 'active') qb.andWhere('user.last_signed_in_at IS NOT NULL');

    const [items, total] = await qb.getManyAndCount();
    return { items, total };
  }

  findStaffUserById(id: string): Promise<UserEntity | null> {
    return this.users.findOne({
      where: {
        id,
        tenantId: IsNull(),
        deletedAt: IsNull(),
        role: { name: In([...STAFF_ASSIGNABLE_ROLES]) },
      },
      relations: { role: true, reportsTo: true, asm: true },
    });
  }

  // Every team member's id + team, unpaged — for the Team members screen's per-team cards
  // (AuthService.getStaffSummary). Same population as listStaffUsers (see staffQuery).
  async listAllStaffRoles(): Promise<StaffMemberRole[]> {
    const staff = await this.staffQuery().select(['user.id', 'role.id', 'role.name']).getMany();
    return staff.map((member) => ({ id: member.id, role: member.role.name }));
  }

  // Active, tenant-less users among `ids` (team members and the platform_admin owner) — the
  // eligible targets for reports-to / ASM.
  findActivePlatformUsersByIds(ids: string[]): Promise<UserEntity[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.users.find({
      where: { id: In(ids), tenantId: IsNull(), deletedAt: IsNull() },
      relations: { role: true },
    });
  }

  // Active user holding this employee ID (any team) — the uniqueness pre-check for
  // AuthService.createStaffUser/updateStaff.
  findUserByEmployeeId(employeeId: string): Promise<UserEntity | null> {
    return this.users.findOne({ where: { employeeId, deletedAt: IsNull() } });
  }

  // Active users whose reports-to / ASM is this user — blocks deleting (or moving) someone people
  // still report into.
  countDirectReports(userId: string): Promise<number> {
    return this.users.count({ where: { reportsToUserId: userId, deletedAt: IsNull() } });
  }

  countAsmReports(userId: string): Promise<number> {
    return this.users.count({ where: { asmUserId: userId, deletedAt: IsNull() } });
  }

  // The reports-to chain upward from `userId` (ids only, nearest first), capped — for the
  // no-cycle check in AuthService.
  async reportsToChain(userId: string, maxDepth: number): Promise<string[]> {
    const chain: string[] = [];
    let current: string | null = userId;
    while (current && chain.length < maxDepth) {
      const row: { reportsToUserId: string | null } | null = await this.users.findOne({
        select: { id: true, reportsToUserId: true },
        where: { id: current },
      });
      current = row?.reportsToUserId ?? null;
      if (current) chain.push(current);
    }
    return chain;
  }

  // Organization-scope counterpart to listStaffUsers above — every user (org_admin plus invited
  // teammates) belonging to one tenant, for Settings → Users & Roles.
  async listOrganizationUsers(
    tenantId: string,
    filters: {
      search?: string;
      role?: string;
      status?: 'active' | 'invited';
      page: number;
      limit: number;
    },
  ): Promise<{ items: UserEntity[]; total: number }> {
    const { search, role, status, page, limit } = filters;

    const base: FindOptionsWhere<UserEntity> = {
      tenantId,
      deletedAt: IsNull(),
      role: { scope: 'organization', ...(role ? { name: role } : {}) },
      // "Invited" = never signed in (Settings → Users & Roles state column).
      ...(status === 'active' ? { lastSignedInAt: Not(IsNull()) } : {}),
      ...(status === 'invited' ? { lastSignedInAt: IsNull() } : {}),
    };

    // Search spans several columns, so it becomes OR'd where-clauses rather than one — same
    // approach driver.repository.ts's list() uses.
    const where: FindOptionsWhere<UserEntity>[] = search
      ? [
          { ...base, fullName: ILike(`%${search}%`) },
          { ...base, phoneNumber: ILike(`%${search}%`) },
          { ...base, email: ILike(`%${search}%`) },
        ]
      : [base];

    const [items, total] = await this.users.findAndCount({
      where,
      relations: { role: true, basedAtLoadingPoint: true },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return { items, total };
  }

  /** Settings → Users & Roles KPI tiles: org users who have / haven't signed in yet. */
  async countOrganizationUsersByState(
    tenantId: string,
  ): Promise<{ active: number; invited: number }> {
    const row = await this.users
      .createQueryBuilder('user')
      .innerJoin('user.role', 'role', "role.scope = 'organization'")
      .select('COUNT(*) FILTER (WHERE user.last_signed_in_at IS NOT NULL)', 'active')
      .addSelect('COUNT(*) FILTER (WHERE user.last_signed_in_at IS NULL)', 'invited')
      .where('user.tenant_id = :tenantId AND user.deleted_at IS NULL', { tenantId })
      .getRawOne<{ active: string; invited: string }>();
    return { active: Number(row?.active ?? 0), invited: Number(row?.invited ?? 0) };
  }

  /** Users per role name in one tenant — the "Users" column of "What each seat opens". */
  async countOrganizationUsersByRole(tenantId: string): Promise<Map<string, number>> {
    const rows = await this.users
      .createQueryBuilder('user')
      .innerJoin('user.role', 'role', "role.scope = 'organization'")
      .select('role.name', 'role')
      .addSelect('COUNT(*)', 'count')
      .where('user.tenant_id = :tenantId AND user.deleted_at IS NULL', { tenantId })
      .groupBy('role.name')
      .getRawMany<{ role: string; count: string }>();
    return new Map(rows.map((row) => [row.role, Number(row.count)]));
  }

  async touchLastSignedIn(userId: string): Promise<void> {
    await this.users.update({ id: userId }, { lastSignedInAt: new Date() });
  }

  async setBasedAt(userId: string, loadingPointId: string | null): Promise<void> {
    await this.users.update({ id: userId }, { basedAtLoadingPointId: loadingPointId });
  }

  findOrganizationUser(tenantId: string, userId: string): Promise<UserEntity | null> {
    return this.users.findOne({
      where: { id: userId, tenantId, deletedAt: IsNull() },
      relations: { role: true, basedAtLoadingPoint: true },
    });
  }

  // Unpaginated counterpart to listOrganizationUsers, for a notification producer fanning out to
  // every user holding one of a set of organization-scope roles in a tenant (see
  // notifications/notify-by-type.ts) — not a UI listing, so no search/page/limit.
  listUsersByRole(tenantId: string, roleNames: string[]): Promise<UserEntity[]> {
    return this.users.find({
      where: {
        tenantId,
        deletedAt: IsNull(),
        role: { scope: 'organization', name: In(roleNames) },
      },
      relations: { role: true, organization: true },
    });
  }

  async softDeleteUser(userId: string): Promise<void> {
    await this.users.update({ id: userId }, { deletedAt: new Date() });
  }

  // Used by AuthService.updateStaff for the profile-field half of a staff update (role changes go
  // through RoleService.assignRole instead). Re-fetches with `role` populated, same guarantee as
  // findUserByPhone/findUserByEmail/findUserById above.
  async updateUser(
    userId: string,
    data: Partial<{
      fullName: string;
      profilePhotoKey: string | null;
      phoneNumber: string;
      email: string | null;
      designation: string | null;
      manualDesignation: string | null;
      department: string | null;
      region: string;
      employeeId: string;
      teamRole: string;
      reportsToUserId: string | null;
      salesType: SalesType | null;
      state: string | null;
      asmUserId: string | null;
    }>,
    manager?: EntityManager,
  ): Promise<UserEntity> {
    const users = manager ? manager.getRepository(UserEntity) : this.users;
    await users.update({ id: userId }, data);
    const user = await users.findOne({
      where: { id: userId, deletedAt: IsNull() },
      relations: { role: true },
    });
    if (!user) throw new NotFoundError(`User ${userId} not found`);
    return user;
  }

  async setWhatsappOptIn(userId: string, optIn: boolean): Promise<void> {
    await this.users.update({ id: userId }, { whatsappOptIn: optIn });
  }

  async updateUserTenant(userId: string, tenantId: string, manager?: EntityManager): Promise<void> {
    const users = manager ? manager.getRepository(UserEntity) : this.users;
    await users.update({ id: userId }, { tenantId });
  }

  async setUserCredentials(
    userId: string,
    data: { email: string; passwordHash: string },
    manager?: EntityManager,
  ): Promise<void> {
    const users = manager ? manager.getRepository(UserEntity) : this.users;
    await users.update({ id: userId }, { email: data.email, passwordHash: data.passwordHash });
  }

  async setUserPassword(
    userId: string,
    passwordHash: string,
    manager?: EntityManager,
  ): Promise<void> {
    const users = manager ? manager.getRepository(UserEntity) : this.users;
    await users.update({ id: userId }, { passwordHash });
  }

  async createRefreshToken(data: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    portal: LoginPortal;
    fcmToken?: string | null;
    deviceType?: DevicePlatform | null;
    deviceInfo?: string | null;
    ipAddress?: string | null;
  }): Promise<RefreshTokenEntity> {
    const token = this.refreshTokens.create({ ...data, revokedAt: null, lastSeen: new Date() });
    return this.refreshTokens.save(token);
  }

  // Atomically finds-and-revokes in one UPDATE, unlike a separate find-then-revoke as two calls
  // — that gap let the same refresh token be used twice by concurrent requests both passing the
  // read check before either revoked it. Only the request whose UPDATE actually matched a still-
  // active row (affected === 1) wins the claim.
  async claimRefreshToken(
    tokenHash: string,
    portal: LoginPortal,
  ): Promise<RefreshTokenEntity | null> {
    const result = await this.refreshTokens
      .createQueryBuilder()
      .update(RefreshTokenEntity)
      .set({ revokedAt: () => 'now()' })
      .where('token_hash = :tokenHash', { tokenHash })
      .andWhere('portal = :portal', { portal })
      .andWhere('revoked_at IS NULL')
      .andWhere('expires_at > :now', { now: new Date() })
      .execute();

    if (result.affected !== 1) return null;
    return this.refreshTokens.findOneBy({ tokenHash });
  }

  async revokeRefreshToken(id: string): Promise<void> {
    await this.refreshTokens.update({ id }, { revokedAt: new Date() });
  }

  // A user's active push targets — one row per currently-active session that has registered an
  // FCM token, most recently used device first — notify-by-type.ts pushes to the first one, so a
  // user who logged in on a new phone gets the push there, not on a device they've moved away from.
  findActiveByUserId(userId: string): Promise<RefreshTokenEntity[]> {
    return this.refreshTokens.find({
      where: {
        userId,
        revokedAt: IsNull(),
        expiresAt: MoreThan(new Date()),
        fcmToken: Not(IsNull()),
      },
      order: { lastSeen: { direction: 'DESC', nulls: 'LAST' }, createdAt: 'DESC' },
    });
  }

  // Keyed by the row's own id (the access token's `sid` claim — see auth.service.ts's
  // issueTokenPair). Returns whether a row was actually matched, so the caller
  // (AuthService.updateDeviceToken) can 404 on a since-revoked/expired session rather than
  // silently no-op.
  async updateSessionDeviceInfo(
    id: string,
    data: { fcmToken: string; deviceType: DevicePlatform },
  ): Promise<boolean> {
    const result = await this.refreshTokens.update(
      { id, revokedAt: IsNull() },
      { fcmToken: data.fcmToken, deviceType: data.deviceType, lastSeen: new Date() },
    );
    return (result.affected ?? 0) > 0;
  }

  async revokeAllRefreshTokensForUser(userId: string): Promise<void> {
    await this.refreshTokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  /** Signs out every device except the session `keepSessionId` (the access token's `sid`). */
  async revokeOtherRefreshTokensForUser(userId: string, keepSessionId: string): Promise<void> {
    await this.refreshTokens.update(
      { userId, revokedAt: IsNull(), id: Not(keepSessionId) },
      { revokedAt: new Date() },
    );
  }

  // Bulk equivalent of revokeAllRefreshTokensForUser, for when an org (not a single user) loses
  // access — e.g. admin.service.ts's reject/deny/suspend paths. RefreshTokenEntity has no
  // tenantId column of its own, so this joins through auth.users.tenant_id via a subquery rather
  // than looping revokeAllRefreshTokensForUser per user.
  // refresh_tokens.user_id is `varchar` (schema drift — see the InitialSchema migration; it was
  // never declared uuid like users.id is), so the subquery's id needs an explicit ::text cast to
  // match it — without it Postgres has no `varchar = uuid` operator and throws 42883 on the IN.
  async revokeAllRefreshTokensForTenant(tenantId: string): Promise<void> {
    // refresh_tokens.user_id is varchar while users.id is uuid, hence the cast.
    const tenantUserIds = this.users
      .createQueryBuilder('u')
      .select('CAST(u.id AS text)')
      .where('u.tenantId = :tenantId')
      .getQuery();
    await this.refreshTokens
      .createQueryBuilder()
      .update(RefreshTokenEntity)
      .set({ revokedAt: () => 'now()' })
      .where('revoked_at IS NULL')
      .andWhere(`user_id IN (${tenantUserIds})`, { tenantId })
      .execute();
  }

  async recordLoginAttempt(data: {
    email: string;
    success: boolean;
    ipAddress: string | null;
  }): Promise<void> {
    const attempt = this.loginAttempts.create(data);
    await this.loginAttempts.save(attempt);
  }

  // Scoped by (email, ipAddress), not email alone — otherwise anyone who knows a victim's email
  // can lock them out indefinitely from any IP, unauthenticated, with no way for the victim to
  // clear it. Scoping this way means an attacker can still only exhaust their own IP's budget
  // against a given email.
  countRecentFailedAttempts(
    email: string,
    ipAddress: string | null,
    sinceMs: number,
  ): Promise<number> {
    return this.loginAttempts.count({
      where: {
        email,
        ipAddress: ipAddress === null ? IsNull() : ipAddress,
        success: false,
        createdAt: MoreThan(new Date(Date.now() - sinceMs)),
      },
    });
  }
}
