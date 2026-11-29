import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ENTREGA_REPOSITORY_PORT,
  type EntregaRecord,
  type EntregaRepositoryPort,
  type NumeroParaEntrega,
} from '../../domain/ports/out/entrega-repository.port';
import { NumeroTanda, type NumeroStatus } from '../../../tandas/domain/entities/numero-tanda.entity';
import { NumeroMuertoCobroBloqueadoError } from '../../../tandas/domain/errors/numero.errors';
import type {
  EntregaUseCasesPort,
  RegistrarEntregaCommand,
  UsuarioEntrega,
} from '../../domain/ports/in/entrega-use-cases.port';
import {
  ENTREGA_EVENTS_PORT,
  type EntregaEventsPort,
} from '../../domain/ports/out/entrega-events.port';
import { STORAGE_PORT, type StoragePort } from '../../../pagos/domain/ports/out/storage.port';
import { sumarCentavosExactos } from '../../../pagos/domain/utils/moneda.util';
import { calcularMontoAEntregar } from '../../../tandas/domain/services/calcular-monto-a-entregar';

/**
 * Entrega del dinero del turno con doble confirmación: el organizador la registra con
 * evidencia y el dueño del número confirma que la recibió, lo que cierra el turno.
 */
@Injectable()
export class EntregaService implements EntregaUseCasesPort {
  private readonly logger = new Logger(EntregaService.name);

  constructor(
    @Inject(ENTREGA_REPOSITORY_PORT)
    private readonly repository: EntregaRepositoryPort,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
    @Inject(ENTREGA_EVENTS_PORT)
    private readonly eventos: EntregaEventsPort,
  ) {}

  async registrar(
    command: RegistrarEntregaCommand,
    usuario: UsuarioEntrega,
  ): Promise<EntregaRecord> {
    const { idNumber, transferAmount, cashAmount, evidencia } = command;

    const numero = await this.repository.buscarNumero(idNumber);
    if (!numero) {
      throw new NotFoundException(`El número con id ${idNumber} no existe`);
    }
    if (numero.idAdmin !== usuario.idUser && usuario.role !== 'admin_global') {
      throw new ForbiddenException('Solo el organizador de la tanda puede registrar la entrega');
    }
    if (numero.tandaStatus !== 'ACTIVA') {
      throw new BadRequestException('La tanda no está en curso');
    }
    if (numero.isDeadNumber) {
      // El muerto es la caja de respaldo: no se cobra hasta que la vuelta termine (AP-10)
      await this.asegurarCobroNumeroMuerto(numero);
    }
    if (numero.isDeadNumber || numero.idUser === null) {
      throw new BadRequestException('Este número no tiene un participante a quien entregar');
    }
    if (numero.status === 'ENTREGA_PENDIENTE_CONFIRMACION' || numero.status === 'ENTREGADO') {
      throw new ConflictException('Este turno ya tiene una entrega registrada');
    }
    if ((await this.repository.buscarTurnoVigente(numero.idTanda)) !== idNumber) {
      throw new ConflictException(`Aún no es el turno del número #${numero.numberValue}`);
    }

    // Se entrega el total del turno menos números propios, adeudos previos y cuotas no confirmadas de otros
    const cuotas = await this.repository.contarCuotasPendientes(numero.idTanda);
    if (numero.status === 'EN_RIESGO' && cuotas.sinPago > 0) {
      throw new ConflictException(
        `El turno está en riesgo: faltan ${cuotas.sinPago} ${cuotas.sinPago === 1 ? 'pago' : 'pagos'} por regularizar antes de registrar la entrega`,
      );
    }
    const { montoAEntregar: totalAmount, cuotasNoConfirmadas } = calcularMontoAEntregar({
      montoCuota: numero.contributionAmount,
      numParticipantes: numero.numParticipants,
      cuotasNoConfirmadas: cuotas.noConfirmadas,
      ...(cuotas.numerosPropiosReceptor !== undefined
        ? { numerosPropiosReceptor: cuotas.numerosPropiosReceptor }
        : {}),
      ...(cuotas.adeudosTurnosAnteriores !== undefined
        ? { adeudosTurnosAnteriores: cuotas.adeudosTurnosAnteriores }
        : {}),
    });
    if (totalAmount <= 0) {
      if ((cuotas.numerosPropiosReceptor ?? 0) >= numero.numParticipants) {
        throw new ConflictException(
          'Todos los números de esta tanda te pertenecen; no hay saldo externo por entregar en este turno',
        );
      }
      throw new ConflictException('Aún no hay pagos confirmados para entregar en este turno');
    }
    if (!sumarCentavosExactos(cashAmount, transferAmount, totalAmount)) {
      if (cuotasNoConfirmadas > 0 && cuotas.numerosPropiosReceptor === undefined) {
        throw new BadRequestException(
          `Los montos deben sumar ${totalAmount.toFixed(2)} (el total del turno menos ${cuotasNoConfirmadas} ${cuotasNoConfirmadas === 1 ? 'cuota no confirmada' : 'cuotas no confirmadas'})`,
        );
      }
      if (cuotasNoConfirmadas > 0) {
        throw new BadRequestException(
          `Los montos deben sumar ${totalAmount.toFixed(2)} (descontando números propios, adeudos previos y ${cuotasNoConfirmadas} ${cuotasNoConfirmadas === 1 ? 'cuota no confirmada' : 'cuotas no confirmadas'})`,
        );
      }
      throw new BadRequestException(`Los montos deben sumar ${totalAmount.toFixed(2)}`);
    }

    const esAutoEntregaOrganizador = numero.idUser === numero.idAdmin;
    if (!esAutoEntregaOrganizador && !evidencia) {
      throw new BadRequestException('Adjunta la foto de evidencia de la entrega');
    }

    const evidenceUrl = evidencia
      ? await this.storage.subir(evidencia.buffer, {
          carpeta: 'entregas',
          nombreArchivo: `entrega_numero_${idNumber}_${Date.now()}`,
          mimetype: evidencia.mimetype,
        })
      : null;

    const idPayout = await this.repository.registrar({
      idNumber,
      transferAmount,
      cashAmount,
      totalAmount,
      evidenceUrl,
      ...(esAutoEntregaOrganizador ? { autoConfirmar: true } : {}),
    });
    if (idPayout === null) {
      throw new ConflictException('Este turno ya tiene una entrega registrada');
    }

    const entrega = await this.buscar(idPayout);
    if (!esAutoEntregaOrganizador) {
      await this.publicarEntregaRegistrada(entrega, numero.idUser);
    }
    return entrega;
  }

  /** Convierte la regla de dominio "el muerto no cobra antes del fin de la vuelta" en un 409. */
  private async asegurarCobroNumeroMuerto(numero: NumeroParaEntrega): Promise<void> {
    const delaVuelta = await this.repository.listarNumerosDeLaVuelta(numero.idTanda, numero.roundNumber);
    const muerto = new NumeroTanda({
      idNumber: numero.idNumber,
      idTanda: numero.idTanda,
      roundNumber: numero.roundNumber,
      numberValue: numero.numberValue,
      idUser: numero.idUser,
      isDeadNumber: true,
      status: numero.status as NumeroStatus,
    });
    try {
      muerto.asegurarCobro(delaVuelta.map((n) => ({ ...n, status: n.status as NumeroStatus })));
    } catch (error: unknown) {
      if (error instanceof NumeroMuertoCobroBloqueadoError) {
        throw new ConflictException(error.message);
      }
      throw error;
    }
  }

  private async publicarEntregaRegistrada(entrega: EntregaRecord, idReceptor: number): Promise<void> {
    try {
      await this.eventos.publicarEntregaRegistrada({
        idPayout: entrega.idPayout,
        idTanda: entrega.idTanda,
        nombreTanda: entrega.nombreTanda,
        idReceptor,
        numero: entrega.numberValue,
        totalAmount: entrega.totalAmount,
      });
    } catch (error: unknown) {
      // La entrega ya quedó guardada; un fallo del bus no debe convertirse en error para el cliente
      this.logger.error(
        `No se pudo publicar entrega.registrada del payout ${entrega.idPayout}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async obtener(idPayout: number, usuario: UsuarioEntrega): Promise<EntregaRecord> {
    const entrega = await this.buscar(idPayout);
    const participa = entrega.idUser === usuario.idUser || entrega.idAdmin === usuario.idUser;
    if (!participa && usuario.role !== 'admin_global') {
      throw new ForbiddenException('No tienes permisos para ver esta entrega');
    }
    return entrega;
  }

  async listarHistorialNumero(idNumber: number, usuario: UsuarioEntrega): Promise<EntregaRecord[]> {
    const numero = await this.repository.buscarNumero(idNumber);
    if (!numero) {
      throw new NotFoundException(`El número con id ${idNumber} no existe`);
    }
    const participa = numero.idUser === usuario.idUser || numero.idAdmin === usuario.idUser;
    if (!participa && usuario.role !== 'admin_global') {
      throw new ForbiddenException('No tienes permisos para consultar el historial de esta entrega');
    }
    return (await this.repository.listarHistorialPorNumero?.(idNumber)) ?? [];
  }

  async confirmar(idPayout: number, usuario: UsuarioEntrega): Promise<EntregaRecord> {
    const entrega = await this.buscarComoReceptor(idPayout, usuario);
    if (!(await this.repository.confirmarRecepcion(idPayout))) {
      throw new ConflictException('Esta entrega ya fue confirmada');
    }
    this.logger.log(`entrega.confirmada payout=${idPayout} tanda=${entrega.idTanda}`);
    return this.buscar(idPayout);
  }

  async rechazar(
    idPayout: number,
    motivo: string,
    usuario: UsuarioEntrega,
  ): Promise<EntregaRecord> {
    const entrega = await this.buscar(idPayout);
    const esReceptor = entrega.idUser === usuario.idUser;
    const esOrganizador = entrega.idAdmin === usuario.idUser;
    if (!esReceptor && !esOrganizador && usuario.role !== 'admin_global') {
      throw new ForbiddenException('Solo quien recibe o el organizador de la tanda pueden rechazar la entrega');
    }
    if (entrega.status === 'CONFIRMADO') {
      throw new ConflictException('No se puede rechazar una entrega que ya fue confirmada');
    }
    if (entrega.status === 'RECHAZADO') {
      throw new ConflictException('Esta entrega ya fue rechazada anteriormente');
    }
    const etiquetaAutor = esOrganizador && !esReceptor ? '[Organizador] ' : '';
    const razonFinal = `${etiquetaAutor}${motivo.trim()}`;
    const ok = await this.repository.rechazarEntrega?.(idPayout, razonFinal);
    if (!ok) {
      throw new ConflictException('No se pudo rechazar la entrega');
    }
    this.logger.log(`entrega.rechazada payout=${idPayout} tanda=${entrega.idTanda}`);
    return this.buscar(idPayout);
  }

  async reportarProblema(
    idPayout: number,
    motivo: string,
    usuario: UsuarioEntrega,
  ): Promise<void> {
    const entrega = await this.buscarComoReceptor(idPayout, usuario);
    await this.repository.crearDisputa(entrega.idTanda, idPayout, usuario.idUser, motivo);
  }

  private async buscarComoReceptor(
    idPayout: number,
    usuario: UsuarioEntrega,
  ): Promise<EntregaRecord> {
    const entrega = await this.buscar(idPayout);
    if (entrega.idUser !== usuario.idUser) {
      throw new ForbiddenException('Solo quien recibe el dinero puede hacer esto');
    }
    return entrega;
  }

  private async buscar(idPayout: number): Promise<EntregaRecord> {
    const entrega = await this.repository.buscarPorId(idPayout);
    if (!entrega) {
      throw new NotFoundException(`La entrega con id ${idPayout} no existe`);
    }
    return entrega;
  }
}
