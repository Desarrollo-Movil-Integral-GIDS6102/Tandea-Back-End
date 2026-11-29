export const ENTREGA_REPOSITORY_PORT = Symbol('ENTREGA_REPOSITORY_PORT');

export interface NumeroParaEntrega {
  idNumber: number;
  numberValue: number;
  roundNumber: number;
  idUser: number | null;
  isDeadNumber: boolean;
  status: string;
  idTanda: number;
  idAdmin: number;
  tandaStatus: string;
  contributionAmount: number;
  numParticipants: number;
}

export interface EntregaRecord {
  idPayout: number;
  idNumber: number;
  numberValue: number;
  idTanda: number;
  nombreTanda: string;
  idUser: number | null;
  idAdmin: number;
  transferAmount: number;
  cashAmount: number;
  totalAmount: number;
  confirmedByAdmin: boolean;
  confirmedByRecipient: boolean;
  rejectionReason?: string | null;
  status: string;
  evidenceUrl: string | null;
  createdAt: Date;
}

export interface RegistrarEntregaData {
  idNumber: number;
  transferAmount: number;
  cashAmount: number;
  totalAmount: number;
  evidenceUrl: string | null;
  /** true cuando el organizador cobra su propio turno: cierra y confirma automáticamente. */
  autoConfirmar?: boolean;
}

/** Estado de un número de la tanda, para saber si la vuelta ya terminó. */
export interface NumeroDeLaVueltaRecord {
  roundNumber: number;
  isDeadNumber: boolean;
  status: string;
}

/** Cuotas de una tanda que siguen sin cerrarse, contadas sobre `payment` (sin columnas cacheadas). */
export interface CuotasPendientes {
  /** Números de otros participantes que no tienen ningún pago PENDIENTE ni CONFIRMADO en el turno actual. */
  sinPago: number;
  /** Números de otros participantes cuyo pago no está CONFIRMADO en el turno actual. */
  noConfirmadas: number;
  /** Números en la tanda que pertenecen a quien cobra este turno (exentos en su día de cobro). */
  numerosPropiosReceptor?: number;
  /** Cuotas que quien cobra dejó sin pagar en turnos anteriores ya entregados. */
  adeudosTurnosAnteriores?: number;
}

export interface EntregaRepositoryPort {
  buscarNumero(idNumber: number): Promise<NumeroParaEntrega | null>;
  contarCuotasPendientes(idTanda: number, idNumberTurno?: number): Promise<CuotasPendientes>;
  /** Todos los números (incluido el muerto) de la tanda en esa vuelta. */
  listarNumerosDeLaVuelta(idTanda: number, roundNumber: number): Promise<NumeroDeLaVueltaRecord[]>;
  /** Número de participante más bajo cuyo turno no se ha cerrado. */
  buscarTurnoVigente(idTanda: number): Promise<number | null>;
  /** Crea payout y evidence en una transacción; null si el turno ya tenía entrega. */
  registrar(data: RegistrarEntregaData): Promise<number | null>;
  buscarPorId(idPayout: number): Promise<EntregaRecord | null>;
  /** Cierra el turno y finaliza la tanda si era el último; false si ya estaba cerrado. */
  confirmarRecepcion(idPayout: number): Promise<boolean>;
  /** Marca la entrega PENDIENTE como RECHAZADA con motivo y reabre el turno para subir un nuevo comprobante. */
  rechazarEntrega?(idPayout: number, motivo: string): Promise<boolean>;
  /** Historial de entregas (confirmadas, pendientes y rechazadas) de un número. */
  listarHistorialPorNumero?(idNumber: number): Promise<EntregaRecord[]>;
  crearDisputa(idTanda: number, idPayout: number, idReporter: number, motivo: string): Promise<void>;
}
