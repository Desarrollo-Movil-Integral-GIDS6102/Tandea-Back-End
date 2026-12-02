import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DATABASE_TOKEN } from '../../../../../common/tokens';
import {
  auditLogTable,
  roleTable,
  userTable,
} from '../../../../../database/tandea.schema';
import type {
  BuscarUsuariosFiltro,
  UsuarioAdminResumen,
} from '../../../../domain/ports/in/admin-usuarios-use-case.port';
import type {
  AdminUsuariosRepositoryPort,
  CambiarEstadoAdminConAuditoria,
  CrearAdminConAuditoria,
  RegistroAuditoriaUsuario,
} from '../../../../domain/ports/out/admin-usuarios-repository.port';

const ROL_USUARIO = 'usuario';
const ROL_ADMIN_GLOBAL = 'admin_global';

@Injectable()
export class DrizzleAdminUsuariosRepository implements AdminUsuariosRepositoryPort {
  constructor(
    @Inject(DATABASE_TOKEN)
    private readonly db: NodePgDatabase,
  ) {}

  async buscarUsuarios(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]> {
    return this.listarPorRol(ROL_USUARIO, filtro);
  }

  async listarAdministradores(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]> {
    return this.listarPorRol(ROL_ADMIN_GLOBAL, filtro);
  }

  private async listarPorRol(
    rol: string,
    filtro?: BuscarUsuariosFiltro,
  ): Promise<UsuarioAdminResumen[]> {
    const condiciones = [eq(roleTable.nameRole, rol), isNull(userTable.deletedAt)];

    if (filtro?.active !== undefined) {
      condiciones.push(eq(userTable.active, filtro.active));
    }

    const termino = filtro?.q?.trim();
    if (termino) {
      const patron = `%${termino}%`;
      const coincidencia = or(
        ilike(userTable.name, patron),
        ilike(userTable.lastName, patron),
        ilike(userTable.email, patron),
        sql`(${userTable.name} || ' ' || ${userTable.lastName}) ilike ${patron}`,
      );
      if (coincidencia) {
        condiciones.push(coincidencia);
      }
    }

    return this.db
      .select({
        idUser: userTable.idUser,
        name: userTable.name,
        lastName: userTable.lastName,
        email: userTable.email,
        role: roleTable.nameRole,
        active: userTable.active,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .innerJoin(roleTable, eq(roleTable.idRole, userTable.idRole))
      .where(and(...condiciones))
      .orderBy(desc(userTable.createdAt), asc(userTable.idUser));
  }

  async obtenerPorId(idUser: number): Promise<UsuarioAdminResumen | null> {
    const [fila] = await this.db
      .select({
        idUser: userTable.idUser,
        name: userTable.name,
        lastName: userTable.lastName,
        email: userTable.email,
        role: roleTable.nameRole,
        active: userTable.active,
        createdAt: userTable.createdAt,
      })
      .from(userTable)
      .innerJoin(roleTable, eq(roleTable.idRole, userTable.idRole))
      .where(and(eq(userTable.idUser, idUser), isNull(userTable.deletedAt)))
      .limit(1);

    return fila ?? null;
  }

  async existeEmail(email: string): Promise<boolean> {
    const [fila] = await this.db
      .select({ idUser: userTable.idUser })
      .from(userTable)
      .where(sql`lower(${userTable.email}) = lower(${email})`)
      .limit(1);

    return Boolean(fila);
  }

  async contarAdminsActivos(): Promise<number> {
    const [fila] = await this.db
      .select({ total: count() })
      .from(userTable)
      .innerJoin(roleTable, eq(roleTable.idRole, userTable.idRole))
      .where(
        and(
          eq(roleTable.nameRole, ROL_ADMIN_GLOBAL),
          eq(userTable.active, true),
          isNull(userTable.deletedAt),
        ),
      );

    return Number(fila?.total ?? 0);
  }

  async crearAdminConAuditoria(
    registro: CrearAdminConAuditoria,
  ): Promise<UsuarioAdminResumen> {
    return this.db.transaction(async (tx) => {
      const [rolAdmin] = await tx
        .select({ idRole: roleTable.idRole, nameRole: roleTable.nameRole })
        .from(roleTable)
        .where(eq(roleTable.nameRole, ROL_ADMIN_GLOBAL))
        .limit(1);

      if (!rolAdmin) {
        throw new InternalServerErrorException('El rol admin_global no existe en la base de datos');
      }

      const [creado] = await tx
        .insert(userTable)
        .values({
          name: registro.name,
          lastName: registro.lastName,
          email: registro.email,
          passwordHash: registro.passwordHash,
          idRole: rolAdmin.idRole,
          active: true,
        })
        .returning({
          idUser: userTable.idUser,
          name: userTable.name,
          lastName: userTable.lastName,
          email: userTable.email,
          active: userTable.active,
          createdAt: userTable.createdAt,
        });

      await tx.insert(auditLogTable).values({
        idUser: registro.idAdminGlobal,
        actionType: registro.actionType,
        entityType: 'user',
        entityId: creado.idUser,
        description: registro.description,
      });

      return {
        ...creado,
        role: rolAdmin.nameRole,
      };
    });
  }

  async cambiarEstadoAdminConAuditoria(
    registro: CambiarEstadoAdminConAuditoria,
  ): Promise<UsuarioAdminResumen> {
    return this.db.transaction(async (tx) => {
      await tx
        .update(userTable)
        .set({
          active: registro.active,
          ...(registro.active ? {} : { fcmToken: null }),
          updatedAt: new Date(),
        })
        .where(eq(userTable.idUser, registro.idAdminAfectado));

      await tx.insert(auditLogTable).values({
        idUser: registro.idAdminGlobal,
        actionType: registro.actionType,
        entityType: 'user',
        entityId: registro.idAdminAfectado,
        description: registro.description,
      });

      const [actualizado] = await tx
        .select({
          idUser: userTable.idUser,
          name: userTable.name,
          lastName: userTable.lastName,
          email: userTable.email,
          role: roleTable.nameRole,
          active: userTable.active,
          createdAt: userTable.createdAt,
        })
        .from(userTable)
        .innerJoin(roleTable, eq(roleTable.idRole, userTable.idRole))
        .where(eq(userTable.idUser, registro.idAdminAfectado))
        .limit(1);

      return actualizado;
    });
  }

  async suspenderConAuditoria(
    registro: RegistroAuditoriaUsuario,
  ): Promise<UsuarioAdminResumen> {
    return this.db.transaction(async (tx) => {
      await tx
        .update(userTable)
        .set({ active: false, fcmToken: null, updatedAt: new Date() })
        .where(eq(userTable.idUser, registro.idUsuarioAfectado));

      await tx.insert(auditLogTable).values({
        idUser: registro.idAdminGlobal,
        actionType: registro.actionType,
        entityType: 'user',
        entityId: registro.idUsuarioAfectado,
        description: registro.description,
      });

      const [actualizado] = await tx
        .select({
          idUser: userTable.idUser,
          name: userTable.name,
          lastName: userTable.lastName,
          email: userTable.email,
          role: roleTable.nameRole,
          active: userTable.active,
          createdAt: userTable.createdAt,
        })
        .from(userTable)
        .innerJoin(roleTable, eq(roleTable.idRole, userTable.idRole))
        .where(eq(userTable.idUser, registro.idUsuarioAfectado))
        .limit(1);

      return actualizado;
    });
  }
}
