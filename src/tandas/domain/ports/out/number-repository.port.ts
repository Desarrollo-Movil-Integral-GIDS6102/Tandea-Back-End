import { NumeroTanda } from '../../entities/numero-tanda.entity';

export interface CreateNumberData {
  idTanda: number;
  roundNumber: number;
  numberValue: number;
  idUser?: number | null;
  isDeadNumber: boolean;
  status: string;
}

export interface NumberRecord {
  idNumber: number;
  idTanda: number;
  roundNumber: number;
  numberValue: number;
  idUser: number | null;
  isDeadNumber: boolean;
  status: string;
  userName?: string | null;
  userLastName?: string | null;
  userEmail?: string | null;
  /** true si hoy es el turno de cobro del dueño de este número y por tanto no paga en este turno. */
  exentoPorCobro?: boolean;
  /** Pago vigente (PENDIENTE o CONFIRMADO) del número en el turno actual; un pago rechazado no cuenta como activo. */
  idPayment?: number | null;
  /** true si el pago vigente lo cubrió el número muerto (AP-10), no el participante. */
  cubiertoPorNumeroMuerto?: boolean;
  estadoPago?: string | null;
  montoPagado?: number | null;
  fechaPago?: Date | null;
  /** Si su último intento en el turno actual fue RECHAZADO y aún no sube otro. */
  idUltimoPagoRechazado?: number | null;
  motivoRechazoPago?: string | null;
  /** Entrega del dinero de este turno, si ya se registró (PENDIENTE o CONFIRMADO). */
  idPayout?: number | null;
  /** Si la última entrega de este turno fue RECHAZADA y falta registrar una nueva. */
  idUltimaEntregaRechazada?: number | null;
  motivoRechazoEntrega?: string | null;
}

export interface NumberRepositoryPort {
  createNumber(data: CreateNumberData): Promise<NumberRecord>;
  /** Inserta varios números en una sola sentencia (todos o ninguno). */
  createNumbers(data: CreateNumberData[]): Promise<void>;
  findOccupiedNumbers(idTanda: number, roundNumber: number): Promise<number[]>;
  findByUserInTanda(idTanda: number, idUser: number): Promise<NumberRecord[]>;
  countParticipants(idTanda: number): Promise<number>;
  /** Números (sin el muerto) que no tienen pago PENDIENTE ni CONFIRMADO; opcionalmente solo los de un usuario. */
  countNumbersWithoutPayment(idTanda: number, idUser?: number): Promise<number>;
  contarAdeudosReceptor?(idTanda: number, idUserReceptor: number, turnNumberActual: number): Promise<number>;
  findNumbersByTanda(idTanda: number): Promise<NumberRecord[]>;
  asignarSiLibre(
    idTanda: number,
    roundNumber: number,
    numberValue: number,
    idUsuario: number,
  ): Promise<NumeroTanda>;
  findByTandaRoundAndValue(
    idTanda: number,
    roundNumber: number,
    numberValue: number,
  ): Promise<NumeroTanda | null>;
  marcarNumeroMuertoCompletado?(idNumber: number): Promise<void>;
  liberarNumerosDeUsuario?(idTanda: number, idUser: number): Promise<number>;
  liberarNumeroIndividual?(idTanda: number, idNumber: number, idUser: number): Promise<boolean>;
}

export const NUMBER_REPOSITORY_PORT = Symbol('NUMBER_REPOSITORY_PORT');
