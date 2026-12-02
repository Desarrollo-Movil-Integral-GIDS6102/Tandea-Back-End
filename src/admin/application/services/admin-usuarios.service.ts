import { randomInt } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  type PasswordContext,
  validatePassword,
} from '../../../auth/domain/policies/password-policy';
import type {
  AdminUsuariosUseCasePort,
  BuscarUsuariosFiltro,
  CambiarEstadoAdminCommand,
  CrearAdminCommand,
  SuspenderUsuarioCommand,
  UsuarioAdminResumen,
} from '../../domain/ports/in/admin-usuarios-use-case.port';
import {
  ADMIN_EVENTS_PORT,
  type AdminEventsPort,
} from '../../domain/ports/out/admin-events.port';
import {
  ADMIN_USUARIOS_REPOSITORY_PORT,
  type AdminUsuariosRepositoryPort,
} from '../../domain/ports/out/admin-usuarios-repository.port';

export const ACCION_USUARIO_SUSPENDIDO = 'USUARIO_SUSPENDIDO';
export const ACCION_ADMIN_CREADO = 'ADMIN_CREADO';
export const ACCION_ADMIN_DESACTIVADO = 'ADMIN_DESACTIVADO';
export const ACCION_ADMIN_REACTIVADO = 'ADMIN_REACTIVADO';

const MAYUSCULAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MINUSCULAS = 'abcdefghijkmnopqrstuvwxyz';
const DIGITOS = '23456789';
const SIMBOLOS = '!@#$%*?+=';
const ALFABETO_COMPLETO = `${MAYUSCULAS}${MINUSCULAS}${DIGITOS}${SIMBOLOS}`;
const LONGITUD_PASSWORD_TEMPORAL = 14;

/**
 * Genera una contraseña aleatoria criptográficamente segura (14 caracteres con
 * mayúsculas, minúsculas, dígitos y símbolos) validada contra la política de Tandea.
 */
export function generarPasswordAleatoria(ctx: PasswordContext = {}): string {
  for (let intento = 0; intento < 20; intento++) {
    const chars = [
      MAYUSCULAS[randomInt(MAYUSCULAS.length)],
      MAYUSCULAS[randomInt(MAYUSCULAS.length)],
      MINUSCULAS[randomInt(MINUSCULAS.length)],
      MINUSCULAS[randomInt(MINUSCULAS.length)],
      DIGITOS[randomInt(DIGITOS.length)],
      DIGITOS[randomInt(DIGITOS.length)],
      SIMBOLOS[randomInt(SIMBOLOS.length)],
      SIMBOLOS[randomInt(SIMBOLOS.length)],
    ];

    while (chars.length < LONGITUD_PASSWORD_TEMPORAL) {
      chars.push(ALFABETO_COMPLETO[randomInt(ALFABETO_COMPLETO.length)]);
    }

    // Fisher-Yates con randomInt criptográfico
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }

    const candidata = chars.join('');
    if (validatePassword(candidata, ctx).length === 0) {
      return candidata;
    }
  }

  throw new Error('No se pudo generar una contraseña temporal válida');
}

/**
 * [SP-4 BE-ADMIN / INT-ADMIN] Gestión de usuarios y administradores globales.
 * Cada acción administrativa deja constancia inmutable en `audit_log` y emite eventos
 * de dominio para el envío de correos electrónicos.
 */
@Injectable()
export class AdminUsuariosService implements AdminUsuariosUseCasePort {
  constructor(
    @Inject(ADMIN_USUARIOS_REPOSITORY_PORT)
    private readonly repositorio: AdminUsuariosRepositoryPort,
    @Optional()
    @Inject(ADMIN_EVENTS_PORT)
    private readonly eventos?: AdminEventsPort,
  ) {}

  async buscarUsuarios(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]> {
    const termino = filtro?.q?.trim();
    return this.repositorio.buscarUsuarios({
      q: termino && termino.length > 0 ? termino : undefined,
      active: filtro?.active,
    });
  }

  async listarAdministradores(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]> {
    const termino = filtro?.q?.trim();
    return this.repositorio.listarAdministradores({
      q: termino && termino.length > 0 ? termino : undefined,
      active: filtro?.active,
    });
  }

  async crearAdministrador(comando: CrearAdminCommand): Promise<UsuarioAdminResumen> {
    const email = comando.email.trim().toLowerCase();
    const name = comando.name.trim();
    const lastName = comando.lastName.trim();

    const yaExiste = await this.repositorio.existeEmail(email);
    if (yaExiste) {
      throw new ConflictException('Ya existe una cuenta registrada con ese correo electrónico');
    }

    const passwordTemporal = generarPasswordAleatoria({ name, lastName, email });
    const passwordHash = await bcrypt.hash(passwordTemporal, 10);

    const nuevoAdmin = await this.repositorio.crearAdminConAuditoria({
      name,
      lastName,
      email,
      passwordHash,
      idAdminGlobal: comando.idAdminGlobal,
      actionType: ACCION_ADMIN_CREADO,
      description: `Nuevo administrador global ${name} ${lastName} (${email}) creado`,
    });

    await this.eventos?.publicarAdminCreado({
      idUser: nuevoAdmin.idUser,
      name: nuevoAdmin.name,
      lastName: nuevoAdmin.lastName,
      email: nuevoAdmin.email,
      passwordTemporal,
    });

    return nuevoAdmin;
  }

  async cambiarEstadoAdministrador(
    comando: CambiarEstadoAdminCommand,
  ): Promise<UsuarioAdminResumen> {
    const adminObjetivo = await this.repositorio.obtenerPorId(comando.idUser);
    if (!adminObjetivo || adminObjetivo.role !== 'admin_global') {
      throw new NotFoundException('Administrador no encontrado');
    }

    if (adminObjetivo.idUser === comando.idAdminGlobal) {
      throw new ForbiddenException('No puedes cambiar el estado de tu propia cuenta');
    }

    if (adminObjetivo.active === comando.active) {
      throw new ConflictException(
        comando.active
          ? 'El administrador ya se encuentra activo'
          : 'El administrador ya se encuentra desactivado',
      );
    }

    if (!comando.active) {
      const activos = await this.repositorio.contarAdminsActivos();
      if (activos <= 1) {
        throw new ConflictException(
          'Debe permanecer al menos un administrador global activo en la plataforma',
        );
      }
    }

    const actionType = comando.active ? ACCION_ADMIN_REACTIVADO : ACCION_ADMIN_DESACTIVADO;
    const description = comando.active
      ? `Administrador global ${adminObjetivo.name} ${adminObjetivo.lastName} (${adminObjetivo.email}) reactivado`
      : `Administrador global ${adminObjetivo.name} ${adminObjetivo.lastName} (${adminObjetivo.email}) desactivado`;

    return this.repositorio.cambiarEstadoAdminConAuditoria({
      idAdminGlobal: comando.idAdminGlobal,
      idAdminAfectado: adminObjetivo.idUser,
      active: comando.active,
      actionType,
      description,
    });
  }

  async suspenderUsuario(comando: SuspenderUsuarioCommand): Promise<UsuarioAdminResumen> {
    const usuario = await this.repositorio.obtenerPorId(comando.idUser);
    if (!usuario) {
      throw new NotFoundException('Usuario no encontrado');
    }

    if (usuario.idUser === comando.idAdminGlobal || usuario.role === 'admin_global') {
      throw new ForbiddenException('No se puede suspender a un administrador global');
    }

    if (!usuario.active) {
      throw new ConflictException('El usuario ya se encuentra suspendido');
    }

    const motivo = comando.motivo?.trim();
    const description = motivo
      ? `Usuario ${usuario.name} ${usuario.lastName} (${usuario.email}) suspendido: ${motivo}`
      : `Usuario ${usuario.name} ${usuario.lastName} (${usuario.email}) suspendido por el Administrador Global`;

    const suspendido = await this.repositorio.suspenderConAuditoria({
      idAdminGlobal: comando.idAdminGlobal,
      idUsuarioAfectado: usuario.idUser,
      actionType: ACCION_USUARIO_SUSPENDIDO,
      description,
    });

    await this.eventos?.publicarUsuarioSuspendido({
      idUser: usuario.idUser,
      name: usuario.name,
      lastName: usuario.lastName,
      email: usuario.email,
      motivo: motivo && motivo.length > 0 ? motivo : undefined,
    });

    return suspendido;
  }
}
