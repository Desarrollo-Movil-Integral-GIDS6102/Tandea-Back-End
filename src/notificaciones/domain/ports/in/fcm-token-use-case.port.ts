export const FCM_TOKEN_USE_CASE_PORT = Symbol('FCM_TOKEN_USE_CASE_PORT');

export interface FcmTokenUseCasePort {
  /**
   * Registra o actualiza el token FCM del usuario autenticado.
   */
  actualizarToken(userId: number, fcmToken: string): Promise<void>;

  /**
   * Desvincula el token FCM del usuario autenticado (ej. al cerrar sesión).
   */
  eliminarToken(userId: number): Promise<void>;
}

