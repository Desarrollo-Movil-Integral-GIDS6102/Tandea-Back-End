import {
  Injectable,
  Inject,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import {
  TandaUseCasesPort,
  CreateTandaCommand,
  UpdateTandaCommand,
  ListTandasQuery,
  PaginatedTandasResult,
  TandaDetalle,
  JoinTandaCommand,
  JoinTandaResult,
  TandaConDisponibles,
  SeguimientoTanda,
  CalendarioTanda,
  HistorialQuery,
  HistorialTanda,
} from '../../domain/ports/in/tanda-use-cases.port';
import { codificarCursor, decodificarCursor } from '../../domain/services/cursor-historial';
import { NumeroYaTomadoError } from '../../domain/errors/numero.errors';
import { NUMERO_MUERTO } from '../../domain/entities/numero-tanda.entity';
import { sortearNumeros } from '../../domain/services/sortear-numeros';
import { calcularPlan } from '../../domain/services/calcular-plan';
import { calcularMontoAEntregar } from '../../domain/services/calcular-monto-a-entregar';
import { generarCalendario, fechaInicioPagos } from '../../domain/services/generar-calendario';
import { TANDA_REPOSITORY_PORT, type TandaRepositoryPort } from '../../domain/ports/out/tanda-repository.port';
import { NUMBER_REPOSITORY_PORT, type NumberRepositoryPort } from '../../domain/ports/out/number-repository.port';
import { Tanda, TandaStatus } from '../../domain/entities/tanda.entity';
import { InviteCodeGenerator } from '../../domain/utils/invite-code.generator';

const numeroTomadoMensaje = (n: number): string =>
  `El número #${n} ya fue tomado por otro participante. Elige otro.`;

@Injectable()
export class TandaService implements TandaUseCasesPort {
  constructor(
    @Inject(TANDA_REPOSITORY_PORT)
    private readonly tandaRepository: TandaRepositoryPort,
    @Inject(NUMBER_REPOSITORY_PORT)
    private readonly numberRepository: NumberRepositoryPort,
  ) {}

  async crearTanda(command: CreateTandaCommand): Promise<Tanda> {
    // 1. Validar regla de negocio de participantes antes de consultar BD o generar código
    if (
      command.numParticipants === undefined ||
      command.numParticipants === null ||
      typeof command.numParticipants !== 'number' ||
      !Number.isInteger(command.numParticipants) ||
      command.numParticipants < 3
    ) {
      throw new BadRequestException('Una tanda requiere al menos 3 participantes');
    }

    // 1.1 Validar límites globales configurados en platform_config (si están disponibles)
    const limites = await this.tandaRepository.obtenerLimitesPlataforma?.();
    if (limites) {
      if (command.numParticipants > limites.maxUsersPerTanda) {
        throw new BadRequestException(
          `El número de participantes (${command.numParticipants}) excede el máximo permitido (${limites.maxUsersPerTanda})`,
        );
      }

      const diasGracia = command.graceDays ?? 0;
      if (diasGracia > limites.maxGraceDays) {
        throw new BadRequestException(
          `Los días de gracia (${diasGracia}) exceden el máximo permitido (${limites.maxGraceDays})`,
        );
      }

      const tandasActivas =
        (await this.tandaRepository.contarTandasActivasDeOrganizador?.(command.idAdmin)) ?? 0;
      if (tandasActivas >= limites.maxActiveTandasPerUser) {
        throw new BadRequestException(
          `Has alcanzado el máximo de tandas activas permitidas por usuario (${limites.maxActiveTandasPerUser})`,
        );
      }
    }

    // 2. Generar código único y verificar colisión en BD
    let inviteCode = '';
    let isUnique = false;
    let attempts = 0;

    while (!isUnique && attempts < 5) {
      inviteCode = InviteCodeGenerator.generate();
      const existing = await this.tandaRepository.findByInviteCode(inviteCode);
      if (!existing) {
        isUnique = true;
      }
      attempts++;
    }

    if (!isUnique) {
      throw new ConflictException('No se pudo generar un código único de tanda. Reintente.');
    }

    // 3. Instanciar y persistir entidad. El número muerto suma un turno por vuelta y
    // recorre la fecha final un periodo más (una quincena, un día, etc.)
    const periodicity = command.periodicity ?? 'quincenal';
    const numRounds = command.numRounds ?? 1;
    const { fechaFin } = calcularPlan({
      periodicidad: periodicity,
      montoCuota: command.contributionAmount,
      numParticipantes: command.numParticipants,
      numVueltas: numRounds,
      tieneNumeroMuerto: command.hasDeadNumber ?? false,
      fechaInicio: new Date(`${command.startDate}T12:00:00.000Z`),
    });

    const tanda = new Tanda({
      name: command.name,
      description: command.description,
      startDate: command.startDate,
      endDate: fechaFin.toISOString().slice(0, 10),
      contributionAmount: command.contributionAmount,
      numParticipants: command.numParticipants,
      numRounds,
      graceDays: command.graceDays ?? 0,
      periodicity,
      hasDeadNumber: command.hasDeadNumber ?? false,
      idTandaType: command.idTandaType ?? 1,
      idAdmin: command.idAdmin,
      inviteCode,
      status: 'PENDIENTE',
    });

    const tandaCreada = await this.tandaRepository.create(tanda);

    // 4. Si tiene número muerto configurado, reservar el turno en la vuelta 1
    if (tandaCreada.hasDeadNumber && tandaCreada.idTanda) {
      await this.numberRepository.createNumber({
        idTanda: tandaCreada.idTanda,
        roundNumber: 1,
        numberValue: NUMERO_MUERTO, // Siempre #0: los participantes usan #1..#N
        idUser: null,
        isDeadNumber: true,
        status: 'PENDIENTE',
      });
    }

    return tandaCreada;
  }

  async obtenerTandaPorId(idTanda: number, userId: number, role: string): Promise<TandaDetalle> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const isOwner = tanda.idAdmin === userId;
    const userNumbers = await this.numberRepository.findByUserInTanda(idTanda, userId);
    const isParticipant = userNumbers.length > 0;
    const isAdminGlobal = role === 'admin_global';

    if (!isOwner && !isParticipant && !isAdminGlobal) {
      throw new ForbiddenException('No tienes permisos para visualizar esta tanda');
    }

    const participantes = await this.numberRepository.findNumbersByTanda(idTanda);
    const vigente = participantes
      .filter((n) => n.status !== 'ENTREGADO')
      .sort((a, b) => a.numberValue - b.numberValue)[0];

    let rolUsuario: 'DUENO' | 'PARTICIPANTE' | 'AMBOS' | 'ADMIN_GLOBAL' = 'PARTICIPANTE';
    if (isAdminGlobal) {
      rolUsuario = 'ADMIN_GLOBAL';
    } else if (isOwner && isParticipant) {
      rolUsuario = 'AMBOS';
    } else if (isOwner) {
      rolUsuario = 'DUENO';
    }

    return {
      ...tanda.toPrimitives(),
      rolUsuario,
      turnoVigenteNumero: vigente?.numberValue ?? null,
      turnoVigenteIdUser: vigente?.idUser ?? null,
      participantes,
      // Se toman de `participantes` porque ahí viene el estado de pago de cada número
      misNumeros: participantes.filter((n) => n.idUser === userId),
      numerosDisponibles: tanda.aceptaParticipantes ? await this.numerosLibres(tanda) : [],
    };
  }

  async obtenerSeguimiento(idTanda: number, userId: number, role: string): Promise<SeguimientoTanda> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }
    if (tanda.idAdmin !== userId && role !== 'admin_global') {
      throw new ForbiddenException('Solo el organizador puede ver el seguimiento de pagos');
    }

    const numeros = await this.numberRepository.findNumbersByTanda(idTanda);
    // Turno que se está cobrando: primero #0 si tiene número muerto abierto, luego #1..#N
    const vigente = numeros
      .filter((n) => n.status !== 'ENTREGADO')
      .sort((a, b) => a.numberValue - b.numberValue)[0];

    const participantes = numeros
      .filter((n) => !n.isDeadNumber)
      .map((n) => {
        const exento = Boolean(
          n.exentoPorCobro ??
            (tanda.status === 'ACTIVA' &&
              vigente &&
              vigente.idUser !== null &&
              n.idUser === vigente.idUser),
        );
        return {
          idNumber: n.idNumber,
          numberValue: n.numberValue,
          nombre: [n.userName, n.userLastName].filter(Boolean).join(' '),
          isDeadNumber: false,
          exentoPorCobro: exento,
          estadoTurno: n.status,
          idPayment: n.idPayment ?? null,
          cubiertoPorNumeroMuerto: n.cubiertoPorNumeroMuerto ?? false,
          estadoPago: exento ? 'EXENTO' : (n.estadoPago ?? 'PENDIENTE'),
          montoPagado: n.montoPagado ?? 0,
          fechaPago: n.fechaPago ?? null,
          idUltimoPagoRechazado: n.idUltimoPagoRechazado ?? null,
          motivoRechazoPago: n.motivoRechazoPago ?? null,
          motivoRechazoEntrega: n.motivoRechazoEntrega ?? null,
        };
      });

    // Se agrega aparte para no alterar la lista de participantes que ya consume el cliente
    const muerto = numeros.find((n) => n.isDeadNumber);
    const cubiertos = participantes.filter((p) => p.cubiertoPorNumeroMuerto);

    const numerosPropiosReceptor = vigente?.idUser
      ? numeros.filter((n) => !n.isDeadNumber && n.idUser === vigente.idUser).length
      : 0;
    const otrosParticipantes = participantes.filter((p) => !p.exentoPorCobro);
    const sinPago = otrosParticipantes.filter((p) => p.idPayment === null).length;
    const adeudosTurnosAnteriores =
      vigente?.idUser != null
        ? ((await this.numberRepository.contarAdeudosReceptor?.(
            idTanda,
            vigente.idUser,
            vigente.numberValue,
          )) ?? 0)
        : 0;

    return {
      tanda: {
        idTanda: tanda.idTanda,
        name: tanda.name,
        numRounds: tanda.numRounds,
        contributionAmount: tanda.contributionAmount,
      },
      vueltaActual: 1,
      cuota: tanda.contributionAmount,
      turnoVigente: vigente
        ? {
            idNumber: vigente.idNumber,
            numberValue: vigente.numberValue,
            estadoTurno: vigente.status,
            ...calcularMontoAEntregar({
              montoCuota: tanda.contributionAmount,
              numParticipantes: tanda.numParticipants,
              cuotasNoConfirmadas: otrosParticipantes.filter((p) => p.estadoPago !== 'CONFIRMADO').length,
              numerosPropiosReceptor,
              adeudosTurnosAnteriores,
            }),
            bloqueado: vigente.status === 'EN_RIESGO' && sinPago > 0,
          }
        : null,
      numeroMuerto: muerto
        ? {
            idNumber: muerto.idNumber,
            numberValue: muerto.numberValue,
            estadoTurno: muerto.status,
            pagosCubiertos: cubiertos.length,
            // En centavos para no arrastrar errores de punto flotante
            montoCubierto: cubiertos.reduce((suma, p) => suma + Math.round(p.montoPagado * 100), 0) / 100,
          }
        : null,
      participantes,
    };
  }

  async obtenerCalendario(idTanda: number, userId: number, role: string): Promise<CalendarioTanda> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const numeros = await this.numberRepository.findNumbersByTanda(idTanda);
    const isParticipant = numeros.some((n) => n.idUser === userId);
    if (tanda.idAdmin !== userId && !isParticipant && role !== 'admin_global') {
      throw new ForbiddenException('No tienes permisos para visualizar esta tanda');
    }

    return {
      tanda: {
        idTanda: tanda.idTanda,
        name: tanda.name,
        startDate: tanda.startDate,
        endDate: tanda.endDate,
        periodicity: tanda.periodicity,
        numRounds: tanda.numRounds,
        hasDeadNumber: tanda.hasDeadNumber,
        graceDays: tanda.graceDays,
      },
      fechaInicioPagos: fechaInicioPagos(tanda.startDate, tanda.periodicity, tanda.hasDeadNumber),
      // Se recalcula en cada petición; las fechas no se guardan en BD
      turnos: generarCalendario({
        startDate: tanda.startDate,
        periodicidad: tanda.periodicity,
        montoCuota: tanda.contributionAmount,
        numParticipantes: tanda.numParticipants,
        numVueltas: tanda.numRounds,
        tieneNumeroMuerto: tanda.hasDeadNumber,
        numeros: numeros
          .filter((n) => n.roundNumber === 1)
          .map((n) => ({
            numberValue: n.numberValue,
            idUser: n.idUser,
            nombre: [n.userName, n.userLastName].filter(Boolean).join(' ') || null,
          })),
      }),
    };
  }

  /**
   * Historial de pagos y cobros de la tanda (AP-09), del más reciente al más antiguo.
   * El organizador y el admin global ven todo (y pueden filtrar por `userId`);
   * un participante solo ve sus propios movimientos.
   */
  async obtenerHistorial(
    idTanda: number,
    userId: number,
    role: string,
    query: HistorialQuery,
  ): Promise<HistorialTanda> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const veTodo = tanda.idAdmin === userId || role === 'admin_global';
    let filtroUsuario = query.userId;
    if (!veTodo) {
      const misNumeros = await this.numberRepository.findByUserInTanda(idTanda, userId);
      if (misNumeros.length === 0) {
        throw new ForbiddenException('No tienes permisos para visualizar esta tanda');
      }
      if (query.userId !== undefined && query.userId !== userId) {
        throw new ForbiddenException('Solo puedes consultar tu propio historial');
      }
      filtroUsuario = userId;
    }

    const cursor = query.cursor ? decodificarCursor(query.cursor) : undefined;
    if (cursor === null) {
      throw new BadRequestException('El parámetro "cursor" no es válido');
    }

    const filas = await this.tandaRepository.listarMovimientos(idTanda, {
      idUser: filtroUsuario,
      cursor,
      limit: query.limit,
    });
    const pagina = filas.slice(0, query.limit);
    const ultimo = pagina[pagina.length - 1];

    return {
      items: pagina.map((m) => ({
        tipo: m.tipo,
        id: m.id,
        idNumber: m.idNumber,
        numero: m.numero,
        turnNumber: m.turnNumber,
        usuario: m.idUser !== null ? { idUser: m.idUser, nombre: m.nombre } : null,
        monto: m.monto,
        transferAmount: m.transferAmount,
        cashAmount: m.cashAmount,
        estado: m.estado,
        motivoRechazo: m.motivoRechazo ?? null,
        evidenciaUrl: m.evidenciaUrl ?? null,
        fecha: m.fecha,
      })),
      nextCursor:
        filas.length > query.limit && ultimo
          ? codificarCursor({ fecha: ultimo.fecha, tipo: ultimo.tipo, id: ultimo.id })
          : null,
    };
  }

  async obtenerPorCodigoInvitacion(inviteCode: string): Promise<TandaConDisponibles> {
    const cleanCode = inviteCode.trim().toUpperCase();
    const tanda = await this.tandaRepository.findByInviteCode(cleanCode);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`No se encontró ninguna tanda activa con el código ${cleanCode}`);
    }
    return {
      ...tanda.toPrimitives(),
      numerosDisponibles: tanda.aceptaParticipantes ? await this.numerosLibres(tanda) : [],
    };
  }

  async listarTandas(query: ListTandasQuery, userId: number, role: string): Promise<PaginatedTandasResult> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? query.limit : 10;
    const search = query.search || query.name;

    const { data: tandas, total } = await this.tandaRepository.findAll({
      userId,
      userRole: role,
      scope: query.scope ?? 'todos',
      name: search,
      status: query.status,
      startDateFrom: query.startDateFrom,
      startDateTo: query.startDateTo,
      sortBy: query.sortBy ?? 'createdAt',
      sortOrder: query.sortOrder ?? 'desc',
      page,
      limit,
    });

    const dataWithRoles = await Promise.all(
      tandas.map(async (t) => {
        const isOwner = t.idAdmin === userId;
        const userNums = await this.numberRepository.findByUserInTanda(t.idTanda!, userId);
        const isParticipant = userNums.length > 0;

        let rolUsuario: 'DUENO' | 'PARTICIPANTE' | 'AMBOS' | 'ADMIN_GLOBAL' = 'PARTICIPANTE';
        if (role === 'admin_global') {
          rolUsuario = 'ADMIN_GLOBAL';
        } else if (isOwner && isParticipant) {
          rolUsuario = 'AMBOS';
        } else if (isOwner) {
          rolUsuario = 'DUENO';
        }

        // Pendiente: tanda en curso con algún número sin pago (los del usuario; todos si es organizador)
        const sinPago =
          t.status === 'ACTIVA'
            ? await this.numberRepository.countNumbersWithoutPayment(
                t.idTanda!,
                query.scope === 'dueno' ? undefined : userId,
              )
            : 0;

        return {
          ...t.toPrimitives(),
          rolUsuario,
          indicadorPago: sinPago > 0 ? ('pendiente' as const) : ('al_dia' as const),
        };
      }),
    );

    const totalPages = Math.ceil(total / limit) || 1;

    return {
      data: dataWithRoles,
      total,
      page,
      limit,
      totalPages,
    };
  }

  async actualizarTanda(
    idTanda: number,
    command: UpdateTandaCommand,
    userId: number,
    role: string,
  ): Promise<Tanda> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const isOwner = tanda.idAdmin === userId;
    const isAdminGlobal = role === 'admin_global';

    if (!isOwner && !isAdminGlobal) {
      throw new ForbiddenException('Solo el organizador o administrador puede editar la tanda');
    }

    if (tanda.status === 'FINALIZADA' || tanda.status === 'CANCELADA') {
      throw new BadRequestException('No se puede editar una tanda finalizada o cancelada');
    }

    tanda.updateDetails(command.name, command.description);
    return await this.tandaRepository.update(tanda);
  }

  async cambiarEstadoTanda(
    idTanda: number,
    status: TandaStatus,
    userId: number,
    role: string,
  ): Promise<Tanda> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const isOwner = tanda.idAdmin === userId;
    const isAdminGlobal = role === 'admin_global';

    if (!isOwner && !isAdminGlobal) {
      throw new ForbiddenException('Solo el organizador o administrador puede cambiar el estado de la tanda');
    }

    if (status === 'ACTIVA' && tanda.status === 'PENDIENTE') {
      const libres = await this.numerosLibres(tanda);
      if (libres.length > 0) {
        throw new BadRequestException(
          `Faltan ${libres.length} números por apartar antes de iniciar la tanda`,
        );
      }
    }

    tanda.updateStatus(status);
    return await this.tandaRepository.updateStatus(idTanda, status);
  }

  async cerrarNumeroMuerto(
    idTanda: number,
    userId: number,
    role: string,
  ): Promise<{ cerrado: boolean; siguienteTurno: number | null }> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }
    if (tanda.idAdmin !== userId && role !== 'admin_global') {
      throw new ForbiddenException('Solo el organizador puede cerrar el fondo del número muerto');
    }
    if (tanda.status !== 'ACTIVA') {
      throw new BadRequestException('La tanda debe estar activa para cerrar el turno del número muerto');
    }
    if (!tanda.hasDeadNumber) {
      throw new BadRequestException('Esta tanda no tiene número muerto');
    }

    const numeros = await this.numberRepository.findNumbersByTanda(idTanda);
    const muerto = numeros.find((n) => n.isDeadNumber);
    if (!muerto) {
      throw new NotFoundException('No se encontró el número muerto de esta tanda');
    }
    if (muerto.status === 'ENTREGADO') {
      throw new ConflictException('El turno del número muerto ya fue cerrado');
    }

    const reales = numeros.filter((n) => !n.isDeadNumber);
    const sinConfirmar = reales.filter((n) => n.estadoPago !== 'CONFIRMADO').length;
    if (sinConfirmar > 0) {
      throw new ConflictException(
        `Faltan ${sinConfirmar} ${sinConfirmar === 1 ? 'pago' : 'pagos'} por confirmar antes de cerrar el fondo del número muerto`,
      );
    }

    await this.numberRepository.marcarNumeroMuertoCompletado?.(muerto.idNumber);
    const siguiente = reales
      .filter((n) => n.status !== 'ENTREGADO')
      .sort((a, b) => a.numberValue - b.numberValue)[0];

    return {
      cerrado: true,
      siguienteTurno: siguiente?.numberValue ?? null,
    };
  }

  async salirDeTanda(idTanda: number, userId: number): Promise<{ numerosLiberados: number }> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }
    if (tanda.status !== 'PENDIENTE') {
      throw new ConflictException('No puedes salir de la tanda porque ya inició');
    }

    const numerosLiberados =
      (await this.numberRepository.liberarNumerosDeUsuario?.(idTanda, userId)) ?? 0;
    if (numerosLiberados === 0) {
      throw new BadRequestException('No tienes números apartados en esta tanda');
    }

    return { numerosLiberados };
  }

  async liberarNumero(
    idTanda: number,
    idNumber: number,
    userId: number,
  ): Promise<{ liberado: boolean; numerosRestantes: number }> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }
    if (tanda.status !== 'PENDIENTE') {
      throw new ConflictException('No puedes liberar números porque la tanda ya inició');
    }

    const liberado =
      (await this.numberRepository.liberarNumeroIndividual?.(idTanda, idNumber, userId)) ?? false;
    if (!liberado) {
      throw new NotFoundException('Número no encontrado o no pertenece a tu cuenta en esta tanda');
    }

    const restantes = await this.numberRepository.findByUserInTanda(idTanda, userId);
    return { liberado: true, numerosRestantes: restantes.length };
  }

  async eliminarTanda(idTanda: number, userId: number, role: string): Promise<void> {
    const tanda = await this.tandaRepository.findById(idTanda);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`Tanda con id ${idTanda} no encontrada`);
    }

    const isOwner = tanda.idAdmin === userId;
    const isAdminGlobal = role === 'admin_global';

    if (!isOwner && !isAdminGlobal) {
      throw new ForbiddenException('Solo el organizador o administrador puede eliminar la tanda');
    }

    await this.tandaRepository.softDelete(idTanda);
  }

  async unirseTanda(command: JoinTandaCommand): Promise<JoinTandaResult> {
    const cleanCode = command.inviteCode.trim().toUpperCase();
    const tanda = await this.tandaRepository.findByInviteCode(cleanCode);
    if (!tanda || !tanda.active) {
      throw new NotFoundException(`No existe una tanda activa con el código ${cleanCode}`);
    }

    // ACTIVA no bloquea: se puede unir mientras queden números libres
    if (!tanda.aceptaParticipantes) {
      throw new BadRequestException(
        `La tanda está ${tanda.status.toLowerCase()} y ya no acepta participantes`,
      );
    }

    const libres = await this.numerosLibres(tanda);
    if (libres.length === 0) {
      throw new BadRequestException('La tanda ya no tiene números disponibles');
    }

    // Un usuario (incluido el organizador) puede apartar uno o varios números
    let pedidos: number[];
    let consecutivos: boolean | undefined;
    if (tanda.esSorteo) {
      // Por sorteo el sistema asigna al azar entre los libres; el participante solo dice cuántos
      if (command.selectedNumbers?.length) {
        throw new BadRequestException('En una tanda por sorteo los números se asignan al azar');
      }
      const cantidad = command.cantidad ?? 1;
      if (cantidad > libres.length) {
        throw new BadRequestException(
          `Solo quedan ${libres.length} números disponibles en la tanda`,
        );
      }
      ({ numeros: pedidos, consecutivos } = sortearNumeros(
        libres,
        cantidad,
        command.consecutivos ?? false,
      ));
    } else {
      // En Tradicional el participante elige; nunca se reasigna otro número
      if (!command.selectedNumbers?.length) {
        throw new BadRequestException('Elige al menos un número');
      }
      pedidos = [...new Set(command.selectedNumbers)];
      for (const n of pedidos) {
        if (n < 1 || n > tanda.numParticipants) {
          throw new BadRequestException(
            `El número seleccionado debe estar entre 1 y ${tanda.numParticipants}`,
          );
        }
        if (!libres.includes(n)) {
          throw new ConflictException(numeroTomadoMensaje(n));
        }
      }
    }

    try {
      await this.numberRepository.createNumbers(
        pedidos.map((numberValue) => ({
          idTanda: tanda.idTanda!,
          roundNumber: 1,
          numberValue,
          idUser: command.idUser,
          isDeadNumber: false,
          status: 'PENDIENTE',
        })),
      );
    } catch (error) {
      if (error instanceof NumeroYaTomadoError) {
        // El insert es una sola sentencia: no se apartó ninguno de los números pedidos
        throw new ConflictException(
          tanda.esSorteo
            ? 'Otro participante tomó números al mismo tiempo. Intenta de nuevo.'
            : numeroTomadoMensaje(error.numero),
        );
      }
      throw error;
    }

    // La tanda sigue PENDIENTE: el organizador la inicia cuando estén todos los números apartados
    return {
      tanda,
      numeroAsignado: pedidos[0],
      numerosAsignados: pedidos,
      consecutivos,
      isDeadNumber: false,
    };
  }

  /** Números de la vuelta 1 que nadie ha apartado (el número muerto queda fuera del rango). */
  private async numerosLibres(tanda: Tanda): Promise<number[]> {
    const ocupados = await this.numberRepository.findOccupiedNumbers(tanda.idTanda!, 1);
    return Array.from({ length: tanda.numParticipants }, (_, i) => i + 1).filter(
      (n) => !ocupados.includes(n),
    );
  }
}
