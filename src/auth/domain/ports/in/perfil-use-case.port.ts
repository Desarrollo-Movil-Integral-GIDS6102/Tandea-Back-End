export const PERFIL_USE_CASE_PORT = Symbol('PERFIL_USE_CASE_PORT');

export interface PerfilUsuario {
  idUser: number;
  email: string;
  name: string;
  lastName: string;
  age: number | null;
  gender: string | null;
  role: string;
}

export interface ActualizarPerfilCommand {
  name?: string;
  lastName?: string;
  age?: number | null;
  gender?: string | null;
}

export interface TandaPendienteUsuario {
  idTanda: number;
  name: string;
  status: string;
  rol: 'organizador' | 'participante';
}

export interface EstadoEliminacionCuenta {
  puedeEliminar: boolean;
  diasRetencion: number;
  tandasPendientes: TandaPendienteUsuario[];
}

export interface PerfilUseCasePort {
  obtenerPerfil(idUser: number): Promise<PerfilUsuario>;
  actualizarPerfil(idUser: number, command: ActualizarPerfilCommand): Promise<PerfilUsuario>;
  /** Envía al correo del usuario un código de 6 dígitos válido por 10 minutos. */
  solicitarCodigoPassword(idUser: number): Promise<void>;
  cambiarPassword(idUser: number, codigo: string, nuevaPassword: string): Promise<void>;
  /** Olvidé mi contraseña: nunca revela si el correo está registrado. */
  solicitarRecuperacion(email: string): Promise<void>;
  restablecerPassword(email: string, codigo: string, nuevaPassword: string): Promise<void>;
  /** Verifica si la cuenta tiene tandas sin concluir antes de permitir el borrado lógico. */
  verificarEliminacionCuenta(idUser: number): Promise<EstadoEliminacionCuenta>;
  /**
   * Realiza el borrado lógico de la cuenta con retención de 30 días, bloqueando
   * si el usuario aún organiza o participa en tandas no concluidas. Las tandas nunca se borran.
   */
  eliminarCuenta(idUser: number, password: string): Promise<void>;
}
