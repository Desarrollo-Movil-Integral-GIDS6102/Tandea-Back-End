import type {
  BuscarUsuariosFiltro,
  UsuarioAdminResumen,
} from '../in/admin-usuarios-use-case.port';

export const ADMIN_USUARIOS_REPOSITORY_PORT = Symbol('ADMIN_USUARIOS_REPOSITORY_PORT');

export interface RegistroAuditoriaUsuario {
  idAdminGlobal: number;
  idUsuarioAfectado: number;
  actionType: string;
  description: string;
}

export interface CrearAdminConAuditoria {
  name: string;
  lastName: string;
  email: string;
  passwordHash: string;
  idAdminGlobal: number;
  actionType: string;
  description: string;
}

export interface CambiarEstadoAdminConAuditoria {
  idAdminGlobal: number;
  idAdminAfectado: number;
  active: boolean;
  actionType: string;
  description: string;
}

export interface AdminUsuariosRepositoryPort {
  buscarUsuarios(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]>;
  listarAdministradores(filtro?: BuscarUsuariosFiltro): Promise<UsuarioAdminResumen[]>;
  obtenerPorId(idUser: number): Promise<UsuarioAdminResumen | null>;
  existeEmail(email: string): Promise<boolean>;
  contarAdminsActivos(): Promise<number>;
  suspenderConAuditoria(registro: RegistroAuditoriaUsuario): Promise<UsuarioAdminResumen>;
  crearAdminConAuditoria(registro: CrearAdminConAuditoria): Promise<UsuarioAdminResumen>;
  cambiarEstadoAdminConAuditoria(
    registro: CambiarEstadoAdminConAuditoria,
  ): Promise<UsuarioAdminResumen>;
}
