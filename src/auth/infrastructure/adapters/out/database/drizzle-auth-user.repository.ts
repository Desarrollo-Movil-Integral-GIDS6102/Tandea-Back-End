import { Injectable, Inject } from '@nestjs/common';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { and, desc, eq, gt, isNotNull, isNull, like, lte, not, notInArray, or, sql } from 'drizzle-orm';
import {
  AuthUserRepositoryPort,
  CreateUserData,
  AuthRoleData,
  UpdateProfileData,
  PasswordResetCodeRecord,
  TandaPendienteRecord,
} from '../../../../domain/ports/out/auth-user-repository.port';
import { AuthUserEntity } from '../../../../domain/entities/auth-user.entity';
import {
  userTable,
  roleTable,
  passwordResetCodeTable,
  tandaTable,
  numberTable,
  auditLogTable,
} from '../../../../../database/tandea.schema';
import { DATABASE_TOKEN } from '../../../../../common/tokens';

@Injectable()
export class DrizzleAuthUserRepository implements AuthUserRepositoryPort {
  constructor(
    @Inject(DATABASE_TOKEN)
    private readonly db: NodePgDatabase,
  ) {}

  async findByEmail(email: string): Promise<AuthUserEntity | null> {
    const rows = await this.db
      .select({
        idUser: userTable.idUser,
        email: userTable.email,
        passwordHash: userTable.passwordHash,
        name: userTable.name,
        lastName: userTable.lastName,
        idRole: userTable.idRole,
        role: roleTable.nameRole,
        active: userTable.active,
        age: userTable.age,
        gender: userTable.gender,
        deletedAt: userTable.deletedAt,
      })
      .from(userTable)
      .innerJoin(roleTable, eq(userTable.idRole, roleTable.idRole))
      .where(eq(userTable.email, email))
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const row = rows[0];
    return new AuthUserEntity(
      row.idUser,
      row.email,
      row.passwordHash,
      row.name,
      row.lastName,
      row.idRole,
      row.role,
      row.active,
      row.age,
      row.gender,
      row.deletedAt,
    );
  }

  async findById(idUser: number): Promise<AuthUserEntity | null> {
    const rows = await this.db
      .select({
        idUser: userTable.idUser,
        email: userTable.email,
        passwordHash: userTable.passwordHash,
        name: userTable.name,
        lastName: userTable.lastName,
        idRole: userTable.idRole,
        role: roleTable.nameRole,
        active: userTable.active,
        age: userTable.age,
        gender: userTable.gender,
        deletedAt: userTable.deletedAt,
      })
      .from(userTable)
      .innerJoin(roleTable, eq(userTable.idRole, roleTable.idRole))
      .where(eq(userTable.idUser, idUser))
      .limit(1);

    if (rows.length === 0) {
      return null;
    }

    const row = rows[0];
    return new AuthUserEntity(
      row.idUser,
      row.email,
      row.passwordHash,
      row.name,
      row.lastName,
      row.idRole,
      row.role,
      row.active,
      row.age,
      row.gender,
      row.deletedAt,
    );
  }

  async findRoleByName(roleName: string): Promise<AuthRoleData | null> {
    const rows = await this.db
      .select({
        idRole: roleTable.idRole,
        nameRole: roleTable.nameRole,
      })
      .from(roleTable)
      .where(eq(roleTable.nameRole, roleName))
      .limit(1);

    if (rows.length > 0) {
      return rows[0];
    }

    const [created] = await this.db
      .insert(roleTable)
      .values({
        nameRole: roleName,
        description: `Rol ${roleName} generado automáticamente`,
        active: true,
      })
      .returning({
        idRole: roleTable.idRole,
        nameRole: roleTable.nameRole,
      });

    return created ?? null;
  }

  async createUser(data: CreateUserData): Promise<AuthUserEntity> {
    const [inserted] = await this.db
      .insert(userTable)
      .values({
        email: data.email,
        passwordHash: data.passwordHash,
        name: data.name,
        lastName: data.lastName,
        age: data.age ?? null,
        gender: data.gender ?? null,
        idRole: data.idRole,
        active: true,
      })
      .returning({
        idUser: userTable.idUser,
        email: userTable.email,
        passwordHash: userTable.passwordHash,
        name: userTable.name,
        lastName: userTable.lastName,
        idRole: userTable.idRole,
        active: userTable.active,
        age: userTable.age,
        gender: userTable.gender,
        deletedAt: userTable.deletedAt,
      });

    const [role] = await this.db
      .select({ nameRole: roleTable.nameRole })
      .from(roleTable)
      .where(eq(roleTable.idRole, inserted.idRole))
      .limit(1);

    return new AuthUserEntity(
      inserted.idUser,
      inserted.email,
      inserted.passwordHash,
      inserted.name,
      inserted.lastName,
      inserted.idRole,
      role?.nameRole ?? 'usuario',
      inserted.active,
      inserted.age,
      inserted.gender,
      inserted.deletedAt,
    );
  }

  async updateProfile(idUser: number, data: UpdateProfileData): Promise<AuthUserEntity | null> {
    await this.db.update(userTable).set(data).where(eq(userTable.idUser, idUser));
    return this.findById(idUser);
  }

  async updatePassword(idUser: number, passwordHash: string): Promise<void> {
    await this.db.update(userTable).set({ passwordHash }).where(eq(userTable.idUser, idUser));
  }

  async createPasswordResetCode(idUser: number, codeHash: string, expiresAt: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(passwordResetCodeTable)
        .set({ usedAt: new Date() })
        .where(
          and(eq(passwordResetCodeTable.idUser, idUser), isNull(passwordResetCodeTable.usedAt)),
        );
      await tx.insert(passwordResetCodeTable).values({ idUser, codeHash, expiresAt });
    });
  }

  async findActivePasswordResetCode(idUser: number): Promise<PasswordResetCodeRecord | null> {
    const [row] = await this.db
      .select({
        idCode: passwordResetCodeTable.idCode,
        codeHash: passwordResetCodeTable.codeHash,
        attempts: passwordResetCodeTable.attempts,
        createdAt: passwordResetCodeTable.createdAt,
      })
      .from(passwordResetCodeTable)
      .where(
        and(
          eq(passwordResetCodeTable.idUser, idUser),
          isNull(passwordResetCodeTable.usedAt),
          gt(passwordResetCodeTable.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(passwordResetCodeTable.createdAt))
      .limit(1);

    return row ?? null;
  }

  async incrementPasswordResetAttempts(idCode: number): Promise<void> {
    await this.db
      .update(passwordResetCodeTable)
      .set({ attempts: sql`${passwordResetCodeTable.attempts} + 1` })
      .where(eq(passwordResetCodeTable.idCode, idCode));
  }

  async markPasswordResetCodeUsed(idCode: number): Promise<void> {
    await this.db
      .update(passwordResetCodeTable)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetCodeTable.idCode, idCode));
  }

  async obtenerTandasPendientes(idUser: number): Promise<TandaPendienteRecord[]> {
    const tandasParticipante = this.db
      .select({ idTanda: numberTable.idTanda })
      .from(numberTable)
      .where(and(eq(numberTable.idUser, idUser), isNull(numberTable.deletedAt)));

    const rows = await this.db
      .select({
        idTanda: tandaTable.idTanda,
        name: tandaTable.name,
        status: tandaTable.status,
        idAdmin: tandaTable.idAdmin,
      })
      .from(tandaTable)
      .where(
        and(
          isNull(tandaTable.deletedAt),
          eq(tandaTable.active, true),
          notInArray(tandaTable.status, ['FINALIZADA', 'CANCELADA']),
          or(
            eq(tandaTable.idAdmin, idUser),
            sql`${tandaTable.idTanda} IN (${tandasParticipante})`,
          ),
        ),
      )
      .orderBy(desc(tandaTable.createdAt));

    return rows.map((r) => ({
      idTanda: r.idTanda,
      name: r.name,
      status: r.status,
      rol: r.idAdmin === idUser ? 'organizador' : 'participante',
    }));
  }

  /**
   * Borrado lógico de cuenta con retención de 30 días:
   * - No elimina registros físicos de `user`, `tanda`, `number`, `payment`, `payout` ni `evidence`.
   * - Desactiva inmediatamente la cuenta (`active = false`, `deleted_at = now()`, `fcm_token = null`).
   * - Invalida códigos de recuperación pendientes y deja constancia en `audit_log`.
   */
  async deleteAccount(idUser: number): Promise<void> {
    const ahora = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(userTable)
        .set({
          active: false,
          deletedAt: ahora,
          fcmToken: null,
          updatedAt: ahora,
        })
        .where(eq(userTable.idUser, idUser));

      await tx
        .update(passwordResetCodeTable)
        .set({ usedAt: ahora })
        .where(
          and(eq(passwordResetCodeTable.idUser, idUser), isNull(passwordResetCodeTable.usedAt)),
        );

      await tx.insert(auditLogTable).values({
        idUser,
        actionType: 'CUENTA_ELIMINADA_LOGICA',
        entityType: 'user',
        entityId: idUser,
        description:
          'Cuenta marcada como eliminada lógicamente con periodo de retención de 30 días. Las tandas concluidas se conservan.',
      });
    });
  }

  async anonimizarUsuariosVencidos(diasRetencion = 30): Promise<number> {
    const limite = new Date(Date.now() - diasRetencion * 24 * 60 * 60 * 1000);
    const vencidos = await this.db
      .select({ idUser: userTable.idUser })
      .from(userTable)
      .where(
        and(
          isNotNull(userTable.deletedAt),
          lte(userTable.deletedAt, limite),
          not(like(userTable.email, 'eliminado_%@anon.tandea.local')),
        ),
      );

    for (const u of vencidos) {
      await this.db
        .update(userTable)
        .set({
          name: 'Usuario',
          lastName: 'Eliminado',
          email: `eliminado_${u.idUser}@anon.tandea.local`,
          age: null,
          gender: null,
          fcmToken: null,
          passwordHash: '$2b$10$purged00000000000000000000000000000000000000000000000',
          updatedAt: new Date(),
        })
        .where(eq(userTable.idUser, u.idUser));
    }

    return vencidos.length;
  }
}
